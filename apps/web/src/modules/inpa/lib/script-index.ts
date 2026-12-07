/**
 * Index of INPA's script menus for Script search: every `CFGDAT/*.ENG` file (the INIs `scriptselect()` reads),
 * parsed once per install. A menu matches a phrase when any section's DESCRIPTION or any ENTRY (IPO name or label)
 * contains it, case-insensitively. Matches are reported per group (section) so a tile can say where the hit is.
 */
import { type CsDirectory } from "@emdzej/csfs-core";
import { parseScriptSelect, type ScriptSelectNode } from "@emdzej/probe-inpa-web-provider";

interface MenuGroup {
  /** The section's DESCRIPTION (e.g. "Engine"). */
  description: string;
  /** Lower-cased DESCRIPTION + ENTRY text of this section only. */
  haystack: string;
}

export interface ScriptMenu {
  /** File name as on disk (`E46.ENG`), passed to the scriptselect dialog. */
  file: string;
  /** File name without extension (`E46`), the tile's secondary text. */
  name: string;
  /** `[ROOT] DESCRIPTION=`, the tile's title (falls back to the name). */
  title: string;
  /** The root section's own text. */
  root: MenuGroup;
  /** Every other section, in file order. */
  groups: MenuGroup[];
}

export interface MenuMatch {
  menu: ScriptMenu;
  /** Descriptions of the non-root groups that matched; empty when only the root matched (or no phrase). */
  groups: string[];
}

const decoder = new TextDecoder("windows-1252"); // INPA INIs are cp1252 (umlauts in German descriptions)

function group(node: ScriptSelectNode): MenuGroup {
  const parts = [node.description];
  for (const e of node.entries) parts.push(e.ipo, e.text);
  return { description: node.description, haystack: parts.filter(Boolean).join("\n").toLowerCase() };
}

function walk(node: ScriptSelectNode, out: MenuGroup[]): void {
  for (const c of node.children) {
    out.push(group(c));
    walk(c, out);
  }
}

export async function indexScriptMenus(cfgdat: CsDirectory): Promise<ScriptMenu[]> {
  // English menus only, one extension: `E46.ENG`. Installs carry German copies renamed `F30.GER.ENG` and stray
  // duplicates like `R56.ENG.ENG`; `.GER` menus are ignored.
  const files = (await cfgdat.entries()).filter((e) => e.kind === "file" && /^[^.]+\.eng$/i.test(e.name));
  const menus = await Promise.all(
    files.map(async (entry): Promise<ScriptMenu | null> => {
      const file = await cfgdat.file(entry.name);
      if (!file) return null;
      const root = parseScriptSelect(decoder.decode(await file.arrayBuffer()));
      if (!root) return null;
      const groups: MenuGroup[] = [];
      walk(root, groups);
      const name = entry.name.replace(/\.[^.]+$/, "");
      return { file: entry.name, name, title: root.description || name, root: group(root), groups };
    }),
  );
  return menus.filter((m): m is ScriptMenu => m !== null).sort((a, b) => a.title.localeCompare(b.title));
}

export function filterScriptMenus(menus: ScriptMenu[], phrase: string): MenuMatch[] {
  const q = phrase.trim().toLowerCase();
  if (!q) return menus.map((menu) => ({ menu, groups: [] }));
  const out: MenuMatch[] = [];
  for (const menu of menus) {
    const groups = menu.groups.filter((g) => g.haystack.includes(q)).map((g) => g.description || "(untitled group)");
    if (groups.length || menu.root.haystack.includes(q)) out.push({ menu, groups: [...new Set(groups)] });
  }
  return out;
}
