/**
 * Load the SP-Daten snapshot into `app.spDaten` after a fresh install
 * mount. Called from both `InstallPicker` (first mount) and
 * `SettingsDialog > Data > Change folder…` so all views see the same
 * parsed lookups.
 *
 * The install may legitimately lack an SP-Daten dir (bootmode /
 * directmode / MS45 / tune / checksum flows don't need one). We
 * surface that as `spDaten = null` and leave the OEM views to render
 * a "pick an install with SP-Daten" state.
 */
import { loadSpDatenFromSource } from "@emdzej/probe-nfs-resolver";
import { app, type NfsxInstall } from "./state.svelte";
import { createVfsSpDatenSource } from "./vfs-sp-daten-source";

export async function loadSpDatenIntoState(install: NfsxInstall): Promise<void> {
  app.selectedHwnr = null;
  if (!install.spDaten) {
    app.spDaten = null;
    app.spDatenLoading = false;
    return;
  }
  app.spDatenLoading = true;
  try {
    // `install.spDaten` is a drop root (install-discovery.ts), so the resolver's default relative paths line up.
    const source = createVfsSpDatenSource(install.spDaten);
    const sp = await loadSpDatenFromSource(source);
    app.spDaten = sp;
  } catch (err) {
    app.spDaten = null;
    app.error = `SP-Daten load failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    app.spDatenLoading = false;
  }
}

export function clearSpDatenState(): void {
  app.spDaten = null;
  app.spDatenLoading = false;
  app.selectedHwnr = null;
}
