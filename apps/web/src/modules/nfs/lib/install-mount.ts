/** NFS's view of the shared data root (see shared/data-source.svelte.ts): SP-Daten under EC-APPS/NFS/DATA, SGBDs under EDIABAS/Ecu. */
import { type CsDirectory } from "@emdzej/csfs-core";
import { discoverInstall } from "./install-discovery";
import { clearSpDatenState, loadSpDatenIntoState } from "./sp-daten-loader";
import { app } from "./state.svelte";

export async function mountNfsInstall(root: CsDirectory): Promise<void> {
  const install = await discoverInstall(root);
  app.install = install;
  app.error = null;
  void loadSpDatenIntoState(install);
  app.oemView = "browse";
}

export function clearNfsInstall(): void {
  app.install = null;
  app.oemView = "picker";
  clearSpDatenState();
}
