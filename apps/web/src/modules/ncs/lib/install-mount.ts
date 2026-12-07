/** NCS's view of the shared data root (see shared/data-source.svelte.ts): NCSEXPER/DATEN, EDIABAS/Ecu, SGDAT. */
import { type CsDirectory } from "@emdzej/csfs-core";
import { discoverNcsxInstall } from "./daten-install";
import { app } from "./state.svelte";
import { getLogger } from "@emdzej/probe-logger";
import { loadTranslations } from "./translations";

const log = getLogger("NCSX.web.translations");

/** Everything derived from the previous install; dropped whenever the data root changes. */
function clearDerived(): void {
  app.chassis = null;
  app.identity = null;
  app.selectedSg = null;
  app.selectedModule = null;
  app.functionList = null;
  app.lastReadNetto = null;
  app.availableJobs = null;
}

/* Bumped per mount, so a slow Translations.csv read can't land on a newer data root. (Comparing `app.install`
   to the mounted object doesn't work: `$state` hands back a proxy, never the same reference.) */
let generation = 0;

export async function mountNcsInstall(root: CsDirectory): Promise<void> {
  const install = await discoverNcsxInstall(root);
  clearDerived();
  app.install = install;
  app.error = null;
  app.view = "browse-chassis";
  // Hints are optional: load them alongside, never block or fail the mount on them.
  app.translations = null;
  app.translationsPath = null;
  const mine = ++generation;
  void loadTranslations(root)
    .then((t) => {
      if (mine !== generation) return; // the data root changed meanwhile
      app.translations = t?.file ?? null;
      app.translationsPath = t?.path ?? null;
      if (t) log.info({ path: t.path, entries: t.file.entries.size }, "translations loaded");
      else log.info("no Translations.csv in the data source; hints show raw keywords");
    })
    .catch((err: unknown) => log.warn({ err }, "failed to read Translations.csv"));
}

export function clearNcsInstall(): void {
  generation++;
  clearDerived();
  app.install = null;
  app.translations = null;
  app.translationsPath = null;
  app.view = "picker";
}
