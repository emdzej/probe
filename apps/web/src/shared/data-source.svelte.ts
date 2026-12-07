/**
 * The one data source of the whole app: a local folder, a zip read in place (local or remote), a remote HTTP folder,
 * an imported bundle (OPFS), or the dongle's `/data` in the embedded build. Only the shell header changes it; every module derives its own view
 * (INPA scripts, NCS DATEN, NFS SP-Daten) from `dataSource.root` through `followDataSource`.
 */
import { NotDataError, type CsDirectory } from "@emdzej/csfs-core";
import { fsaFileSystem } from "@emdzej/csfs-fsa";
import { httpFileSystem } from "@emdzej/csfs-http";
import { MANIFEST_VERSION } from "@emdzej/csfs-manifest";
import { zipFileSystem, zipFromBlob } from "@emdzej/csfs-zip";
import { isDataPreset, isEmbedded, presetDataUrl } from "./embedded";
import {
  clearInstallHandle,
  clearRemoteInstallUrl,
  isFileSystemAccessSupported,
  loadInstallHandle,
  loadRemoteInstallUrl,
  loadZipHandle,
  pickDataZip,
  pickInstallFolder,
  queryHandlePermission,
  requestHandlePermission,
  saveInstallHandle,
  saveRemoteInstallUrl,
  saveZipHandle,
} from "./install-registry";
import {
  clearInstallSource,
  evictBundledInstall,
  getInstallSource,
  importZipToOpfs,
  loadBundledInstall,
  setInstallSource,
  type ImportFailure,
  type ImportProgressEvent,
} from "./bundled-install";

/** `preset`: fixed at build time (`PROBE_DATA_URL`, or the dongle in the embedded build). */
export type DataKind = "folder" | "zip" | "remote" | "bundled" | "preset";

interface DataSourceState {
  root: CsDirectory | null;
  kind: DataKind | null;
  /** Folder name or URL, for the header. */
  label: string;
  /** A saved folder or zip whose read permission must be re-granted (needs a click). */
  pending: FileSystemDirectoryHandle | FileSystemFileHandle | null;
  busy: string | null;
  error: string | null;
}

export const dataSource = $state<DataSourceState>({
  root: null,
  kind: null,
  label: "",
  pending: null,
  busy: null,
  error: null,
});

function set(root: CsDirectory, kind: DataKind, label: string): void {
  dataSource.root = root;
  dataSource.kind = kind;
  dataSource.label = label;
  dataSource.pending = null;
  dataSource.error = null;
}

function fail(err: unknown): void {
  if (err instanceof DOMException && err.name === "AbortError") return;
  dataSource.error = err instanceof Error ? err.message : String(err);
}

async function run(what: string, fn: () => Promise<void>): Promise<void> {
  dataSource.busy = what;
  dataSource.error = null;
  try {
    await fn();
  } catch (err) {
    fail(err);
  } finally {
    dataSource.busy = null;
  }
}

/** The manifest an HTTP data tree describes itself with; written by `probe data manifest <folder>`. */
const MANIFEST = "csfs-manifest.json";

/*
 * The manifest is served without cache headers, so a browser would reuse it on heuristic freshness and a
 * regenerated tree would keep showing its old contents. Revalidate it every time; data files cache normally.
 */
const revalidatingFetch: typeof fetch = (input, init) =>
  fetch(input, String(input instanceof Request ? input.url : input).includes(MANIFEST) ? { ...init, cache: "no-cache" } : init);

/**
 * A local folder or OPFS bundle. Case-insensitive like every BMW install expects (`EC-APPS`/`ec-apps`), and the
 * files it hands back carry the name as stored, which SGBD loading pins variants by.
 */
async function openLocal(handle: FileSystemDirectoryHandle): Promise<CsDirectory> {
  const root = await fsaFileSystem(handle, { caseInsensitive: true }).directory("/");
  if (!root) throw new Error(`Can't open the folder “${handle.name}”`);
  return root;
}

/** An HTTP data tree; fetches its manifest now, so a wrong URL fails here rather than on first use. */
async function openRemote(url: string): Promise<CsDirectory> {
  const base = url.replace(/\/+$/, "");
  try {
    const root = await httpFileSystem(base, { caseInsensitive: true, fetch: revalidatingFetch }).directory("/");
    if (!root) throw new Error("empty manifest");
    return root;
  } catch (err) {
    const why =
      err instanceof NotDataError
        ? `no ${MANIFEST} there; run \`probe data manifest <folder>\` on the server`
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`Can't read the data folder at ${url} (${why})`);
  }
}

/** Top-level names a data tree has; a zip without any of them but with one folder is a wrapped tree. */
const TREE_NAMES = new Set(["ediabas", "ec-apps", "ncsexper", "csfs-manifest.json"]);

/**
 * A zip made with "compress folder" holds the tree inside one folder (`probe/EDIABAS/…`). Step into it, so either
 * shape works. Only one level, and only when the top has nothing of a tree's own.
 */
async function unwrap(root: CsDirectory): Promise<CsDirectory> {
  const entries = await root.entries();
  if (entries.some((e) => TREE_NAMES.has(e.name.toLowerCase()))) return root;
  const dirs = entries.filter((e) => e.kind === "directory" && !e.name.startsWith("__MACOSX"));
  const files = entries.filter((e) => e.kind === "file");
  if (dirs.length !== 1 || files.length > 0) return root;
  return (await root.directory(dirs[0]!.name)) ?? root;
}

/**
 * A zip read in place: only its central directory is read up front, then each file as something asks for it. No
 * copy, so a 2 GB bundle opens in a second. Case-insensitive like a folder.
 */
async function openZip(file: Blob & { name?: string }): Promise<CsDirectory> {
  try {
    const root = await zipFromBlob(file, { caseInsensitive: true }).directory("/");
    if (!root) throw new Error("empty archive");
    return await unwrap(root);
  } catch (err) {
    throw new Error(`Can't read ${file.name ?? "the zip"} as a zip (${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Whether a data URL points at a zip rather than a folder with a manifest. */
const isZipUrl = (url: string): boolean => /\.zip$/i.test(new URL(url, window.location.href).pathname);

/**
 * A zip on a web server, read by HTTP range requests: the central directory, then each file as it's used, never the
 * whole archive. Needs a host that honours `Range` (most static hosts do) and, cross-origin, CORS that exposes
 * `Content-Length` and `Content-Range`. No manifest: the archive is its own index.
 */
async function openRemoteZip(url: string): Promise<CsDirectory> {
  const abs = new URL(url, window.location.href);
  const name = decodeURIComponent(abs.pathname.slice(abs.pathname.lastIndexOf("/") + 1));
  const base = abs.href.slice(0, abs.href.lastIndexOf("/"));
  try {
    const head = await fetch(abs.href, { method: "HEAD", cache: "no-cache" });
    if (!head.ok) throw new Error(`HTTP ${head.status}`);
    const size = Number(head.headers.get("content-length"));
    if (!Number.isFinite(size) || size <= 0) throw new Error("the server doesn't say how big it is (no Content-Length)");
    const http = httpFileSystem(base, { manifest: { csfs: MANIFEST_VERSION, files: { [`/${name}`]: size } }, ranges: "require" });
    const file = await http.file(`/${name}`);
    if (!file) throw new Error("not found");
    const root = await zipFileSystem(file, { caseInsensitive: true }).directory("/");
    if (!root) throw new Error("empty archive");
    return await unwrap(root);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(`Can't read the zip at ${url} (${why}). The server must allow range requests.`);
  }
}

/** A remote data source: a zip, or a folder described by its manifest. */
const openRemoteData = (url: string): Promise<CsDirectory> => (isZipUrl(url) ? openRemoteZip(url) : openRemote(url));

/** Forget every saved local source (folder handle, zip handle); the caller sets the new one. */
async function clearLocalHandles(): Promise<void> {
  await clearInstallHandle();
  await saveZipHandle(null);
}

let restored: Promise<void> | null = null;

/**
 * A data folder handed over in the page URL: `?data=<url>` (absolute, or relative to the page), so whoever hosts
 * their own tree can link straight to PROBE with it. The parameter is taken off the address bar right away (the
 * choice is saved like picking it in the menu, so a reload doesn't need it). Only http(s).
 */
function takeDataParam(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("data");
  if (raw === null) return null;
  params.delete("data");
  const query = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  try {
    const url = new URL(raw, window.location.href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Restore the last source on startup. Idempotent. The one prompt: a `?data=` link that would replace a source. */
export function restoreDataSource(): Promise<void> {
  restored ??= run("Loading data…", async () => {
    const preset = presetDataUrl();
    if (preset) {
      set(await openRemoteData(preset), "preset", isEmbedded ? "dongle" : preset);
      return;
    }
    const marker = getInstallSource();
    const linked = takeDataParam();
    if (linked) {
      const saved = loadRemoteInstallUrl();
      const hasOther = (marker !== null && !(marker.source === "remote" && saved === linked)) || (saved !== null && saved !== linked);
      // A link must not silently swap out the data someone already uses: its scripts would run against their car.
      const ok =
        !hasOther ||
        window.confirm(`This link opens PROBE with the data folder at\n${linked}\n\nUse it instead of your current data?`);
      if (ok) {
        const root = await openRemoteData(linked);
        saveRemoteInstallUrl(linked);
        await clearLocalHandles();
        setInstallSource({ source: "remote" });
        set(root, "remote", linked);
        return;
      }
    }
    const url = loadRemoteInstallUrl();
    if (url && marker?.source !== "bundled" && marker?.source !== "fs-access" && marker?.source !== "zip") {
      set(await openRemoteData(url), "remote", url);
      return;
    }
    if (marker?.source === "zip") {
      const zh = await loadZipHandle();
      if (!zh) return; // picked without the file picker: that zip was for one session
      const perm = await queryHandlePermission(zh);
      if (perm === "granted") set(await openZip(await zh.getFile()), "zip", zh.name);
      else if (perm === "denied") await saveZipHandle(null);
      else dataSource.pending = zh;
      return;
    }
    if (marker?.source === "bundled") {
      const h = await loadBundledInstall();
      if (h) {
        set(await openLocal(h), "bundled", "bundle");
        return;
      }
    }
    if (!isFileSystemAccessSupported()) return;
    const handle = await loadInstallHandle();
    if (!handle) return;
    const perm = await queryHandlePermission(handle);
    if (perm === "granted") set(await openLocal(handle), "folder", handle.name);
    else if (perm === "denied") await clearInstallHandle();
    else dataSource.pending = handle;
  });
  return restored;
}

/** Re-grant the saved folder or zip (user gesture). */
export function grantSavedFolder(): Promise<void> {
  const h = dataSource.pending;
  if (!h) return Promise.resolve();
  return run(h.kind === "file" ? "Opening zip…" : "Opening folder…", async () => {
    if ((await requestHandlePermission(h)) !== "granted") throw new Error(`Access to “${h.name}” was not granted`);
    if (h.kind === "file") {
      setInstallSource({ source: "zip" });
      set(await openZip(await h.getFile()), "zip", h.name);
    } else {
      setInstallSource({ source: "fs-access" });
      set(await openLocal(h), "folder", h.name);
    }
  });
}

/**
 * Pick a zip and read it in place (user gesture). With the file picker its handle is saved, so a reload only asks
 * for permission again; without it (Firefox, Safari) pass the file from an `<input type="file">`: it lasts until
 * the page is closed.
 */
export function chooseDataZip(file?: File): Promise<void> {
  return run("Opening zip…", async () => {
    let zip: File;
    let saved = false;
    if (file) zip = file;
    else {
      const handle = await pickDataZip();
      zip = await handle.getFile();
      saved = true;
    }
    const root = await openZip(zip);
    clearRemoteInstallUrl();
    await clearInstallHandle();
    if (!saved) await saveZipHandle(null);
    setInstallSource({ source: "zip" });
    set(root, "zip", zip.name);
  });
}

/** Pick a local folder (user gesture). */
export function chooseDataFolder(): Promise<void> {
  return run("Opening folder…", async () => {
    const handle = await pickInstallFolder();
    clearRemoteInstallUrl();
    await saveZipHandle(null);
    setInstallSource({ source: "fs-access" });
    set(await openLocal(handle), "folder", handle.name);
  });
}

/** Use a folder the app already has a handle to (a bundle just written): saved like one picked in the menu. */
export function useDataFolder(handle: FileSystemDirectoryHandle): Promise<void> {
  return run("Opening folder…", async () => {
    await saveInstallHandle(handle);
    await saveZipHandle(null);
    clearRemoteInstallUrl();
    setInstallSource({ source: "fs-access" });
    set(await openLocal(handle), "folder", handle.name);
  });
}

/** Use a folder served over HTTP (described by a `csfs-manifest.json`), or a zip on a web server. */
export function mountRemoteData(raw: string): Promise<void> {
  const url = raw.trim();
  return run("Connecting to remote data…", async () => {
    if (!/^https?:\/\//i.test(url)) throw new Error("A remote data URL must start with http:// or https://");
    const root = await openRemoteData(url);
    saveRemoteInstallUrl(url);
    await clearLocalHandles();
    setInstallSource({ source: "remote" });
    set(root, "remote", url);
  });
}

/** Import a bundle zip into OPFS and use it. Returns the files that could not be written. */
export async function importDataBundle(
  file: File,
  progress?: (ev: ImportProgressEvent) => void,
): Promise<ImportFailure[]> {
  let failures: ImportFailure[] = [];
  await run(`Importing ${file.name}…`, async () => {
    const result = await importZipToOpfs(file, progress ?? (() => {}));
    failures = [...result.failures];
    const h = await loadBundledInstall();
    if (!h) throw new Error("Bundle import finished but the OPFS root is unavailable");
    await clearLocalHandles();
    clearRemoteInstallUrl();
    set(await openLocal(h), "bundled", file.name);
  });
  return failures;
}

/** Forget the current source (and wipe an imported bundle). */
export async function forgetDataSource(): Promise<void> {
  if (isDataPreset) return;
  if (dataSource.kind === "bundled") await evictBundledInstall();
  await clearLocalHandles();
  clearRemoteInstallUrl();
  clearInstallSource();
  dataSource.root = null;
  dataSource.kind = null;
  dataSource.label = "";
  dataSource.pending = null;
  dataSource.error = null;
}

/**
 * Keep a module's install in step with the shared root. Call from inside a component `$effect` (the module's
 * App): it reads `dataSource.root`, so the effect re-runs on every change. `mount` runs once per root per owner
 * (module state outlives remounts), `clear` when the root goes away.
 */
const mountedRoots = new Map<string, CsDirectory | null>();
export function followDataSource(
  owner: string,
  mount: (root: CsDirectory) => Promise<void>,
  clear: () => void,
  onError: (message: string) => void,
): void {
  const root = dataSource.root;
  if (mountedRoots.get(owner) === root) return;
  mountedRoots.set(owner, root);
  if (!root) {
    clear();
    return;
  }
  mount(root).catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)));
}

export { isFileSystemAccessSupported };
export { isOpfsSupported } from "./bundled-install";
