/**
 * Plan a bundle: walk every source, route each file (rules.ts), sort IPOs by their header version, keep the newest
 * Translations.csv, and fold files that land on the same target: identical content (size, then SHA-256) keeps one,
 * different content is a conflict with a default choice the caller may change. Nothing is written here.
 */
import { resolveDirectory, resolveFile, type CsDirectory } from "@emdzej/csfs-core";
import { chassisOf, DIR, routeInstall, routeSpDaten, type Area, type Route } from "./rules.js";

export interface Source {
  /** For the overview: a folder name or a zip's file name. */
  label: string;
  root: CsDirectory;
}

export interface FileRef {
  /** Index into the sources. */
  source: number;
  /** Path relative to the source's root, as stored. */
  path: string;
  size: number;
}

export interface Copy {
  target: string;
  from: FileRef;
  area: Area;
  /** Why it moved, when the target isn't simply where it was ("v1 script found under INPA"). */
  note?: string;
}

export interface Left {
  from: FileRef;
  area: Area;
  reason: string;
}

export interface Conflict {
  target: string;
  area: Area;
  /** Different contents for one target; `chosen` indexes this list. */
  candidates: FileRef[];
  chosen: number;
}

export interface SpSet {
  source: number;
  /** The set's folder in the source ("" for the source itself). */
  path: string;
  /** Its folder name in the bundle. */
  name: string;
  chassis: string | null;
}

export interface AreaTotals {
  keptFiles: number;
  keptBytes: number;
  leftFiles: number;
  leftBytes: number;
}

export interface Plan {
  sources: { label: string; kinds: string[] }[];
  spSets: SpSet[];
  copies: Copy[];
  /** Left out by the rules. */
  dropped: Left[];
  /** Left out because an identical file is copied. */
  duplicates: Left[];
  conflicts: Conflict[];
  /** Folders the bundle has even when empty. */
  directories: string[];
  totals: { inFiles: number; inBytes: number; outFiles: number; outBytes: number };
  byArea: Record<Area, AreaTotals>;
}

export interface PlanProgress {
  phase: "scan" | "compare";
  /** Files seen (scan) or compared (compare). */
  done: number;
  total?: number;
}

export interface PlanOptions {
  onProgress?: (p: PlanProgress) => void;
  /** Conflict choices by target (lower-case path) → candidate index; else the first candidate. */
  choices?: ReadonlyMap<string, number>;
}

interface Walked {
  segments: string[];
  size: number;
}

/** Every file under `dir`, with its path segments. */
async function walk(dir: CsDirectory, prefix: string[] = [], out: Walked[] = [], onFile?: () => void): Promise<Walked[]> {
  for (const e of await dir.entries()) {
    if (e.kind === "file") {
      out.push({ segments: [...prefix, e.name], size: e.size });
      onFile?.();
    } else {
      const sub = await dir.directory(e.name);
      if (sub) await walk(sub, [...prefix, e.name], out, onFile);
    }
  }
  return out;
}

async function isSpSet(dir: CsDirectory): Promise<boolean> {
  const gdaten = await resolveDirectory(dir, "data/gdaten");
  return gdaten !== null && (await gdaten.file("HWNR.DA2")) !== null;
}

/** SP-Daten sets in a source: the root itself, a top-level folder, or EC-APPS/NFS/DATA/<name>. */
async function findSets(source: number, root: CsDirectory, label: string): Promise<SpSet[]> {
  const found: { path: string; dir: CsDirectory; name: string }[] = [];
  if (await isSpSet(root)) found.push({ path: "", dir: root, name: label.replace(/\.zip$/i, "") });
  for (const e of await root.entries()) {
    if (e.kind !== "directory") continue;
    const d = await root.directory(e.name);
    if (d && (await isSpSet(d))) found.push({ path: e.name, dir: d, name: e.name });
  }
  const nfsData = await resolveDirectory(root, "EC-APPS/NFS/DATA");
  if (nfsData) {
    for (const e of await nfsData.entries()) {
      if (e.kind !== "directory") continue;
      const d = await nfsData.directory(e.name);
      if (d && (await isSpSet(d))) found.push({ path: `EC-APPS/NFS/DATA/${e.name}`, dir: d, name: e.name });
    }
  }
  return Promise.all(
    found.map(async (f) => {
      const ini = await resolveFile(f.dir, "cfgdat/coapi.ini");
      const text = ini ? new TextDecoder("windows-1252").decode(await ini.bytes()) : null;
      return { source, path: f.path, name: f.name, chassis: chassisOf(text, f.name) };
    }),
  );
}

function kindsOf(segmentsTop: Set<string>, sets: number): string[] {
  const k: string[] = [];
  if (segmentsTop.has("ediabas")) k.push("EDIABAS");
  if (segmentsTop.has("ec-apps")) k.push("INPA / WinKFP");
  if (segmentsTop.has("ncsexper")) k.push("NCS Expert");
  if (sets) k.push(`${sets} SP-Daten set${sets === 1 ? "" : "s"}`);
  if (segmentsTop.has("bmw software")) k.push("coding tools");
  return k.length ? k : ["files"];
}

async function sha256(source: CsDirectory, path: string): Promise<string> {
  const f = await resolveFile(source, path);
  if (!f) return `missing:${path}`;
  const digest = await crypto.subtle.digest("SHA-256", (await f.bytes()) as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The IPO header's major version (1: NCS Expert; 2–5: INPA's formats), or null when it isn't a compiled script. */
async function ipoVersion(root: CsDirectory, path: string, size: number): Promise<number | null> {
  if (size < 16) return null;
  const f = await resolveFile(root, path);
  if (!f) return null;
  const head = await f.slice(0, 16).bytes();
  const magic = new TextDecoder("latin1").decode(head.subarray(2, 15));
  if (magic !== "TEST-Infotext") return null;
  return head[0]! >= 1 && head[0]! <= 5 ? head[0]! : null;
}

/** LASTMODIFIED from a Translations.csv's first lines (YYYYMMDD), 0 when absent. */
async function translationsDate(root: CsDirectory, path: string): Promise<number> {
  const f = await resolveFile(root, path);
  if (!f) return 0;
  const head = new TextDecoder("latin1").decode(await f.slice(0, 400).bytes());
  const m = head.match(/LASTMODIFIED\s*,\s*(\d{8})/i);
  return m ? Number(m[1]) : 0;
}

const AREAS: Area[] = ["EDIABAS", "INPA", "NCS", "SP-Daten", "Translations", "Other"];

export async function planBundle(sources: readonly Source[], opts: PlanOptions = {}): Promise<Plan> {
  let seen = 0;
  const tick = () => {
    seen++;
    if (seen % 250 === 0) opts.onProgress?.({ phase: "scan", done: seen });
  };

  const spSets: SpSet[] = [];
  const candidates: (Copy & { order: number })[] = [];
  const dropped: Left[] = [];
  const translations: FileRef[] = [];
  const summaries: Plan["sources"] = [];
  let order = 0;
  let inFiles = 0;
  let inBytes = 0;

  for (const [si, src] of sources.entries()) {
    const sets = await findSets(si, src.root, src.label);
    spSets.push(...sets);
    const files = await walk(src.root, [], [], tick);
    const tops = new Set(files.map((f) => f.segments[0]!.toLowerCase()));
    summaries.push({ label: src.label, kinds: kindsOf(tops, sets.length) });

    for (const f of files) {
      inFiles++;
      inBytes += f.size;
      const path = f.segments.join("/");
      const ref: FileRef = { source: si, path, size: f.size };
      // The longest set prefix the file is under (sets don't nest, but EC-APPS/NFS/DATA/<x> sits under EC-APPS).
      const set = sets
        .filter((s) => s.path === "" || path.toLowerCase().startsWith(s.path.toLowerCase() + "/"))
        .sort((a, b) => b.path.length - a.path.length)[0];
      const route: Route = set
        ? routeSpDaten(set.path ? f.segments.slice(set.path.split("/").length) : f.segments, set.name, set.chassis)
        : routeInstall(f.segments);

      if (route.kind === "drop") dropped.push({ from: ref, area: route.area, reason: route.reason });
      else if (route.kind === "translations") translations.push(ref);
      else if (route.kind === "keep") candidates.push({ target: route.target, from: ref, area: route.area, order: order++ });
      else {
        const v = await ipoVersion(src.root, path, f.size);
        if (v === null) {
          dropped.push({ from: ref, area: route.area, reason: "not a compiled script (empty, or a text file named .ipo)" });
        } else {
          const toNcs = v === 1;
          const target = `${toNcs ? DIR.ncsSgdat : DIR.inpaSgdat}/${route.name}`;
          const moved = (route.area === "INPA") === toNcs;
          candidates.push({
            target,
            from: ref,
            area: toNcs ? "NCS" : "INPA",
            note: moved ? `v${v} (${toNcs ? "NCS Expert" : "INPA"}) script found under ${route.area}` : undefined,
            order: order++,
          });
        }
      }
    }
  }

  // One Translations.csv: the newest by its LASTMODIFIED, then the biggest.
  if (translations.length) {
    const dated = await Promise.all(translations.map(async (t) => ({ t, date: await translationsDate(sources[t.source]!.root, t.path) })));
    dated.sort((a, b) => b.date - a.date || b.t.size - a.t.size);
    candidates.push({ target: "Translations.csv", from: dated[0]!.t, area: "Translations", order: order++ });
    for (const d of dated.slice(1)) dropped.push({ from: d.t, area: "Translations", reason: "an older or smaller Translations.csv" });
  }

  // Fold candidates per target.
  const groups = new Map<string, (Copy & { order: number })[]>();
  for (const c of candidates) {
    const k = c.target.toLowerCase();
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(c);
  }
  const copies: Copy[] = [];
  const duplicates: Left[] = [];
  const conflicts: Conflict[] = [];
  const multi = [...groups.values()].filter((g) => g.length > 1);
  let compared = 0;
  // In each group, a file already at its target comes first (so in place it stays and its twins go), then source order.
  const atTarget = (c: Copy) => (c.from.path.toLowerCase() === c.target.toLowerCase() ? 0 : 1);
  for (const g of groups.values()) {
    g.sort((a, b) => atTarget(a) - atTarget(b) || a.order - b.order);
    if (g.length === 1) {
      copies.push(strip(g[0]!));
      continue;
    }
    // Distinct contents, in source order: size first, then a hash when sizes match.
    const distinct: { rep: Copy & { order: number }; hash?: string }[] = [];
    for (const c of g) {
      let same: (typeof distinct)[number] | undefined;
      let h: string | undefined;
      for (const d of distinct) {
        if (d.rep.from.size !== c.from.size) continue;
        d.hash ??= await sha256(sources[d.rep.from.source]!.root, d.rep.from.path);
        h ??= await sha256(sources[c.from.source]!.root, c.from.path);
        if (h === d.hash) {
          same = d;
          break;
        }
      }
      if (same) {
        duplicates.push({
          from: c.from,
          area: c.area,
          reason: `same as ${sources[same.rep.from.source]!.label}/${same.rep.from.path}`,
        });
      } else distinct.push({ rep: c, hash: h });
    }
    compared++;
    if (compared % 100 === 0) opts.onProgress?.({ phase: "compare", done: compared, total: multi.length });
    // The tool's own file at its own path against copies relocated from the other tool's folder (an NCS script
    // that also sat under INPA, in another version): the tool reads its own, so that's no decision to ask about.
    const own = distinct.filter((d) => atTarget(d.rep) === 0);
    if (distinct.length > 1 && own.length === 1 && distinct.every((d) => d === own[0] || d.rep.note)) {
      copies.push(strip(own[0]!.rep));
      for (const d of distinct) {
        if (d === own[0]) continue;
        duplicates.push({
          from: d.rep.from,
          area: d.rep.area,
          reason: `another version of ${own[0]!.rep.target}; the tool's own copy is kept`,
        });
      }
    } else if (distinct.length === 1) copies.push(strip(distinct[0]!.rep));
    else {
      const key = g[0]!.target.toLowerCase();
      const chosen = Math.min(opts.choices?.get(key) ?? 0, distinct.length - 1);
      conflicts.push({ target: g[0]!.target, area: g[0]!.area, candidates: distinct.map((d) => d.rep.from), chosen });
      copies.push(strip(distinct[chosen]!.rep));
    }
  }
  copies.sort((a, b) => a.target.localeCompare(b.target));

  const byArea = Object.fromEntries(AREAS.map((a) => [a, { keptFiles: 0, keptBytes: 0, leftFiles: 0, leftBytes: 0 }])) as Record<
    Area,
    AreaTotals
  >;
  for (const c of copies) {
    byArea[c.area].keptFiles++;
    byArea[c.area].keptBytes += c.from.size;
  }
  const losing = conflicts.flatMap((c) => c.candidates.filter((_, i) => i !== c.chosen).map((from) => ({ from, area: c.area })));
  for (const l of [...dropped, ...duplicates, ...losing]) {
    byArea[l.area].leftFiles++;
    byArea[l.area].leftBytes += l.from.size;
  }

  return {
    sources: summaries,
    spSets,
    copies,
    dropped,
    duplicates,
    conflicts,
    directories: [DIR.ncsWork],
    totals: { inFiles, inBytes, outFiles: copies.length, outBytes: copies.reduce((n, c) => n + c.from.size, 0) },
    byArea,
  };
}

function strip(c: Copy & { order: number }): Copy {
  const { order: _order, ...rest } = c;
  return rest;
}
