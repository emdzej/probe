/** INPA's view of the shared data root (see shared/data-source.svelte.ts): scripts under EC-APPS/INPA, SGBDs under EDIABAS/Ecu. */
import { type CsDirectory } from "@emdzej/csfs-core";
import { discoverInpaInstall, listIpoFiles } from "@emdzej/probe-inpa-web-provider";
import { app } from "./state.svelte";
import { settings, isStartupIpo } from "./settings.svelte";

export async function mountInpaInstall(root: CsDirectory): Promise<void> {
  const install = await discoverInpaInstall(root);
  const ipoFiles = [];
  if (install.sgdat) ipoFiles.push(...(await listIpoFiles(install.sgdat, "SGDAT")));
  if (install.cfgdat) ipoFiles.push(...(await listIpoFiles(install.cfgdat, "CFGDAT")));
  app.install = install;
  app.ipoFiles = ipoFiles;
  // The pinned start script is a Script list feature; Script search starts empty, Startup script picks STARTUS (App).
  app.selectedIpo =
    settings.launchMode === "list" && settings.startupIpo ? (ipoFiles.find((e) => isStartupIpo(e.name)) ?? null) : null;
  app.error = null;
  app.view = "browse";
}

export function clearInpaInstall(): void {
  app.install = null;
  app.ipoFiles = [];
  app.selectedIpo = null;
  if (app.tab !== "editor") app.view = "welcome";
}
