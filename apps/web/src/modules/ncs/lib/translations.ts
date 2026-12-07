/**
 * The NCS Dummy / BMW Coding Tool keyword→English dictionary (`Translations.csv`), read from the user's data
 * source. It is community content and not ours to ship, so it is never bundled with the app: it comes with the
 * data, wherever the user's tree keeps it. When several copies exist the newest (`LASTMODIFIED`, then size) wins.
 */
import { resolveFile, type CsDirectory } from "@emdzej/csfs-core";
import { parseTranslationsCsv, type TranslationFile } from "@emdzej/probe-ncs-translations";

/** Where the tools that ship it put it, relative to the data root (lookups are case-insensitive). */
export const TRANSLATION_PATHS = [
  "Translations.csv",
  "NCSEXPER/Translations.csv",
  "BMW SOFTWARE/BMW Coding Tool/Translations.csv",
  "BMW SOFTWARE/NCS Dummy/Translations.csv",
  "BMW Coding Tool/Translations.csv",
  "NCS Dummy/Translations.csv",
  "NCSDummy/Translations.csv",
];

export interface LoadedTranslations {
  file: TranslationFile;
  /** Data-root path it was read from, for the UI. */
  path: string;
}

/** The tools write it in Windows-1252 (umlauts), later community copies in UTF-8: try UTF-8 strictly first. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** The best `Translations.csv` under `root`, or null when there is none (hints then fall back to raw keywords). */
export async function loadTranslations(root: CsDirectory): Promise<LoadedTranslations | null> {
  const found = await Promise.all(
    TRANSLATION_PATHS.map(async (path) => {
      const f = await resolveFile(root, path).catch(() => null);
      if (!f) return null;
      const text = decode(await f.bytes());
      // A server's SPA fallback answers any path with index.html; that is not a dictionary.
      if (/^\s*</.test(text)) return null;
      const file = parseTranslationsCsv(text);
      return file.entries.size > 0 ? { file, path } : null;
    }),
  );
  const copies = found.filter((c): c is LoadedTranslations => c !== null);
  copies.sort(
    (a, b) =>
      (b.file.lastModified?.getTime() ?? 0) - (a.file.lastModified?.getTime() ?? 0) ||
      b.file.entries.size - a.file.entries.size,
  );
  return copies[0] ?? null;
}
