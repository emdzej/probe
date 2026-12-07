import type { Component } from "svelte";

export interface ModuleDef {
  id: "inpa" | "ncs" | "nfs" | "tune" | "ips-editor";
  label: string;
  about: string;
  /** Lazy chunk: the module's whole app (its own state; data, cable and settings come from the shell). */
  load: () => Promise<{ default: Component }>;
}

/** The main tabs. */
export const MODULES: ModuleDef[] = [
  { id: "inpa", label: "Diagnose", about: "INPA diagnostic scripts (.IPO)", load: () => import("./modules/inpa/App.svelte") },
  { id: "ncs", label: "Code", about: "NCS coding: FA, FSW/PSW, TRC and MAN", load: () => import("./modules/ncs/App.svelte") },
  { id: "nfs", label: "Flash", about: "NFS flashing: SP-Daten, bootmode, directmode, checksums", load: () => import("./modules/nfs/App.svelte") },
  { id: "tune", label: "Tune", about: "XDF map browser and editor", load: () => import("./modules/tune/App.svelte") },
];

/** The Utilities menu (shell header). Same mounting as a tab, reached as `#/<id>`. */
export const UTILITIES: ModuleDef[] = [
  {
    id: "ips-editor",
    label: "INPA script editor",
    about: "Write and compile INPA scripts (.IPS); run them on the Diagnose tab",
    load: () => import("./modules/inpa/EditorApp.svelte"),
  },
];

export function moduleFromHash(hash: string): ModuleDef | undefined {
  const id = hash.replace(/^#\/?/, "").split("/")[0];
  return [...MODULES, ...UTILITIES].find((m) => m.id === id);
}
