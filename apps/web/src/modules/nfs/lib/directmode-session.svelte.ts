import {
  WebSerialTransport,
  Ds2Session,
  sendFastInit,
  type Ds2SessionOptions,
  type SerialTransport,
} from "@emdzej/probe-ediabas-interface-serial";
import type { RawLease } from "@emdzej/probe-session";
import {
  probe,
  readFlash,
  writeFlash,
  testReadBauds,
  type DirectModeTransport,
  type DirectModeProgress,
  type DirectModeProbeResult,
  type DirectModeWriteResult,
  type EcuVariant,
  type FlashMode,
} from "@emdzej/probe-nfs-directmode";
import { isEmbedded } from "./embedded";
import { broker, setLineActivity, type KLine, type RawOpen } from "../../../shared/broker";
import { RpcUartTransport, UartRevokedError } from "./rpc-uart-transport";

export type DmConnectionStatus =
  | { kind: "disconnected" }
  | { kind: "connecting" }
  | { kind: "connected"; portInfo: string }
  | { kind: "error"; message: string };

interface DmSessionState {
  status: DmConnectionStatus;
  busy: boolean;
  progress: DirectModeProgress | null;
  probeResult: DirectModeProbeResult | null;
  lastError: string | null;
}

export const dm: DmSessionState = $state({
  status: { kind: "disconnected" },
  busy: false,
  progress: null,
  probeResult: null,
  lastError: null,
});

/**
 * The line borrowed from the header cable (shared/broker.ts) and the DS2 transport on it. Both live outside the
 * reactive state: proxying a class instance breaks `this` bindings inside its methods.
 */
let lease: RawLease | null = null;
let activeTransport: Ds2DirectModeTransport | null = null;
/** The view was left mid-operation: hand the line back once the operation ends. */
let releaseWhenIdle = false;
const BY = "Direct DS2";

/**
 * DS2-backed `DirectModeTransport` implementation. Takes a bare
 * `SerialTransport` and layers the DS2 session (framing + timing) on
 * top. Two callers today:
 *
 *   • Web Serial path — `WebSerialTransport` around the port the
 *     header cable opened (lent through the broker, no second picker).
 *   • Dongle path (embedded) — `RpcUartTransport` around the Bimmerz
 *     Box's `/rpc/uart/0` WebSocket.
 *
 * Both are built in `serialFor()` below rather than in the transport
 * class itself.
 */
class Ds2DirectModeTransport implements DirectModeTransport {
  private readonly serial: SerialTransport;
  private session: Ds2Session;
  private woken = false;
  private sessionOpts: Ds2SessionOptions;

  constructor(serial: SerialTransport) {
    this.serial = serial;
    this.sessionOpts = {
      concept: 0x0006,
      baudRate: 9600,
      timeoutStdMs: 5000,
      regenTimeMs: 0,
      telegramEndTimeoutMs: 300,
      sendSetDtr: true,
      hasAdapterEcho: true,
    };
    this.session = new Ds2Session(this.sessionOpts);
  }

  async open(): Promise<void> {
    /* ediabasx 0.7.x split open() from configure() — open() now
       takes only an optional port string (or none), and
       baudRate/dataBits/parity/stopBits land via `configure()`. On
       the RpcUart path `configure()` is baud+parity only (K-line is
       fixed 8-bit framing); the extra fields are inert there. */
    await this.serial.configure({
      baudRate: 9600,
      dataBits: 8,
      parity: "even",
      stopBits: 1,
    });
    /* SerialTransport.open() takes a required port-name argument that
       both concrete impls here (WebSerialTransport wrapping an
       already-picked port; RpcUartTransport bound to a fixed
       ws:// URL) ignore. Passing "" preserves the interface contract
       without introducing a new sentinel value. */
    await this.serial.open("");
  }

  async close(): Promise<void> {
    await this.serial.close();
  }

  async wake(): Promise<void> {
    if (this.woken) return;
    await sendFastInit(this.serial, { setDtr: true });
    try {
      await this.serial.read(3, 200);
    } catch {
      /* no keybytes — fine */
    }
    this.woken = true;
  }

  async transact(request: Uint8Array): Promise<Uint8Array> {
    if (!this.woken) await this.wake();
    return this.session.sendRequest(this.serial, request);
  }

  async reconfigureBaud(newBaud: number): Promise<void> {
    this.sessionOpts = { ...this.sessionOpts, baudRate: newBaud };
    this.session = new Ds2Session(this.sessionOpts);
    await this.serial.close();
    await this.serial.configure({
      baudRate: newBaud,
      dataBits: 8,
      parity: "even",
      stopBits: 1,
    });
    /* SerialTransport.open() takes a required port-name argument that
       both concrete impls here (WebSerialTransport wrapping an
       already-picked port; RpcUartTransport bound to a fixed
       ws:// URL) ignore. Passing "" preserves the interface contract
       without introducing a new sentinel value. */
    await this.serial.open("");
  }

  async setSessionTimeout(timeoutMs: number): Promise<void> {
    this.sessionOpts = { ...this.sessionOpts, timeoutStdMs: timeoutMs };
    this.session = new Ds2Session(this.sessionOpts);
  }
}

function isWebSerialAvailable(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

/**
 * Whether the Connect K-line button will work in this build. The
 * embedded build talks to the dongle over WebSocket, so Web Serial
 * availability is irrelevant — always show the button as usable.
 */
export function isWebSerialSupported(): boolean {
  return isEmbedded || isWebSerialAvailable();
}

function serialFor(line: KLine): SerialTransport {
  if (line.kind === "webserial") return new WebSerialTransport(line.port);
  /* Dongle: byte pipe on `/rpc/uart/0`, exclusive so a stray ediabasx job cannot fight for the wire. DS2 expects
     the K-line echo on rx (hasAdapterEcho), so the firmware forwards it unchanged (consumeEcho: false). */
  return new RpcUartTransport({
    wsUrl: line.uartWsUrl,
    exclusive: true,
    consumeEcho: false,
    onRevoked: (by) => {
      dm.status = { kind: "error", message: `K-line taken by ${by}` };
    },
  });
}

/**
 * Borrow the header's cable for raw DS2: EDIABAS closes, the same port (or the dongle UART) opens at 9600 8E1.
 * There is no Connect button of our own: the header's connection is the only one.
 */
async function ensureLine(): Promise<Ds2DirectModeTransport> {
  if (activeTransport) return activeTransport;
  dm.status = { kind: "connecting" };
  const raw: RawOpen = {
    by: BY,
    async open(line) {
      const transport = new Ds2DirectModeTransport(serialFor(line));
      await transport.open();
      activeTransport = transport;
      return { transport, close: () => transport.close() };
    },
    revoke: () => dropLine(),
    busy: () => dm.busy,
  };
  try {
    lease = await broker.lease("directmode", raw);
  } catch (err) {
    activeTransport = null;
    const message = err instanceof UartRevokedError ? `K-line revoked by ${err.by}` : (err as Error).message;
    dm.status = { kind: "error", message };
    throw new Error(message);
  }
  dm.status = { kind: "connected", portInfo: isEmbedded ? "dongle K-line" : "header cable" };
  return activeTransport!;
}

async function dropLine(): Promise<void> {
  const l = lease;
  lease = null;
  activeTransport = null;
  releaseWhenIdle = false;
  dm.status = { kind: "disconnected" };
  dm.probeResult = null;
  dm.progress = null;
  try {
    await l?.release(); // closes the transport, then EDIABAS reconnects on the same line
  } catch {
    /* best effort */
  }
}

/** Hand the line back to EDIABAS (view left). Waits for a running operation to finish first. */
export async function releaseDirectmode(): Promise<void> {
  if (dm.busy) {
    releaseWhenIdle = true;
    return;
  }
  await dropLine();
}

/** One operation on the borrowed line: borrows it if needed, reports errors in `dm.lastError`. */
async function run<T>(op: (t: Ds2DirectModeTransport) => Promise<T>): Promise<T | null> {
  dm.busy = true;
  dm.lastError = null;
  dm.progress = null;
  try {
    const t = await ensureLine();
    setLineActivity(true);
    return await op(t);
  } catch (err) {
    dm.lastError = (err as Error).message;
    return null;
  } finally {
    dm.busy = false;
    setLineActivity(false);
    if (releaseWhenIdle) void dropLine();
  }
}

/**
 * Run `op` on the borrowed DS2 line for another direct-DS2 tool (the MSS5x view). Shares the lease, busy flag and
 * release-on-leave with this view; errors are thrown to the caller instead of landing in `dm.lastError`.
 */
export async function withDirectLine<T>(op: (t: DirectModeTransport) => Promise<T>): Promise<T> {
  dm.busy = true;
  try {
    const t = await ensureLine();
    setLineActivity(true);
    return await op(t);
  } finally {
    dm.busy = false;
    setLineActivity(false);
    if (releaseWhenIdle) void dropLine();
  }
}

function onProgress(p: DirectModeProgress): void {
  dm.progress = { ...p };
}

/** `undefined` = auto-detect via the 0x0D dispatch key. */
export async function probeEcu(forceVariant?: EcuVariant): Promise<DirectModeProbeResult | null> {
  const result = await run((iface) => probe({ iface, forceVariant }, onProgress));
  if (result) dm.probeResult = result;
  return result;
}

export async function readEcuFlash(
  mode: FlashMode,
  readBaud?: number,
  opts?: { forceVariant?: EcuVariant; swapBytes?: boolean },
): Promise<{ image: Uint8Array; baud: number } | null> {
  return run((iface) =>
    readFlash(
      { iface, forceVariant: opts?.forceVariant },
      { mode, readBaud, swapBytes: opts?.swapBytes },
      onProgress,
    ),
  );
}

/** Try every speed the ECU has. Only reads. */
export async function testEcuBauds(forceVariant?: EcuVariant) {
  return run((iface) => testReadBauds({ iface, forceVariant }, onProgress));
}

export async function writeEcuFlash(
  image: Uint8Array,
  mode: FlashMode,
  opts?: { skipVerify?: boolean; writeBaud?: number; forceVariant?: EcuVariant },
): Promise<DirectModeWriteResult | null> {
  return run((iface) =>
    writeFlash(
      image,
      { iface, forceVariant: opts?.forceVariant },
      { mode, skipVerify: opts?.skipVerify, writeBaud: opts?.writeBaud },
      onProgress,
    ),
  );
}
