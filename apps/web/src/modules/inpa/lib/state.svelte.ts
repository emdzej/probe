/**
 * Top-level reactive app state.
 *
 * Built with Svelte 5 runes (`$state`) so any component reading the
 * exported `app` object re-renders when fields mutate. Keep the surface
 * shallow — components that need deep reactivity should bind directly
 * to nested `$state` objects, not derive copies via `$derived` that
 * lose the runtime tracking.
 *
 * Why a singleton: the app is single-document — one INPA install root,
 * one running script at a time. Mirrors `apps/web/src/lib/state.svelte.ts`
 * in ediabasx.
 */

import type { InpaInstall, IpoEntry } from "@emdzej/probe-inpa-web-provider";
import { type WebConfig } from "./config.js";
import { sharedConfig } from "../../../shared/settings.svelte";

export type AppView = "welcome" | "install" | "browse";

/** Main pane inside the browse view: run scripts, or edit / compile IPS sources. */
export type AppTab = "run" | "editor";

interface AppState {
  /** Which top-level pane is showing. Driven by the picker UI. */
  view: AppView;
  /** Run scripts vs. the IPS editor (browse view only). */
  tab: AppTab;
  /** Resolved INPA install layout, once the user picks a root. */
  install: InpaInstall | null;
  /** IPO files under SGDAT + CFGDAT, post-discovery. */
  ipoFiles: IpoEntry[];
  /** Currently selected IPO (UI-side only — not parsed/loaded yet). */
  selectedIpo: IpoEntry | null;
  /** Most recent error to surface in the UI (banner / toast). */
  error: string | null;
  /** Connection / interface config, persisted to localStorage. */
  config: WebConfig;
  /** Settings modal visibility. */
  showSettings: boolean;
  /** Bimmerz Connect: transient session ID (not persisted). */
  connectSessionId: string | null;
  /** Bimmerz Connect: transient initiator token (not persisted). */
  connectToken: string | null;
  /** Bimmerz Connect: session prompt modal visibility. */
  showConnectSession: boolean;
}

export const app = $state<AppState>({
  view: "welcome",
  tab: "run",
  install: null,
  ipoFiles: [],
  selectedIpo: null,
  error: null,
  config: sharedConfig, // the one live settings object (shell Settings pane)
  showSettings: false,
  connectSessionId: null,
  connectToken: null,
  showConnectSession: false,
});
