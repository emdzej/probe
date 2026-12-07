/**
 * NFS's view of the shared data root: SGBDs under `EDIABAS/Ecu`, plus every SP-Daten drop found in it.
 *
 * A drop is a chassis SP-Daten folder (e.g. `E46_v74/`) laid out as `data/gdaten/HWNR.DA2`, `data/<SG_TYP>/`
 * firmware, `kmmData/`, `sgdat/`; that is the layout the resolver and the flash runtime read. Drops can sit
 * anywhere convenient next to the INPA/NCS folders, so discovery looks at the root itself, each top-level folder,
 * and `EC-APPS/NFS/DATA` and its subfolders. Deeper trees (EDIABAS, NCSEXPER) are not walked: one listing per
 * folder is a network round trip on a remote data source.
 */
import { resolveDirectory, type CsDirectory } from "@emdzej/csfs-core";
import type { NfsxInstall, SpDatenDrop } from "./state.svelte";

/** True when `dir` is a drop: it has `data/gdaten/HWNR.DA2`. */
export async function isSpDatenDrop(dir: CsDirectory): Promise<boolean> {
  const gdaten = await resolveDirectory(dir, "data/gdaten");
  return gdaten !== null && (await gdaten.file("HWNR.DA2")) !== null;
}

async function subdirs(dir: CsDirectory): Promise<CsDirectory[]> {
  const out: CsDirectory[] = [];
  for (const e of await dir.entries()) {
    if (e.kind !== "directory") continue;
    const d = await dir.directory(e.name);
    if (d) out.push(d);
  }
  return out;
}

export async function findSpDatenDrops(root: CsDirectory): Promise<SpDatenDrop[]> {
  const nfsData = await resolveDirectory(root, "EC-APPS/NFS/DATA");
  const candidates: Array<{ path: string; dir: CsDirectory }> = [
    { path: "", dir: root },
    ...(await subdirs(root)).map((d) => ({ path: d.name, dir: d })),
  ];
  if (nfsData) {
    candidates.push({ path: "EC-APPS/NFS/DATA", dir: nfsData });
    for (const d of await subdirs(nfsData)) candidates.push({ path: `EC-APPS/NFS/DATA/${d.name}`, dir: d });
  }
  const hits = await Promise.all(candidates.map(async (c) => ((await isSpDatenDrop(c.dir)) ? c : null)));
  return hits
    .filter((c): c is { path: string; dir: CsDirectory } => c !== null)
    .map((c) => ({ path: c.path || "(data root)", dir: c.dir }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function discoverInstall(root: CsDirectory): Promise<NfsxInstall> {
  const [ediabasEcu, spDatenDrops] = await Promise.all([resolveDirectory(root, "EDIABAS/Ecu"), findSpDatenDrops(root)]);
  return { root, ediabasEcu, spDatenDrops, spDaten: spDatenDrops[0]?.dir ?? null };
}
