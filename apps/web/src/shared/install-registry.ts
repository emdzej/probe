/**
 * InstallRegistry: the one place that remembers where the user's BMW install lives.
 *
 * Before PROBE each web app kept its own IndexedDB (`inpax-web`, `ncsx-web`, `nfsx-web`) and its own remote URL,
 * so the folder had to be picked three times. Now every module reads and writes the same record
 * (`probe-web` / `install` / `root`); the first read migrates a handle from a legacy database if the new one is empty.
 * `FileSystemDirectoryHandle` is structured-cloneable but not JSON, hence IndexedDB. Permissions are not persisted by
 * browsers: callers `queryHandlePermission` on start and `requestHandlePermission` inside a user gesture.
 */

const DB_NAME = "probe-web";
const STORE = "install";
const ROOT = "root";
const EDITOR = "ips-editor-folder";
/** A zip used as the data source in place (`FileSystemFileHandle`). */
const ZIP = "zip";
const LEGACY_DBS = ["inpax-web", "ncsx-web", "nfsx-web"];
const REMOTE_KEY = "probe.web.install.remoteUrl";
const LEGACY_REMOTE_KEYS = ["inpax.web.install.remoteUrl", "ncsx.web.install.remoteUrl", "nfsx.web.install.remoteUrl"];

export type PermissionState = "granted" | "denied" | "prompt";
type WithPerm = {
  queryPermission?: (d?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (d?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
};

function open(name: string, create: boolean): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    // Some browsers (headless Chrome, locked-down profiles) never answer an open; don't hang the app on it.
    setTimeout(() => resolve(null), 3000);
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!create) {
        // Legacy db that does not exist: abort the implicit creation.
        req.transaction?.abort();
        return;
      }
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => (create ? reject(req.error) : resolve(null));
    req.onblocked = () => resolve(null);
  });
}

async function get<H extends FileSystemHandle = FileSystemDirectoryHandle>(db: IDBDatabase, key: string): Promise<H | null> {
  if (!db.objectStoreNames.contains(STORE)) return null;
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    r.onsuccess = () => resolve((r.result as H) ?? null);
    r.onerror = () => reject(r.error);
  });
}

async function put(key: string, handle: FileSystemHandle | null): Promise<void> {
  const db = await open(DB_NAME, true);
  if (!db) return;
  await new Promise<void>((resolve, reject) => {
    const s = db.transaction(STORE, "readwrite").objectStore(STORE);
    const r = handle ? s.put(handle, key) : s.delete(key);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
  db.close();
}

export async function saveInstallHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  try {
    await put(ROOT, handle);
  } catch (err) {
    console.warn("[probe/install-registry] save failed:", err);
  }
}

export async function loadInstallHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await open(DB_NAME, true);
    if (db) {
      const h = await get(db, ROOT);
      db.close();
      if (h) return h;
    }
    for (const name of LEGACY_DBS) {
      const old = await open(name, false);
      if (!old) continue;
      const h = await get(old, ROOT).catch(() => null);
      old.close();
      if (h) {
        await saveInstallHandle(h); // migrate once
        return h;
      }
    }
    return null;
  } catch (err) {
    console.warn("[probe/install-registry] load failed:", err);
    return null;
  }
}

export async function clearInstallHandle(): Promise<void> {
  try {
    await put(ROOT, null);
  } catch (err) {
    console.warn("[probe/install-registry] clear failed:", err);
  }
}

export async function queryHandlePermission(handle: FileSystemHandle): Promise<PermissionState> {
  const h = handle as unknown as WithPerm;
  if (!h.queryPermission) return "prompt";
  try {
    return await h.queryPermission({ mode: "read" });
  } catch {
    return "prompt";
  }
}

export async function requestHandlePermission(handle: FileSystemHandle): Promise<PermissionState> {
  const h = handle as unknown as WithPerm;
  if (!h.requestPermission) return "prompt";
  try {
    return await h.requestPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

/** INPA's IPS editor project folder (read/write), kept beside the install handle. */
export async function saveEditorFolderHandle(handle: FileSystemDirectoryHandle | null): Promise<void> {
  try {
    await put(EDITOR, handle);
  } catch (err) {
    console.warn("[probe/install-registry] save editor folder failed:", err);
  }
}

export async function loadEditorFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await open(DB_NAME, true);
    if (!db) return null;
    const h = await get(db, EDITOR);
    db.close();
    if (h) return h;
    const old = await open("inpax-web", false);
    if (!old) return null;
    const legacy = await get(old, EDITOR).catch(() => null);
    old.close();
    return legacy;
  } catch {
    return null;
  }
}

export async function editorFolderPermission(handle: FileSystemDirectoryHandle, request: boolean): Promise<PermissionState> {
  const h = handle as unknown as WithPerm;
  const fn = request ? h.requestPermission : h.queryPermission;
  if (!fn) return "prompt";
  try {
    return await fn.call(handle, { mode: "readwrite" });
  } catch {
    return request ? "denied" : "prompt";
  }
}

export function isFileSystemAccessSupported(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
}

export function saveRemoteInstallUrl(url: string): void {
  try {
    localStorage.setItem(REMOTE_KEY, url);
  } catch (err) {
    console.warn("[probe/install-registry] save remote URL failed:", err);
  }
}

export function loadRemoteInstallUrl(): string | null {
  try {
    const v = localStorage.getItem(REMOTE_KEY);
    if (v) return v;
    for (const k of LEGACY_REMOTE_KEYS) {
      const o = localStorage.getItem(k);
      if (o) return o;
    }
  } catch {
    /* no storage */
  }
  return null;
}

export function clearRemoteInstallUrl(): void {
  try {
    localStorage.removeItem(REMOTE_KEY);
    for (const k of LEGACY_REMOTE_KEYS) localStorage.removeItem(k);
  } catch {
    /* no storage */
  }
}

/**
 * The one data-folder picker of the whole app. Every module (and the shell header) calls this; the chosen handle is
 * stored in the registry so a different module finds it on its next start without asking again.
 */
export async function pickInstallFolder(): Promise<FileSystemDirectoryHandle> {
  const handle = await (
    window as unknown as { showDirectoryPicker(o: { mode: string }): Promise<FileSystemDirectoryHandle> }
  ).showDirectoryPicker({ mode: "read" });
  await saveInstallHandle(handle);
  return handle;
}

/** Whether this browser can pick a file and keep its handle (Chrome, Edge, Opera); elsewhere a zip is per session. */
export function isFilePickerSupported(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker === "function";
}

/** Pick a zip to read in place; its handle is saved so a reload only asks for permission again. */
export async function pickDataZip(): Promise<FileSystemFileHandle> {
  const [handle] = await (
    window as unknown as {
      showOpenFilePicker(o: unknown): Promise<FileSystemFileHandle[]>;
    }
  ).showOpenFilePicker({
    id: "probe-data-zip",
    types: [{ description: "Zip archive", accept: { "application/zip": [".zip"] } }],
    excludeAcceptAllOption: false,
    multiple: false,
  });
  if (!handle) throw new DOMException("No file chosen", "AbortError");
  await saveZipHandle(handle);
  return handle;
}

export async function saveZipHandle(handle: FileSystemFileHandle | null): Promise<void> {
  try {
    await put(ZIP, handle);
  } catch (err) {
    console.warn("[probe/install-registry] save zip failed:", err);
  }
}

export async function loadZipHandle(): Promise<FileSystemFileHandle | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await open(DB_NAME, true);
    if (!db) return null;
    const h = await get<FileSystemFileHandle>(db, ZIP);
    db.close();
    return h;
  } catch {
    return null;
  }
}
