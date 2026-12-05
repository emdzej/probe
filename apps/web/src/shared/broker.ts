/**
 * The app-wide ConnectionBroker. Modules attach the EDIABAS of their cable and register how to free the port;
 * exclusive users (NFS bootmode) take a raw lease, which drains the lane, releases the cable and hands over the port.
 */
import { ConnectionBroker } from "@emdzej/probe-session";
import type { IEdiabas } from "@emdzej/probe-ediabas-core";

export interface LaneHook {
  /** Release the physical port (close the cable's EDIABAS interface). Called with the lane already drained. */
  suspend(): Promise<void>;
}

let hook: LaneHook | undefined;

export interface RawOpen {
  /** Open the exclusive transport (called after the lane released the port). */
  open(): Promise<{ transport: unknown; close(): Promise<void> | void }>;
}

export const broker = new ConnectionBroker({
  async openRaw(_kind, opts) {
    const { open } = opts as RawOpen;
    await hook?.suspend();
    const raw = await open();
    return { transport: raw.transport, release: () => raw.close() };
  },
});

export function attachLane(ediabas: IEdiabas | undefined, h?: LaneHook): void {
  broker.setEdiabas(ediabas);
  hook = ediabas ? h : undefined;
}
