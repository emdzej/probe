/**
 * The one live settings object of the app. Every module's `app.config` IS this object (same proxy), so a change in
 * the shell's Settings pane is seen by every module at once, and the cable reads it at connect time.
 * Persisted on every change (see `persistSettings`), logging applied live.
 */
import { loadConfig, resetConfig, saveConfig, type WebConfig } from "./config";
import { applyLoggerConfig } from "./logger-wiring";

export const sharedConfig: WebConfig = $state(loadConfig());

/** Write the shared config through to localStorage and the logger. Call after editing it. */
export function persistSettings(): void {
  saveConfig($state.snapshot(sharedConfig) as WebConfig);
  applyLoggerConfig(sharedConfig.logging);
}

/** Reset connection settings to defaults, in place (keeps the shared object identity). */
export function resetSharedConfig(): void {
  const fresh = resetConfig();
  const logging = sharedConfig.logging;
  for (const k of Object.keys(sharedConfig) as (keyof WebConfig)[]) delete sharedConfig[k];
  Object.assign(sharedConfig, fresh, { logging });
  persistSettings();
}

export type SettingsTab = "connection" | "logging" | "diagnose" | "data";

export const settingsUi = $state<{ open: boolean; tab: SettingsTab }>({ open: false, tab: "connection" });

export function openSettings(tab: SettingsTab = "connection"): void {
  settingsUi.tab = tab;
  settingsUi.open = true;
}
