import { type CsDirectory } from "@emdzej/csfs-core";
import type { ChecksumEcu, ChecksumFileReport } from "./checksum-file";
import type { SpDaten } from "@emdzej/probe-nfs-resolver";
import { type WebConfig } from "./config";
import { sharedConfig } from "../../../shared/settings.svelte";

export type Scope = "oem" | "flashing";

export type OemView =
  | "picker"
  | "browse"
  | "plan"
  | "check"
  | "backup"
  | "flash"
  | "verify";

export type FlashingTab = "checksum" | "tune" | "directmode" | "bootmode";

/**
 * Discovered install layout. Directory fields are typed as
 * `CsDirectory` from `@emdzej/csfs-core` so the same code
 * works against three backings:
 *
 *   • Local folder picked via `showDirectoryPicker` → `@emdzej/csfs-fsa`
 *   • OPFS-imported bundle → `@emdzej/csfs-fsa` over the OPFS handle
 *   • Remote install described by `probe data manifest` → `@emdzej/csfs-http`
 */
export interface NfsxInstall {
  /** The root the user picked / mounted. */
  root: CsDirectory;
  /** `<root>/EDIABAS/Ecu` — SGBD `.prg` / `.grp` files. */
  ediabasEcu: CsDirectory | null;
  /** Every SP-Daten drop found in the data root (see install-discovery.ts). */
  spDatenDrops: SpDatenDrop[];
  /** The drop in use (the first found, or the one picked in Browse); null when there is none. */
  spDaten: CsDirectory | null;
}

/** A chassis SP-Daten folder: `data/gdaten/`, `data/<SG_TYP>/`, `kmmData/`, `sgdat/`. */
export interface SpDatenDrop {
  /** Path from the data root, e.g. `E46_v74`. */
  path: string;
  dir: CsDirectory;
}

export interface ChecksumState {
  fileName: string | null;
  fileSize: number | null;
  /** The file as loaded; never changed. */
  bytes: Uint8Array | null;
  report: ChecksumFileReport | null;
  /** The ECU the user picked; "" = recognise it from the file. */
  ecu: ChecksumEcu | "";
}

interface AppState {
  scope: Scope;

  // OEM
  oemView: OemView;
  install: NfsxInstall | null;
  /**
   * Parsed SP-Daten snapshot. Loaded eagerly once an install is
   * mounted so Browse / Plan / Check / Flash / Verify all read from
   * one authoritative source. `null` while loading or when the
   * install has no SP-Daten dir. Warnings / parse errors surface
   * through `error` if any file failed to parse.
   */
  spDaten: SpDaten | null;
  /** True while `spDaten` is being loaded — drives spinners in OEM views. */
  spDatenLoading: boolean;
  /**
   * HWNR the user picked in Browse — drives Plan and its downstream
   * views (Check / Flash / Verify). Cleared when install changes.
   */
  selectedHwnr: string | null;

  // Flashing
  flashingTab: FlashingTab;
  checksumState: ChecksumState;

  // Shared
  config: WebConfig;
  showSettings: boolean;
  showAbout: boolean;
  /** Whether the Bimmerz Connect session-token dialog is open. */
  showConnectSession: boolean;
  /** Bimmerz Connect: transient session ID (not persisted). */
  connectSessionId: string | null;
  /** Bimmerz Connect: transient initiator token (not persisted). */
  connectToken: string | null;
  error: string | null;
  busy: boolean;
}

export const app: AppState = $state({
  scope: "oem",

  oemView: "picker",
  install: null,
  spDaten: null,
  spDatenLoading: false,
  selectedHwnr: null,

  flashingTab: "checksum",
  checksumState: {
    fileName: null,
    fileSize: null,
    bytes: null,
    report: null,
    ecu: "",
  },

  config: sharedConfig, // the one live settings object (shell Settings pane)
  showSettings: false,
  showAbout: false,
  showConnectSession: false,
  connectSessionId: null,
  connectToken: null,
  error: null,
  busy: false,
});
