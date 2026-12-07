/**
 * INPA install layout discovery.
 *
 * BMW's INPA ships with a canonical directory tree:
 *
 *   <root>/
 *     EC-APPS/INPA/CFGDAT/    — top-level scripts (startus.ipo, INPA.INI)
 *     EC-APPS/INPA/SGDAT/     — variant-specific scripts (Ms43_sp2.ipo, …)
 *     EDIABAS/Ecu/            — SGBD files (.prg / .grp) the scripts use
 *     EDIABAS/Bin/            — INI / config (optional)
 *
 * The install is now backed by `@emdzej/csfs-core`'s `CsDirectory`
 * — one read-only interface, three backings: File System Access API,
 * OPFS (both via `@emdzej/csfs-fsa`), and remote HTTP servers with a
 * `csfs-manifest.json` (via `@emdzej/csfs-http`). Consumers see a
 * single shape regardless of where the bytes live.
 *
 * Browser support: any modern browser. FSA needs Chromium; OPFS works
 * almost everywhere; HTTP works everywhere. The UI layer picks one,
 * wraps the source in a `CsDirectory`, and hands it here.
 */
import { resolveDirectory, type CsDirectory } from "@emdzej/csfs-core";

export interface InpaInstall {
  /** The root the user mounted (folder pick / OPFS bundle / remote URL). */
  root: CsDirectory;
  /** `<root>/EC-APPS/INPA/CFGDAT` — top-level INPA scripts + INPA.INI. */
  cfgdat: CsDirectory | null;
  /** `<root>/EC-APPS/INPA/SGDAT` — variant scripts. */
  sgdat: CsDirectory | null;
  /** `<root>/EDIABAS/Ecu` — SGBD files. */
  ecu: CsDirectory | null;
  /** `<root>/EDIABAS/Bin` — EDIABAS.INI lives here. */
  ediabasBin: CsDirectory | null;
}

/**
 * Whether the canonical INPA layout was found under `root`. Used by
 * the UI to show what's missing if the picked source isn't quite an
 * INPA install.
 */
export function isCompleteInstall(install: InpaInstall): boolean {
  return install.cfgdat !== null && install.sgdat !== null && install.ecu !== null;
}

/**
 * Drill into `root` and find the four canonical INPA subdirectories.
 * The host opens the tree case-insensitively (csfs `caseInsensitive`),
 * so installs rsynced from Windows (mixed casing like `EC-APPS` vs
 * `ec-apps`) just work.
 */
export async function discoverInpaInstall(
  root: CsDirectory,
): Promise<InpaInstall> {
  const [cfgdat, sgdat, ecu, ediabasBin] = await Promise.all([
    resolveDirectory(root, "EC-APPS/INPA/CFGDAT"),
    resolveDirectory(root, "EC-APPS/INPA/SGDAT"),
    resolveDirectory(root, "EDIABAS/Ecu"),
    resolveDirectory(root, "EDIABAS/Bin"),
  ]);

  return { root, cfgdat, sgdat, ecu, ediabasBin };
}

/**
 * Browser feature check for the FSA-based install path. The remote
 * HTTP and OPFS paths work in all browsers — UI shows the FSA option
 * as disabled when this returns false rather than offering a broken
 * fallback.
 */
export function isFileSystemAccessSupported(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}
