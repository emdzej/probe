/**
 * The shell's cable: one EDIABAS session owned by the header, so Connect works on every tab (home included) and
 * not only inside a module. Every module's connect() delegates here. It reads the shared settings (shared/settings)
 * on every connect and the SGBDs from the shared data source. Modules follow it through the lane
 * (shared/broker.ts) like a cable another module opened.
 */
import { resolveDirectory, type CsDirectory } from "@emdzej/csfs-core";
import { createEdiabasSession, setPrimaryConnector, type SessionApp } from "./ediabas-session.svelte";
import { sharedConfig } from "./settings.svelte";
import { onActivity, onLeaseChange, revokeLease } from "./broker";

const ui = $state<{
  ecu: CsDirectory | null;
  connectSessionId: string | null;
  connectToken: string | null;
  showConnectSession: boolean;
}>({ ecu: null, connectSessionId: null, connectToken: null, showConnectSession: false });

const shellApp: SessionApp = {
  get config() {
    return sharedConfig;
  },
  get install() {
    return { ediabasEcu: ui.ecu };
  },
  get connectSessionId() {
    return ui.connectSessionId;
  },
  set connectSessionId(v) {
    ui.connectSessionId = v;
  },
  get connectToken() {
    return ui.connectToken;
  },
  set connectToken(v) {
    ui.connectToken = v;
  },
  get showConnectSession() {
    return ui.showConnectSession;
  },
  set showConnectSession(v) {
    ui.showConnectSession = v;
  },
};

const session = createEdiabasSession("probe", shellApp);
setPrimaryConnector("probe", () => session.connect());

/* While Direct DS2 / bootmode borrow the line, EDIABAS is closed but the cable is still in use: say who has it. */
const lease = $state<{ by: string | undefined; label: string | undefined }>({ by: undefined, label: undefined });
onLeaseChange((by, label) => {
  lease.by = by;
  lease.label = label;
});

/*
 * Activity for the header lights. A light stays on for at least HOLD ms so a 20 ms job still blinks visibly.
 */
const HOLD = 250;
const lights = $state<{ job: string | undefined; line: boolean }>({ job: undefined, line: false });
let jobOff: ReturnType<typeof setTimeout> | undefined;
let lineOff: ReturnType<typeof setTimeout> | undefined;
onActivity((a) => {
  if (a.ediabasJob) {
    clearTimeout(jobOff);
    lights.job = a.ediabasJob;
  } else if (lights.job) {
    clearTimeout(jobOff);
    jobOff = setTimeout(() => (lights.job = undefined), HOLD);
  }
  if (a.lineBusy) {
    clearTimeout(lineOff);
    lights.line = true;
  } else if (lights.line) {
    clearTimeout(lineOff);
    lineOff = setTimeout(() => (lights.line = false), HOLD);
  }
});

export const cable = {
  /** EDIABAS job running right now ("STATUS_LESEN on D_MOTOR"), for the header light. */
  get job(): string | undefined {
    return lights.job;
  },
  /** A raw tool is talking on the borrowed K-line. */
  get lineBusy(): boolean {
    return lights.line;
  },
  get status(): typeof session.connection.status {
    if (lease.by) return { kind: "connected", portInfo: `${lease.label} · ${lease.by}` };
    return session.connection.status;
  },
  /** Raw tool holding the line ("Direct DS2"), if any. */
  get lentTo(): string | undefined {
    return lease.by;
  },
  /** The cable the line was lent from ("USB 0403:6001"), while lent. */
  get lentFrom(): string | undefined {
    return lease.label;
  },
  /** Bimmerz Connect: the relay needs a `sessionId.token` before it can dial. */
  get needsToken() {
    return ui.showConnectSession;
  },
  connect: () => session.connect(),
  /** Ends a raw lease first (that tool closes its transport and EDIABAS stays closed). */
  async disconnect(): Promise<void> {
    if (await revokeLease()) return;
    await session.disconnect();
  },
};

/** Find EDIABAS/Ecu in the shared data root (called by the shell whenever the root changes). */
export async function setCableData(root: CsDirectory | null): Promise<void> {
  ui.ecu = root ? await resolveDirectory(root, "EDIABAS/Ecu") : null;
}

/** Submit the Bimmerz Connect `sessionId.token` blob, then dial. */
export async function submitConnectToken(blob: string): Promise<string | null> {
  const t = blob.trim();
  const dot = t.indexOf(".");
  if (dot <= 0 || dot === t.length - 1) return "Expected sessionId.token";
  ui.connectSessionId = t.slice(0, dot);
  ui.connectToken = t.slice(dot + 1);
  ui.showConnectSession = false;
  await session.connect();
  return null;
}

export function cancelConnectToken(): void {
  ui.showConnectSession = false;
}
