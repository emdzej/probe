/**
 * Connection lifecycle for INPA. The cable code itself is the shared session (shared/ediabas-session.svelte.ts, the same
 * one NCS and NFS use); this file keeps INPA's phase/message model for its UI and mirrors the shared session into it.
 *
 * Mirrors `apps/web/src/lib/runtime.svelte.ts` in ediabasx-web: one
 * `IEdiabas` instance regardless of mode, built lazily when the user
 * clicks Connect.
 *
 *   • Embedded mode — local Web Serial / J2534 / Gateway interface
 *     wrapped in `EmbeddedEdiabas` with a `loadSgbdResolver` that
 *     reads SGBD bytes from the INPA install's directory handle.
 *
 *   • Client mode — remote `EdiabasClient` against an ediabasx-server,
 *     either direct WebSocket or Bimmerz Connect relay. Server owns
 *     the cable + SGBD catalogue, so no local install needed.
 *
 * Why separate from `runtime.svelte.ts`: the runtime is per-IPO
 * (rebuilt each time the user switches scripts) but the connection is
 * per-session (the user picks a port once, then runs many scripts).
 * Keeping them apart means switching scripts doesn't re-prompt for a
 * port, and disconnect/reconnect doesn't tear down the script runtime.
 */

import { followLane, registerConnector } from "../../../shared/broker";
import { createEdiabasSession, type SessionApp } from "../../../shared/ediabas-session.svelte";
import type { IEdiabas } from "@emdzej/probe-ediabas-core";
import { app } from "./state.svelte.js";

export type ConnectionPhase =
  | "idle"           // no connection attempted yet
  | "connecting"     // requesting port / opening socket
  | "connected"      // ready to run jobs
  | "error"          // connect failed
  | "disconnected";  // user explicitly disconnected

interface ConnectionUiState {
  phase: ConnectionPhase;
  /** Human-friendly status line for the connection pill / banner. */
  message: string;
  /** Most recent error from connect. Cleared on a successful connect. */
  errorMessage: string | null;
}

export const connection = $state<ConnectionUiState>({
  phase: "idle",
  message: "Not connected",
  errorMessage: null,
});

/** INPA's install keeps the EDIABAS/Ecu folder as `ecu`; the shared session calls it `ediabasEcu`. */
const sessionApp: SessionApp = {
  get config() {
    return app.config;
  },
  get install() {
    return app.install ? { ediabasEcu: app.install.ecu ?? null } : null;
  },
  get connectSessionId() {
    return app.connectSessionId;
  },
  set connectSessionId(v) {
    app.connectSessionId = v;
  },
  get connectToken() {
    return app.connectToken;
  },
  set connectToken(v) {
    app.connectToken = v;
  },
  get showConnectSession() {
    return app.showConnectSession;
  },
  set showConnectSession(v) {
    app.showConnectSession = v;
  },
};

const session = createEdiabasSession("inpa", sessionApp);

function setStatus(phase: ConnectionPhase, message: string): void {
  connection.phase = phase;
  connection.message = message;
}

/** Mirror the shared session's status (own connect, or a cable another module opened) into INPA's phase model. */
function syncFromSession(): void {
  const st = session.connection.status;
  if (st.kind === "connected") {
    setStatus("connected", `Connected: ${st.portInfo}`);
    connection.errorMessage = null;
  } else if (st.kind === "connecting") {
    setStatus("connecting", "Connecting…");
  } else if (st.kind === "error") {
    setStatus("error", "Connect failed");
    connection.errorMessage = st.message;
  } else if (connection.phase === "connected" || connection.phase === "connecting") {
    setStatus("disconnected", "Disconnected");
    connection.errorMessage = null;
  }
}

followLane("inpa", () => syncFromSession());

export async function connect(): Promise<void> {
  if (connection.phase !== "connected") setStatus("connecting", "Connecting…");
  await session.connect();
  syncFromSession();
}

export async function disconnect(): Promise<void> {
  await session.disconnect();
  setStatus("disconnected", "Disconnected");
  connection.errorMessage = null;
}

/**
 * Snapshot of the active IEdiabas for the runtime builder; `null` when no cable is connected (the provider's
 * `init()` then fails naturally and the dispatcher turns it into a job error / retry dialog).
 */
export function getActiveIEdiabas(): IEdiabas | null {
  return session.connection.session?.ediabas ?? null;
}

export function isConnected(): boolean {
  return connection.phase === "connected" && session.connection.session !== null;
}

/**
 * Marker for legacy callers. The old `getActiveTransport()` returned a raw EdiabasInterface; the IEdiabas wrapper
 * hides that now.
 *
 * @deprecated Use `getActiveIEdiabas()`.
 */
export function getActiveTransport(): never {
  throw new Error("getActiveTransport() was removed; use getActiveIEdiabas()");
}

registerConnector("inpa", connect);
