/**
 * The app-wide ConnectionBroker. Modules attach the EDIABAS of their cable and register how to free the port;
 * exclusive users (NFS bootmode) take a raw lease, which drains the lane, releases the cable and hands over the port.
 */
import { ConnectionBroker } from "@emdzej/probe-session";
import type { IEdiabas } from "@emdzej/probe-ediabas-core";

export interface LaneHook {
  /** Which module owns the physical cable (its connect code opened it). */
  owner: string;
  /** Shown in the shell: "Web Serial @ 115200", "Server · ws://…". */
  label: string;
  /** Close the cable. Called with the lane drained (raw lease) or on user disconnect. */
  suspend(): Promise<void>;
}

export interface LaneInfo extends LaneHook {
  ediabas: IEdiabas;
}

let current: LaneInfo | undefined;
const followers = new Set<(l: LaneInfo | undefined) => void>();

export interface RawOpen {
  /** Open the exclusive transport (called after the lane released the port). */
  open(): Promise<{ transport: unknown; close(): Promise<void> | void }>;
}

export const broker = new ConnectionBroker({
  async openRaw(_kind, opts) {
    const { open } = opts as RawOpen;
    await current?.suspend();
    const raw = await open();
    return { transport: raw.transport, release: () => raw.close() };
  },
});

/** The module that opened the cable registers its IEdiabas; `undefined` clears it (disconnect). */
export function attachLane(ediabas: IEdiabas | undefined, hook?: LaneHook): void {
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
