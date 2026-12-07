/**
 * The one data source of the whole app: a local folder, a remote HTTP folder, an imported bundle (OPFS), or the
 * dongle's `/data` in the embedded build. Only the shell header changes it; every module derives its own view
 * (INPA scripts, NCS DATEN, NFS SP-Daten) from `dataSource.root` through `followDataSource`.
 */
import { NotDataError, type CsDirectory } from "@emdzej/csfs-core";
import { fsaFileSystem } from "@emdzej/csfs-fsa";
import { httpFileSystem } from "@emdzej/csfs-http";
import { isDataPreset, isEmbedded, presetDataUrl } from "./embedded";
import {
  clearInstallHandle,
  clearRemoteInstallUrl,
  isFileSystemAccessSupported,
  loadInstallHandle,
  loadRemoteInstallUrl,
  pickInstallFolder,
  queryHandlePermission,
  requestHandlePermission,
  saveInstallHandle,
  saveRemoteInstallUrl,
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
export type DataKind = "folder" | "remote" | "bundled" | "preset";

interface DataSourceState {
  root: CsDirectory | null;
  kind: DataKind | null;
  /** Folder name or URL, for the header. */
  label: string;
  /** A saved folder whose read permission must be re-granted (needs a click). */
  pending: FileSystemDirectoryHandle | null;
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
      set(await openRemote(preset), "preset", isEmbedded ? "dongle" : preset);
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
        const root = await openRemote(linked);
        saveRemoteInstallUrl(linked);
        await clearInstallHandle();
        setInstallSource({ source: "remote" });
        set(root, "remote", linked);
        return;
      }
    }
    const url = loadRemoteInstallUrl();
    if (url && marker?.source !== "bundled" && marker?.source !== "fs-access") {
      set(await openRemote(url), "remote", url);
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

/** Re-grant the saved folder (user gesture). */
export function grantSavedFolder(): Promise<void> {
  const h = dataSource.pending;
  if (!h) return Promise.resolve();
  return run("Opening folder…", async () => {
    if ((await requestHandlePermission(h)) !== "granted") throw new Error(`Access to “${h.name}” was not granted`);
    setInstallSource({ source: "fs-access" });
    set(await openLocal(h), "folder", h.name);
  });
}

/** Pick a local folder (user gesture). */
export function chooseDataFolder(): Promise<void> {
  return run("Opening folder…", async () => {
    const handle = await pickInstallFolder();
    clearRemoteInstallUrl();
    setInstallSource({ source: "fs-access" });
    set(await openLocal(handle), "folder", handle.name);
  });
}

/** Use a folder the app already has a handle to (a bundle just written): saved like one picked in the menu. */
export function useDataFolder(handle: FileSystemDirectoryHandle): Promise<void> {
  return run("Opening folder…", async () => {
    await saveInstallHandle(handle);
    clearRemoteInstallUrl();
    setInstallSource({ source: "fs-access" });
    set(await openLocal(handle), "folder", handle.name);
  });
}

/** Use a folder served over HTTP (described by a `csfs-manifest.json`). */
export function mountRemoteData(raw: string): Promise<void> {
  const url = raw.trim();
  return run("Connecting to remote folder…", async () => {
    if (!/^https?:\/\//i.test(url)) throw new Error("Remote folder URL must start with http:// or https://");
    const root = await openRemote(url);
    saveRemoteInstallUrl(url);
    await clearInstallHandle();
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
    await clearInstallHandle();
    clearRemoteInstallUrl();
    set(await openLocal(h), "bundled", file.name);
  });
  return failures;
}

/** Forget the current source (and wipe an imported bundle). */
export async function forgetDataSource(): Promise<void> {
  if (isDataPreset) return;
  if (dataSource.kind === "bundled") await evictBundledInstall();
  await clearInstallHandle();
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
