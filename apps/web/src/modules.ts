import type { Component } from "svelte";

export interface ModuleDef {
  id: "inpa" | "ncs" | "nfs" | "tune";
  label: string;
  about: string;
  /** Lazy chunk: the module's whole app (its own state, install picker, settings). */
  load: () => Promise<{ default: Component }>;
}

export const MODULES: ModuleDef[] = [
  { id: "inpa", label: "INPA", about: "Diagnostic scripts (.IPO) and editor", load: () => import("./modules/inpa/App.svelte") },
  { id: "ncs", label: "NCS", about: "Coding: FA/FSW/PSW, TRC and MAN", load: () => import("./modules/ncs/App.svelte") },
  { id: "nfs", label: "NFS", about: "Flashing: SP-Daten, bootmode, directmode", load: () => import("./modules/nfs/App.svelte") },
  { id: "tune", label: "TUNE", about: "XDF map browser", load: () => import("./modules/tune/App.svelte") },
];

export function moduleFromHash(hash: string): ModuleDef | undefined {
  const id = hash.replace(/^#\/?/, "").split("/")[0];
  return MODULES.find((m) => m.id === id);
}
