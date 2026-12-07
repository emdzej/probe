/**
 * Svelte 5 session state module for bootmode.
 *
 * Mirrors the shape of `directmode-session.svelte.ts`:
 *
 *   - `bm` is a `$state` object holding connection status, progress,
 *     last error, plus the last integrity report so the view can
 *     render pass/fail per blob.
 *   - There is no connect of its own: each operation borrows the header
 *     cable's line (shared/broker.ts lease; EDIABAS pauses) at the chosen
 *     baud, and `releaseBootmode()` hands it back when the view is left.
 *   - `probeBootmodeSession()` / `readBootmodeFlash()` /
 *     `writeBootmodeFlash()` wrap the package's transport-injected
 *     session functions.
 *   - `verifyBundleIntegrityWeb()` runs the SHA-256 integrity check
 *     without needing a connected ECU (safe anytime).
 */
import {
  probeBootmode as pkgProbe,
  readFullFlash as pkgReadFullFlash,
  writeFullFlash as pkgWriteFullFlash,
  type BootmodeProgress,
  type BootmodeSessionConfig,
  type BootmodeTransport,
  type BundleLoader,
  type IntegrityReport,
} from "@emdzej/probe-nfs-bootmode";
import { WebBootmodeTransport } from "./bootmode-transport";
import { createWebBundleLoader } from "./bootmode-bundle-loader";
import { isEmbedded } from "./embedded";
import { broker, setLineActivity, type KLine, type RawOpen } from "../../../shared/broker";
import type { RawLease } from "@emdzej/probe-session";
import { RpcUartTransport, UartRevokedError } from "./rpc-uart-transport";

export type BmConnectionStatus =
  | { kind: "disconnected" }
  | { kind: "connecting" }
  | { kind: "connected"; portInfo: string; baud: number }
  | { kind: "error"; message: string };

interface BmSessionState {
  status: BmConnectionStatus;
  busy: boolean;
  progress: BootmodeProgress | null;
  lastError: string | null;
  /** Result of the most recent bundle integrity check (via probe/read/write or `verifyBundleIntegrityWeb`). */
  lastIntegrityReport: IntegrityReport | null;
}

export const bm: BmSessionState = $state({
  status: { kind: "disconnected" },
  busy: false,
  progress: null,
  lastError: null,
  lastIntegrityReport: null,
});

// Module-level (not part of state) — the active transport instance
// and the bundle loader. Neither is reactive. `activeTransport` is
// typed against the shared `BootmodeTransport` interface so either
// the Web Serial-backed `WebBootmodeTransport` or the dongle-path
// `RpcBootmodeTransport` adapter can live here interchangeably.
let activeTransport: BootmodeTransport | null = null;
/** The header cable's line, borrowed while bootmode runs (EDIABAS is closed meanwhile; shared/broker.ts). */
let activeLease: RawLease | null = null;
let activeLine: KLine | null = null;
let activeBaud = 0;
/** The view was left mid-operation: hand the line back once the operation ends. */
let releaseWhenIdle = false;
let bundleLoader: BundleLoader = createWebBundleLoader();

/**
 * Thin `BootmodeTransport` adapter around `RpcUartTransport`. The
 * dongle firmware strips the K-line half-duplex echo server-side
 * (via `consumeEcho: true` at open time), so the BSL layer sees
 * only response bytes — no echo-verify needed here. Handles the
 * timeout-argument mismatch: `BootmodeTransport.read` allows an
 * optional `timeoutMs`, `RpcUartTransport.read` requires it; we
 * fall back to a large default when the caller omits it.
 */
class RpcBootmodeTransport implements BootmodeTransport {
  constructor(private readonly rpc: RpcUartTransport, private readonly defaultTimeoutMs = 5000) {}

  async open(): Promise<void> {
    await this.rpc.open();
  }

  async close(): Promise<void> {
    await this.rpc.close();
  }

  async write(data: Uint8Array): Promise<void> {
    await this.rpc.write(data);
  }

  async read(count: number, timeoutMs?: number): Promise<Uint8Array> {
    return this.rpc.read(count, timeoutMs ?? this.defaultTimeoutMs);
  }

  flushInput(): void {
    this.rpc.flushInput();
  }
}

/**
 * Rebuild the bundle loader. Only useful for tests; the default
 * loader is idempotent and cached across calls.
 */
export function setBundleLoader(loader: BundleLoader): void {
  bundleLoader = loader;
}

function isWebSerialAvailable(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

/**
 * Whether the Connect K-line button will work in this build. The
 * embedded build talks to the dongle over WebSocket instead of Web
 * Serial, so the browser API is irrelevant — always show the button
 * as usable there.
 */
export function isWebSerialSupported(): boolean {
  return isEmbedded || isWebSerialAvailable();
}

// ── connection lifecycle ───────────────────────────────────────────

/** Bootmode transport on the borrowed line at `baud` 8N1. */
async function openOn(line: KLine, baud: number, hasAdapterEcho = true): Promise<BootmodeTransport> {
  if (line.kind === "dongle") {
    /* `consumeEcho: true`: the firmware strips the K-line half-duplex echo; `exclusive: true` because a stray
       dashboard job would fight over the same wire. */
    const rpc = new RpcUartTransport({
      wsUrl: line.uartWsUrl,
      exclusive: true,
      consumeEcho: true,
      onRevoked: (by) => {
        bm.status = { kind: "error", message: `K-line taken by ${by}` };
      },
    });
    await rpc.configure({ baudRate: baud, dataBits: 8, parity: "none", stopBits: 1 });
    const t = new RpcBootmodeTransport(rpc);
    await t.open();
    return t;
  }
  /* Header's Web Serial port, with the echo-verify layer for K+DCAN cables. */
  const t = new WebBootmodeTransport(line.port as unknown as PortHandle, { baudRate: baud, hasAdapterEcho });
  await t.open();
  return t;
}

/**
 * Borrow the header's cable (no Connect button of our own) and make sure it runs at `baud`. A baud change reopens
 * the transport on the same line without giving it back.
 */
async function ensureLine(baud: number): Promise<BootmodeTransport> {
  if (activeTransport && activeLine && activeBaud === baud) return activeTransport;
  if (activeTransport && activeLine) {
    await activeTransport.close();
    activeTransport = await openOn(activeLine, baud);
    activeBaud = baud;
    bm.status = { kind: "connected", portInfo: lineLabel(), baud };
    return activeTransport;
  }
  bm.status = { kind: "connecting" };
  const raw: RawOpen = {
    by: "Bootmode",
    async open(line) {
      activeLine = line;
      activeTransport = await openOn(line, baud);
      activeBaud = baud;
      return { transport: null, close: () => activeTransport?.close() };
    },
    revoke: () => dropLine(),
    busy: () => bm.busy,
  };
  try {
    activeLease = await broker.lease("bootmode", raw);
  } catch (err) {
    activeTransport = null;
    activeLine = null;
    const message = err instanceof UartRevokedError ? `K-line revoked by ${err.by}` : (err as Error).message;
    bm.status = { kind: "error", message };
    throw new Error(message);
  }
  bm.status = { kind: "connected", portInfo: lineLabel(), baud };
  return activeTransport!;
}

function lineLabel(): string {
  return isEmbedded ? "dongle K-line" : "header cable";
}

async function dropLine(): Promise<void> {
  const l = activeLease;
  activeLease = null;
  releaseWhenIdle = false;
  bm.status = { kind: "disconnected" };
  bm.progress = null;
  try {
    await l?.release(); // closes the transport, then EDIABAS reconnects on the same line
  } catch {
    /* best effort */
  }
  activeTransport = null;
  activeLine = null;
  activeBaud = 0;
}

/** Hand the line back to EDIABAS (view left). Waits for a running operation to finish first. */
export async function releaseBootmode(): Promise<void> {
  if (bm.busy) {
    releaseWhenIdle = true;
    return;
  }
  await dropLine();
}

/** One operation on the borrowed line at `baud`; errors land in `bm.lastError`. */
async function run<T>(baud: number, op: (cfg: BootmodeSessionConfig) => Promise<T>): Promise<T | null> {
  bm.busy = true;
  bm.lastError = null;
  bm.progress = null;
  try {
    const transport = await ensureLine(baud);
    setLineActivity(true);
    return await op({ transport, bundle: bundleLoader });
  } catch (err) {
    bm.lastError = (err as Error).message;
    return null;
  } finally {
    bm.busy = false;
    setLineActivity(false);
    if (releaseWhenIdle) void dropLine();
  }
}

function onProgress(p: BootmodeProgress): void {
  bm.progress = { ...p };
}

// ── operations ─────────────────────────────────────────────────────

/** Run the BSL handshake + comms probe at `baud`. Keeps the line. */
export async function probeBootmodeSession(baud: number): Promise<boolean> {
  return (await run(baud, async (cfg) => (await pkgProbe(cfg, onProgress)).ready)) ?? false;
}

/** Read the full 512 KB flash image. Returns null on error. */
export async function readBootmodeFlash(baud: number): Promise<Uint8Array | null> {
  return run(baud, (cfg) => pkgReadFullFlash(cfg, onProgress));
}

export interface WriteBootmodeFlashOptions {
  skipVerify?: boolean;
}

/**
 * Write a 512 KB image. Returns `{ verified }` on success, null on
 * error. Verify is on by default; pass `{ skipVerify: true }` to
 * skip the post-write readback compare.
 */
export async function writeBootmodeFlash(
  baud: number,
  image: Uint8Array,
  opts: WriteBootmodeFlashOptions = {},
): Promise<{ verified: boolean } | null> {
  return run(baud, (cfg) => pkgWriteFullFlash(image, cfg, { skipVerify: opts.skipVerify }, onProgress));
}

/**
 * Run SHA-256 integrity check on the bundled MiniMon blobs. Safe to
 * call without a connected ECU. Updates `bm.lastIntegrityReport`.
 */
export async function verifyBundleIntegrityWeb(): Promise<IntegrityReport | null> {
  bm.busy = true;
  bm.lastError = null;
  bm.progress = { stage: "integrity", message: "verifying bundled blobs" };
  try {
    const report = await bundleLoader.verifyIntegrity();
    bm.lastIntegrityReport = report;
    bm.progress = null;
    return report;
  } catch (err) {
    bm.lastError = (err as Error).message;
    return null;
  } finally {
    bm.busy = false;
  }
}

// ── Web Serial types (minimal — matches WebBootmodeTransport's shape) ──

interface PortHandle {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: {
    baudRate: number;
    dataBits?: 7 | 8;
    parity?: "none" | "even" | "odd";
    stopBits?: 1 | 2;
    flowControl?: "none" | "hardware";
  }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
}
