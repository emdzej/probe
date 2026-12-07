/**
 * Where each file of a source goes in a PROBE data bundle, or why it's left out. The rules follow what PROBE reads
 * (EDIABAS/Ecu, EC-APPS/INPA/{CFGDAT,SGDAT}, NCSEXPER/{DATEN,SGDAT,CFGDAT,PFL}, SP-Daten sets, Translations.csv)
 * and nothing else: Windows programs, drivers, documentation and the WinKFP program tree are dropped.
 *
 * SP-Daten sets stay sets (`<name>/data`, `sgdat`, `kmmData`, `format`, `cfgdat`), one per car, which is how PROBE's
 * Flash reads them. WinKFP's own import instead merges every set into one tree and regenerates the logistics files
 * (`HWNR.DA2`, `KFCONFxx.DA2`) across them; PROBE doesn't need that. A set's `ecu/` (SGBDs) moves into
 * `EDIABAS/Ecu` and its `daten/` (the chassis's NCS coding data) into `NCSEXPER/DATEN/<chassis>`, where the
 * duplicates are found and dropped.
 */

/** Canonical folder spellings in the bundle (sources mix cases: EC-APPS / ec-apps, Ecu / ECU). */
export const DIR = {
  ecu: "EDIABAS/Ecu",
  ediabasIni: "EDIABAS/Bin/EDIABAS.INI",
  inpaCfgdat: "EC-APPS/INPA/CFGDAT",
  inpaSgdat: "EC-APPS/INPA/SGDAT",
  ncsDaten: "NCSEXPER/DATEN",
  ncsSgdat: "NCSEXPER/SGDAT",
  ncsCfgdat: "NCSEXPER/CFGDAT",
  ncsPfl: "NCSEXPER/PFL",
  ncsWork: "NCSEXPER/WORK",
} as const;

/** The area a file belongs to, for the overview. */
export type Area = "EDIABAS" | "INPA" | "NCS" | "SP-Daten" | "Translations" | "Other";

/** What to do with one file, decided from its path alone (content checks come in the plan). */
export type Route =
  | { kind: "keep"; target: string; area: Area }
  /** An .ipo in an SGDAT: its header decides INPA (v5) or NCS (v1). `target` is where its name puts it. */
  | { kind: "ipo"; name: string; area: Area }
  /** A Translations.csv: one survives, the newest (decided in the plan). */
  | { kind: "translations" }
  | { kind: "drop"; reason: string; area: Area };

/** SP-Daten subfolders the bundle keeps, by their lower-case name → canonical name. */
const SP_KEEP: Record<string, string> = {
  data: "data",
  sgdat: "sgdat",
  kmmdata: "kmmData",
  kmmdat: "kmmData",
  format: "format",
  cfgdat: "cfgdat",
};

const lower = (s: string) => s.toLowerCase();
const ext = (name: string) => lower(name.slice(name.lastIndexOf(".") + 1));

/** Route a file of a standard install (a path relative to the install root, segments as stored). */
export function routeInstall(segments: readonly string[]): Route {
  const s = segments.map(lower);
  const name = segments[segments.length - 1]!;
  if (s.length === 1) {
    if (s[0] === "translations.csv") return { kind: "translations" };
    if (s[0] === "csfs-manifest.json") return { kind: "drop", reason: "the old manifest (a new one is written)", area: "Other" };
    if (s[0] === "index.json") return { kind: "drop", reason: "old per-folder listing (csfs-manifest.json replaces it)", area: "Other" };
    return { kind: "drop", reason: "not used by PROBE", area: "Other" };
  }
  if (s[s.length - 1] === "index.json") {
    return { kind: "drop", reason: "old per-folder listing (csfs-manifest.json replaces it)", area: "Other" };
  }
  switch (s[0]) {
    case "ediabas":
      if (s[1] === "ecu" && s.length === 3) return { kind: "keep", target: `${DIR.ecu}/${name}`, area: "EDIABAS" };
      if (s[1] === "bin" && s.length === 3 && s[2] === "ediabas.ini") return { kind: "keep", target: DIR.ediabasIni, area: "EDIABAS" };
      return { kind: "drop", reason: "EDIABAS programs, drivers and documentation", area: "EDIABAS" };
    case "ec-apps":
      if (s[1] === "inpa") {
        if (s[2] === "cfgdat" && s.length === 4) return { kind: "keep", target: `${DIR.inpaCfgdat}/${name}`, area: "INPA" };
        if (s[2] === "sgdat" && s.length === 4) {
          return ext(name) === "ipo"
            ? { kind: "ipo", name, area: "INPA" }
            : { kind: "keep", target: `${DIR.inpaSgdat}/${name}`, area: "INPA" };
        }
        return { kind: "drop", reason: "INPA programs and help", area: "INPA" };
      }
      if (s[1] === "nfs") return { kind: "drop", reason: "WinKFP's program tree (PROBE flashes from SP-Daten sets)", area: "SP-Daten" };
      return { kind: "drop", reason: "not used by PROBE", area: "Other" };
    case "ncsexper":
      if (s[1] === "daten" && s.length >= 3) return { kind: "keep", target: [DIR.ncsDaten, ...segments.slice(2)].join("/"), area: "NCS" };
      if (s[1] === "sgdat" && s.length === 3) {
        return ext(name) === "ipo"
          ? { kind: "ipo", name, area: "NCS" }
          : { kind: "keep", target: `${DIR.ncsSgdat}/${name}`, area: "NCS" };
      }
      if (s[1] === "cfgdat" && s.length === 3) return { kind: "keep", target: `${DIR.ncsCfgdat}/${name}`, area: "NCS" };
      if (s[1] === "pfl" && s.length === 3) return { kind: "keep", target: `${DIR.ncsPfl}/${name}`, area: "NCS" };
      if (s[1] === "work") return { kind: "drop", reason: "NCS Expert's work files (outputs of earlier runs)", area: "NCS" };
      return { kind: "drop", reason: "NCS Expert programs and tables", area: "NCS" };
    case "bmw software":
      if (s[s.length - 1] === "translations.csv") return { kind: "translations" };
      return { kind: "drop", reason: "Windows coding tools", area: "Other" };
    default:
      if (s[s.length - 1] === "translations.csv") return { kind: "translations" };
      return { kind: "drop", reason: "not used by PROBE", area: "Other" };
  }
}

/**
 * Route a file of an SP-Daten set (path relative to the set's folder). `set` is the set's name in the bundle,
 * `chassis` its series (from cfgdat/coapi.ini, or the name), for its NCS coding data.
 */
export function routeSpDaten(segments: readonly string[], set: string, chassis: string | null): Route {
  const s = segments.map(lower);
  const name = segments[segments.length - 1]!;
  if (s[s.length - 1] === "index.json") return { kind: "drop", reason: "old per-folder listing (csfs-manifest.json replaces it)", area: "Other" };
  if (s.length >= 2 && s[0] === "ecu" && s.length === 2) return { kind: "keep", target: `${DIR.ecu}/${name}`, area: "EDIABAS" };
  if (s.length >= 2 && s[0] === "daten") {
    if (!chassis) return { kind: "drop", reason: "coding data of an unknown chassis", area: "NCS" };
    return { kind: "keep", target: [DIR.ncsDaten, chassis, ...segments.slice(1)].join("/"), area: "NCS" };
  }
  const keep = s.length >= 2 ? SP_KEEP[s[0]!] : undefined;
  if (keep) return { kind: "keep", target: [set, keep, ...segments.slice(1)].join("/"), area: "SP-Daten" };
  if (s[0] === "work") return { kind: "drop", reason: "WinKFP's work files", area: "SP-Daten" };
  return { kind: "drop", reason: "not used by PROBE", area: "SP-Daten" };
}

/** `E46` from coapi.ini's `Baureihe = E46`, else from a name like `E46_v74`. */
export function chassisOf(coapiIni: string | null, setName: string): string | null {
  const m = coapiIni?.match(/^\s*Baureihe\s*=\s*([A-Za-z]\d{2,3})\b/im);
  if (m) return m[1]!.toUpperCase();
  const n = setName.match(/^([A-Za-z]\d{2,3})(?:[_\-.]|$)/);
  return n ? n[1]!.toUpperCase() : null;
}
