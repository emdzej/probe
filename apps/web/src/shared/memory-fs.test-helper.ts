/**
 * In-memory csfs tree for tests (synthetic content only, never BMW data). Nested objects are folders, strings are
 * file contents (latin-1). Lookups ignore case and hand back the stored name, like a case-insensitive csfs backend.
 */
import { bytesFile, type CsDirectory, type CsEntry, type CsFile } from "@emdzej/csfs-core";

export type Tree = { [name: string]: Tree | string };

const latin1 = (t: string): Uint8Array => Uint8Array.from([...t].map((c) => c.charCodeAt(0) & 0xff));

export function memoryDir(tree: Tree, path = "/"): CsDirectory {
  const find = (n: string): string | undefined => Object.keys(tree).find((k) => k.toLowerCase() === n.toLowerCase());
  const child = (k: string): string => (path === "/" ? `/${k}` : `${path}/${k}`);
  return {
    path,
    name: path === "/" ? "" : path.slice(path.lastIndexOf("/") + 1),
    async entries(): Promise<CsEntry[]> {
      return Object.entries(tree).map(([k, v]) =>
        typeof v === "string" ? { kind: "file", name: k, size: v.length } : { kind: "directory", name: k },
      );
    },
    async file(n): Promise<CsFile | null> {
      const k = find(n);
      return k !== undefined && typeof tree[k] === "string" ? bytesFile(child(k), latin1(tree[k] as string)) : null;
    },
    async directory(n): Promise<CsDirectory | null> {
      const k = find(n);
      return k !== undefined && typeof tree[k] === "object" ? memoryDir(tree[k] as Tree, child(k)) : null;
    },
  };
}
