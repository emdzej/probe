/**
 * Carry out a plan: into a new (empty) filesystem, or in place on the base source.
 */
import { resolveFile, type WritableFileSystem } from "@emdzej/csfs-core";
import { formatManifest, MANIFEST_FILE, MANIFEST_VERSION, type Manifest } from "@emdzej/csfs-manifest";
import type { Plan, Source } from "./plan.js";

export interface WriteProgress {
  phase: "write" | "delete" | "tidy";
  done: number;
  total: number;
  /** The file being worked on. */
  path?: string;
}

export interface WriteOptions {
  onProgress?: (p: WriteProgress) => void;
  signal?: AbortSignal;
  /**
   * Also write `csfs-manifest.json`, so the bundle can be served over plain HTTP as it is (PROBE's remote data
   * folders, `?data=` links). Default on; `false` skips it.
   */
  manifest?: false | { label?: string; builtAt?: string };
}

/** The bundle's csfs manifest, straight from the plan: every file it holds, with its size. */
export function bundleManifest(plan: Plan, opts: { label?: string; builtAt?: string } = {}): Manifest {
  const files: Record<string, number> = {};
  for (const c of plan.copies) files[`/${c.target}`] = c.from.size;
  return { csfs: MANIFEST_VERSION, ...(opts.builtAt ? { builtAt: opts.builtAt } : {}), ...(opts.label ? { label: opts.label } : {}), files };
}

/** The manifest as the text of `csfs-manifest.json` (for writers that aren't a filesystem, such as a zip stream). */
export function bundleManifestJson(plan: Plan, opts: { label?: string; builtAt?: string } = {}): { name: string; text: string } {
  return { name: MANIFEST_FILE, text: formatManifest(bundleManifest(plan, { builtAt: new Date().toISOString(), ...opts })) };
}

async function writeManifest(plan: Plan, out: WritableFileSystem, opts: WriteOptions): Promise<void> {
  if (opts.manifest === false) return;
  const m = bundleManifest(plan, { builtAt: new Date().toISOString(), ...(opts.manifest ?? {}) });
  await out.write(MANIFEST_FILE, new TextEncoder().encode(formatManifest(m)));
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
}

/** Copy every file of the plan into `out` (expected empty), and make its standing folders. */
export async function writeBundle(plan: Plan, sources: readonly Source[], out: WritableFileSystem, opts: WriteOptions = {}): Promise<void> {
  const total = plan.copies.length;
  for (const d of plan.directories) await out.makeDirectory(d);
  for (const [i, c] of plan.copies.entries()) {
    check(opts.signal);
    const f = await resolveFile(sources[c.from.source]!.root, c.from.path);
    if (!f) throw new Error(`${sources[c.from.source]!.label}/${c.from.path} disappeared`);
    await out.write(c.target, f.stream());
    opts.onProgress?.({ phase: "write", done: i + 1, total, path: c.target });
  }
  await writeManifest(plan, out, opts);
}

/** What an in-place run will change in the base (source 0): for the overview before confirming. */
export interface InPlaceChanges {
  /** Files written into the base: from other sources, or moved within it. */
  writes: { target: string; from: string }[];
  /** Base files removed: left out, duplicates, or moved away. */
  deletes: string[];
}

export function inPlaceChanges(plan: Plan, sources: readonly Source[]): InPlaceChanges {
  const targets = new Set(plan.copies.map((c) => c.target.toLowerCase()));
  const writes: InPlaceChanges["writes"] = [];
  const deletes = new Set<string>();
  for (const c of plan.copies) {
    const inPlace = c.from.source === 0 && c.from.path.toLowerCase() === c.target.toLowerCase();
    if (inPlace) continue;
    writes.push({ target: c.target, from: `${sources[c.from.source]!.label}/${c.from.path}` });
    if (c.from.source === 0) deletes.add(c.from.path);
  }
  const losing = plan.conflicts.flatMap((c) => c.candidates.filter((_, i) => i !== c.chosen));
  for (const l of [...plan.dropped.map((d) => d.from), ...plan.duplicates.map((d) => d.from), ...losing]) {
    if (l.source === 0) deletes.add(l.path);
  }
  // Never delete a path the bundle keeps at that same place (a duplicate elsewhere may share its name).
  return { writes, deletes: [...deletes].filter((p) => !targets.has(p.toLowerCase())).sort() };
}

/**
 * Clean the base up in place: bring in what other sources add, move misplaced files, then delete what the plan
 * leaves out, and prune folders left empty. Writes go first, so an interruption never loses a kept file.
 */
export async function cleanupInPlace(
  plan: Plan,
  sources: readonly Source[],
  base: WritableFileSystem,
  opts: WriteOptions = {},
): Promise<InPlaceChanges> {
  const changes = inPlaceChanges(plan, sources);
  const byTarget = new Map(plan.copies.map((c) => [c.target.toLowerCase(), c]));
  for (const d of plan.directories) await base.makeDirectory(d);
  for (const [i, w] of changes.writes.entries()) {
    check(opts.signal);
    const c = byTarget.get(w.target.toLowerCase())!;
    const f = await resolveFile(sources[c.from.source]!.root, c.from.path);
    if (!f) throw new Error(`${w.from} disappeared`);
    // Read it whole: a move within the base would otherwise stream from a file the same run deletes.
    await base.write(c.target, await f.bytes());
    opts.onProgress?.({ phase: "write", done: i + 1, total: changes.writes.length, path: c.target });
  }
  for (const [i, p] of changes.deletes.entries()) {
    check(opts.signal);
    await base.remove(p);
    opts.onProgress?.({ phase: "delete", done: i + 1, total: changes.deletes.length, path: p });
  }
  await pruneEmpty(base, "", opts);
  for (const d of plan.directories) await base.makeDirectory(d);
  await writeManifest(plan, base, opts);
  return changes;
}

/** Remove empty folders under `path`, bottom-up. Returns whether `path` ended up empty. */
async function pruneEmpty(fs: WritableFileSystem, path: string, opts: WriteOptions): Promise<boolean> {
  const dir = await fs.directory(path || "/");
  if (!dir) return true;
  let empty = true;
  for (const e of await dir.entries()) {
    const child = path ? `${path}/${e.name}` : e.name;
    if (e.kind === "file") empty = false;
    else if (await pruneEmpty(fs, child, opts)) {
      await fs.remove(child);
      opts.onProgress?.({ phase: "tidy", done: 0, total: 0, path: child });
    } else empty = false;
  }
  return empty;
}
