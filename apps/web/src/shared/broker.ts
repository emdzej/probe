/**
 * The app-wide ConnectionBroker. Modules attach the EDIABAS of their cable and register how to free the port;
 * exclusive users (NFS Direct DS2, bootmode) take a raw lease, which drains the lane, closes EDIABAS and hands them
 * the same physical line the header opened. Releasing the lease reconnects EDIABAS on that line.
 */
import { ConnectionBroker } from "@emdzej/probe-session";
import type { IEdiabas } from "@emdzej/probe-ediabas-core";
import type { WebSerialPortLike } from "@emdzej/probe-ediabas-interface-serial";
import { isEmbedded, embeddedEndpoints } from "./embedded";

export interface LaneHook {
  /** Which module owns the physical cable (its connect code opened it). */
  owner: string;
  /** Shown in the shell: "Web Serial @ 115200", "Server · ws://…". */
  label: string;
  /** Close the cable. Called with the lane drained (raw lease) or on user disconnect. */
  suspend(): Promise<void>;
  /** The Web Serial port under the cable, when it is a local K+DCAN cable: lent as-is to raw users. */
  port?: WebSerialPortLike;
  /** Reopen the cable after a raw lease (same port, no picker). */
  resume?(): Promise<void>;
}

export interface LaneInfo extends LaneHook {
  ediabas: IEdiabas;
}

let current: LaneInfo | undefined;
const followers = new Set<(l: LaneInfo | undefined) => void>();

/** The physical line handed to a raw user: the header's Web Serial port, or the dongle's UART socket. */
export type KLine = { kind: "webserial"; port: WebSerialPortLike } | { kind: "dongle"; uartWsUrl: string };

export interface RawOpen {
  /** Who is borrowing the line, shown in the header ("Direct DS2"). */
  by: string;
  /** Open the exclusive transport on `line` (called after EDIABAS let go of it). */
  open(line: KLine): Promise<{ transport: unknown; close(): Promise<void> | void }>;
  /** Header Disconnect while leased: drop the lease (close the transport) without reconnecting EDIABAS. */
  revoke(): Promise<void>;
  /** True while an operation (flash write…) is running, so the header can warn before revoking. */
  busy(): boolean;
}

/** Why the current connection cannot lend a raw K-line, or null when it can. */
function lineProblem(lane: LaneInfo | undefined): string | null {
  if (isEmbedded) return null; // the dongle's UART is always there
  if (!lane) return "Connect to the vehicle first.";
  if (!lane.port) {
    return `Connected through ${lane.label}, which has no raw K-line. Use a K+DCAN cable over Web Serial (Settings → Connection).`;
  }
  return null;
}

/** The raw user holding the line, if any (header status, guards). */
let holder: (RawOpen & { resumeWith?: () => Promise<void>; noResume: boolean }) | undefined;
const leaseFollowers = new Set<(by: string | undefined, label: string | undefined) => void>();
let leaseLabel: string | undefined;
function emitLease(): void {
  for (const f of leaseFollowers) f(holder?.by, leaseLabel);
}

export const broker = new ConnectionBroker({
  async openRaw(_kind, opts) {
    const raw = opts as RawOpen;
    const lane = current;
    const problem = lineProblem(lane);
    if (problem) throw new Error(problem);
    const line: KLine = isEmbedded
      ? { kind: "dongle", uartWsUrl: embeddedEndpoints().uartWsUrl }
      : { kind: "webserial", port: lane!.port! };
    // Set before suspending so the cable's own reconnect (auto-connect, header button) stays off while leased.
    holder = { ...raw, resumeWith: lane?.resume, noResume: false };
    leaseLabel = lane?.label ?? "dongle K-line";
    emitLease();
    try {
      await lane?.suspend();
      const opened = await raw.open(line);
      return {
        transport: opened.transport,
        release: async () => {
          const h = holder;
          try {
            await opened.close();
          } finally {
            holder = undefined;
            leaseLabel = undefined;
            emitLease();
            if (h && !h.noResume) await h.resumeWith?.().catch(() => {});
          }
        },
      };
    } catch (e) {
      const h = holder;
      holder = undefined;
      leaseLabel = undefined;
      emitLease();
      await h?.resumeWith?.().catch(() => {});
      throw e;
    }
  },
});

/** True while a raw user holds the line: the cable must not reconnect EDIABAS underneath it. */
export function isLineLeased(): boolean {
  return holder !== undefined;
}

/** Whether the current connection can lend a raw K-line; the reason when it cannot. */
export function rawLineProblem(): string | null {
  return holder ? null : lineProblem(current);
}

/** Header Disconnect while the line is lent: close the raw user's transport and stay disconnected. */
export async function revokeLease(): Promise<boolean> {
  if (!holder) return false;
  if (holder.busy() && !confirm(`${holder.by} is still running. Disconnecting now can leave the ECU half-flashed. Disconnect anyway?`)) {
    return true;
  }
  holder.noResume = true;
  await holder.revoke();
  return true;
}

/** Subscribe to lease changes: who holds the line and the cable label it was lent from. */
export function onLeaseChange(fn: (by: string | undefined, label: string | undefined) => void): () => void {
  leaseFollowers.add(fn);
  fn(holder?.by, leaseLabel);
  return () => leaseFollowers.delete(fn);
}

/* ── Activity: the header's indicators (EDIABAS job running, raw K-line traffic). ── */

export interface LineActivity {
  /** "STATUS_LESEN on D_MOTOR" while an EDIABAS job runs, else undefined. */
  ediabasJob: string | undefined;
  /** A raw tool (Direct DS2, bootmode) is running an operation on the borrowed line. */
  lineBusy: boolean;
}
const activity: LineActivity = { ediabasJob: undefined, lineBusy: false };
let jobsInFlight = 0;
const activityFollowers = new Set<(a: LineActivity) => void>();
function emitActivity(): void {
  for (const f of activityFollowers) f({ ...activity });
}

/** Raw tools report their operations, so the header can show K-line traffic. */
export function setLineActivity(busy: boolean): void {
  activity.lineBusy = busy;
  emitActivity();
}

export function onActivity(fn: (a: LineActivity) => void): () => void {
  activityFollowers.add(fn);
  fn({ ...activity });
  return () => activityFollowers.delete(fn);
}

/**
 * Every module reaches the cable's EDIABAS through the lane, so wrapping it here sees every job. Methods run on the
 * real instance (`this` = target), which keeps private fields working.
 */
function tracked(e: IEdiabas): IEdiabas {
  return new Proxy(e, {
    get(target, key) {
      const v = Reflect.get(target, key, target) as unknown;
      if (typeof v !== "function") return v;
      if (key !== "job") return v.bind(target);
      return (...args: unknown[]) => {
        jobsInFlight++;
        activity.ediabasJob = `${String(args[1])} on ${String(args[0])}`;
        emitActivity();
        return Promise.resolve((v as (...a: unknown[]) => unknown).apply(target, args)).finally(() => {
          if (--jobsInFlight === 0) activity.ediabasJob = undefined;
          emitActivity();
        });
      };
    },
  });
}

/** The module that opened the cable registers its IEdiabas; `undefined` clears it (disconnect). */
export function attachLane(raw: IEdiabas | undefined, hook?: LaneHook): void {
  const ediabas = raw && tracked(raw);
  if (!raw) {
    jobsInFlight = 0;
    activity.ediabasJob = undefined;
    emitActivity();
  }
  broker.setEdiabas(ediabas);
  current = ediabas && hook ? { ...hook, ediabas } : undefined;
  for (const f of followers) f(current);
}

export function currentLane(): LaneInfo | undefined {
  return current;
}

/**
 * Keep a module's own connection state in step with the shared cable. Calls `fn` now (if a cable is open) and on
 * every change; skipped for changes this module made itself. Modules never unsubscribe: their state must track
 * the lane even while another module is mounted.
 */
export function followLane(owner: string, fn: (l: LaneInfo | undefined) => void): () => void {
  const wrapped = (l: LaneInfo | undefined) => {
    if (l && l.owner === owner) return;
    fn(l);
  };
  followers.add(wrapped);
  if (current) wrapped(current);
  return () => followers.delete(wrapped);
}

/** Shell button: disconnect whoever owns the cable. */
export async function disconnectLane(): Promise<void> {
  await current?.suspend();
}

const connectors = new Map<string, () => Promise<void>>();

/** A module tells the shell how to open the cable with the shared connection settings (needs a user gesture). */
export function registerConnector(owner: string, connect: () => Promise<void>): void {
  connectors.set(owner, connect);
}

export function connectorFor(owner: string): (() => Promise<void>) | undefined {
  return connectors.get(owner);
}

/** Subscribe to cable changes (shell header). */
export function onLaneChange(fn: (l: LaneInfo | undefined) => void): () => void {
  followers.add(fn);
  return () => followers.delete(fn);
}
