import { type CsDirectory, type CsEntry } from "@emdzej/csfs-core";
import type { ChassisSource } from "@emdzej/probe-ncs-chassis";

/** Files directly in `dir`, optionally only those ending in `ext` (any case). */
async function listFiles(dir: CsDirectory, ext?: string): Promise<Array<Extract<CsEntry, { kind: "file" }>>> {
  const want = ext?.toLowerCase();
  return (await dir.entries()).filter(
    (e): e is Extract<CsEntry, { kind: "file" }> => e.kind === "file" && (!want || e.name.toLowerCase().endsWith(want)),
  );
}

/**
 * `ChassisSource` backed by a `@emdzej/csfs-core` `CsDirectory`.
 * One adapter handles every install backing:
 *
 *   • `@emdzej/csfs-fsa` — a user-picked `FileSystemDirectoryHandle`
 *     (local install on disk, or an OPFS-stored bundle import).
 *   • `@emdzej/csfs-http` — a remote install described by one
 *     `csfs-manifest.json` (`probe data manifest`).
 *
 * Path lookups stay case-insensitive at every segment (real NCSEXPER
 * installs mix `E46`/`e46` casings rsync'd between Windows / macOS /
 * Linux); the data source opens every tree with `caseInsensitive`, so
 * that lives in csfs rather than here. This file is glue.
 */
export function virtualDirectoryChassisSource(
  root: CsDirectory,
): ChassisSource {
  return {
    async read(path) {
      const file = await resolveFile(root, path);
      return file.arrayBuffer().then((b) => new Uint8Array(b));
    },
    async exists(path) {
      try {
        await resolveFile(root, path);
        return true;
      } catch {
        return false;
      }
    },
    async list(dir) {
      const handle = dir === "" ? root : await resolveDir(root, dir);
      const entries = await listFiles(handle);
      return entries.map((e) => e.name);
    },
  };
}

/* ── path resolution ─────────────────────────────────────────────── */

async function resolveDir(
  root: CsDirectory,
  path: string,
): Promise<CsDirectory> {
  const segments = path.split(/[\\/]/).filter((s) => s.length > 0);
  let current = root;
  for (const segment of segments) {
    const next = await current.directory(segment);
    if (!next) throw new Error(`directory not found: ${segment}`);
    current = next;
  }
  return current;
}

async function resolveFile(
  root: CsDirectory,
  path: string,
) {
  const segments = path.split(/[\\/]/).filter((s) => s.length > 0);
  if (segments.length === 0) throw new Error("empty path");
  const fileName = segments[segments.length - 1]!;
  const dirPath = segments.slice(0, -1).join("/");
  const dir = dirPath === "" ? root : await resolveDir(root, dirPath);
  const file = await dir.file(fileName);
  if (!file) throw new Error(`file not found: ${fileName}`);
  return file;
}
