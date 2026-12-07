import { resolveDirectory, type CsDirectory } from "@emdzej/csfs-core";
import { parseDatenFile } from "@emdzej/probe-ncs-daten";
import type { ChassisSource } from "@emdzej/probe-ncs-chassis";
import { virtualDirectoryChassisSource } from "./fs-chassis-source";

/**
 * The two subsystems ncsx actually uses out of a BMW Standard Tools install:
 *
 *   <root>/
 *     NCSEXPER/          coding ─── DATEN, PFL, SGDAT, CFGDAT, WORK
 *     EDIABAS/           wire   ─── Bin (EDIABAS.INI), Ecu (.prg/.grp SGBDs)
 *
 * The user picks the install root and we drill case-insensitively for each
 * canonical subdirectory. Missing subdirectories are surfaced to the UI rather
 * than treated as hard failures.
 *
 * All directories are typed as `CsDirectory` from `@emdzej/csfs-core`,
 * so the same code works for three backing sources:
 *
 *   • Local folder picked via `showDirectoryPicker` → `@emdzej/csfs-fsa`
 *   • OPFS-imported ZIP bundle → `@emdzej/csfs-fsa` rooted at the bundle dir
 *   • Remote install described by `probe data manifest` → `@emdzej/csfs-http`
 */
export interface NcsxInstall {
  /** The root the user picked / imported / mounted. */
  root: CsDirectory;

  // ── NCSEXPER subsystem (coding) ───────────────────────────────────────────
  /** `<root>/NCSEXPER/DATEN` — chassis DATEN tree (required for coding). */
  daten: CsDirectory | null;
  /** `<root>/NCSEXPER/SGDAT` — per-SG BEST scripts (`.ipo` files). */
  ncsSgdat: CsDirectory | null;
  /** `<root>/NCSEXPER/CFGDAT` — COAPI.INI, NCSEXPER.INI etc. */
  ncsCfgdat: CsDirectory | null;
  /** `<root>/NCSEXPER/PFL` — `.pfl` profile files. */
  pfl: CsDirectory | null;
  /** `<root>/NCSEXPER/WORK` — where TRC/MAN files traditionally live. */
  ncsWork: CsDirectory | null;

  // ── EDIABAS subsystem (wire / ECU access) ─────────────────────────────────
  /** `<root>/EDIABAS/Ecu` — SGBD `.prg` / `.grp` files. */
  ediabasEcu: CsDirectory | null;
  /** `<root>/EDIABAS/Bin` — EDIABAS.INI + interface DLLs (not needed in browser). */
  ediabasBin: CsDirectory | null;

  // ── Derived: chassis catalogue (from BR_REF.DAT under daten) ──────────────
  /** Chassis codes listed in BR_REF.DAT, e.g. ["E36", "E46", "E60", …]. */
  chassisCodes: string[];

  // ── Adapter ───────────────────────────────────────────────────────────────
  /**
   * `ChassisSource` rooted at `daten`, ready to feed `loadChassis()`. Lazily
   * built so we don't reach into the daten handle if it's null.
   */
  datenSource: ChassisSource | null;
}

export class NcsxInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NcsxInstallError";
  }
}

/** Whether the install has the minimum needed to start coding (DATEN with a parseable BR_REF). */
export function isCodingReady(install: NcsxInstall): boolean {
  return install.daten !== null && install.chassisCodes.length > 0;
}

/** Whether the install has what we'll need for the wire layer (EDIABAS Ecu). */
export function isWireReady(install: NcsxInstall): boolean {
  return install.ediabasEcu !== null;
}

/**
 * Discover the install layout under `root`. Drills case-insensitively for each
 * canonical subdirectory via csfs's `resolveDirectory` (so the same code handles
 * Windows-cased dumps, rsync'd lowercased trees, and remote installs whose
 * the manifest preserves the on-disk casing). Falls back to "the user picked
 * NCSEXPER directly" if there's no NCSEXPER subfolder but there *is* a DATEN
 * one — convenience for folks who copy just the NCSEXPER tree.
 */
export async function discoverNcsxInstall(
  root: CsDirectory,
): Promise<NcsxInstall> {
  const [
    daten,
    ncsSgdat,
    ncsCfgdat,
    pfl,
    ncsWork,
    ediabasEcu,
    ediabasBin,
  ] = await Promise.all([
    /* resolveDirectory walks a slash-separated path one segment at a
       time, each matched case-insensitively. */
    resolveDirectory(root, "NCSEXPER/DATEN"),
    resolveDirectory(root, "NCSEXPER/SGDAT"),
    resolveDirectory(root, "NCSEXPER/CFGDAT"),
    resolveDirectory(root, "NCSEXPER/PFL"),
    resolveDirectory(root, "NCSEXPER/WORK"),
    resolveDirectory(root, "EDIABAS/Ecu"),
    resolveDirectory(root, "EDIABAS/Bin"),
  ]);

  /* Fallback: user picked NCSEXPER directly (no NCSEXPER subdir, but
     DATEN at root level). */
  let resolvedDaten = daten;
  let resolvedNcsSgdat = ncsSgdat;
  let resolvedNcsCfgdat = ncsCfgdat;
  let resolvedPfl = pfl;
  let resolvedNcsWork = ncsWork;
  if (!resolvedDaten) {
    const datenDirect = await resolveDirectory(root, "DATEN");
    if (datenDirect) {
      resolvedDaten = datenDirect;
      resolvedNcsSgdat ??= await resolveDirectory(root, "SGDAT");
      resolvedNcsCfgdat ??= await resolveDirectory(root, "CFGDAT");
      resolvedPfl ??= await resolveDirectory(root, "PFL");
      resolvedNcsWork ??= await resolveDirectory(root, "WORK");
    }
  }
  /* Or: user picked the DATEN folder itself (BR_REF.DAT directly at root). */
  if (!resolvedDaten && (await root.file("BR_REF.DAT"))) {
    resolvedDaten = root;
  }

  if (!resolvedDaten) {
    throw new NcsxInstallError(
      `Couldn't find NCSEXPER/DATEN/BR_REF.DAT in ${root.name ? `“${root.name}”` : "this data folder"}. ` +
        `Choose the install root (the folder holding NCSEXPER/, EDIABAS/ and EC-APPS/), or NCSEXPER/ itself; ` +
        `a remote folder needs the same layout and its csfs-manifest.json.`,
    );
  }

  const datenSource = virtualDirectoryChassisSource(resolvedDaten);
  const chassisCodes = await readChassisCodes(datenSource);

  return {
    root,
    daten: resolvedDaten,
    ncsSgdat: resolvedNcsSgdat,
    ncsCfgdat: resolvedNcsCfgdat,
    pfl: resolvedPfl,
    ncsWork: resolvedNcsWork,
    ediabasEcu,
    ediabasBin,
    chassisCodes,
    datenSource,
  };
}

/**
 * Read BR_REF.DAT under the daten root and extract the chassis-code list from
 * the `BR_ZEILE` block.
 */
async function readChassisCodes(source: ChassisSource): Promise<string[]> {
  try {
    const bytes = await source.read("BR_REF.DAT");
    const file = parseDatenFile(bytes);
    const brZeile = file.blocks.find((b) => b.name === "BR_ZEILE");
    if (!brZeile) return [];
    const out: string[] = [];
    for (const row of brZeile.rows) {
      for (const value of Object.values(row)) {
        if (typeof value === "string" && value.length > 0) {
          out.push(value);
          break;
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}
