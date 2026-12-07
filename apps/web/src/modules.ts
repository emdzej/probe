import type { Component } from "svelte";

export interface ModuleDef {
  id: "inpa" | "ncs" | "nfs" | "tune" | "ips-editor" | "ipo-patcher" | "data-bundle";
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
  {
    id: "ipo-patcher",
    label: "INPA script patcher",
    about: "Apply community patches and edit an .IPO's texts and constants; try it in Diagnose",
    load: () => import("./modules/inpa/PatcherApp.svelte"),
  },
  {
    id: "data-bundle",
    label: "Data bundle builder",
    about: "Merge installs and SP-Daten into one minimal data folder, ready to serve over HTTP",
    load: () => import("./modules/bundle/BundleApp.svelte"),
  },
];

export interface UtilityLink {
  label: string;
  about: string;
  href: string;
}

/** Outside resources listed under the Utilities menu's tools, in groups; they open in a new tab. */
export const UTILITY_LINK_GROUPS: Array<{ title: string; links: UtilityLink[] }> = [
  {
    title: "More bimmerz tools",
    links: [
      {
        label: "xbusx",
        about: "I-Bus / K-Bus reference: observe, decode and send bus messages",
        href: "https://xbusx.bimmerz.app",
      },
      {
        label: "MS43 emulator",
        about: "The real MS43 firmware on an emulated C167, for tune and patch testing",
        href: "https://ms43-emu.bimmerz.app",
      },
    ],
  },
  {
    title: "Community",
    links: [
      {
        label: "IPO Community Patches",
        about: "Translations, label fixes and constant tweaks for INPA scripts (.IPO)",
        href: "https://github.com/emdzej/ipo-community-patches",
      },
      {
        label: "NCSX Community Patches",
        about: "Coding patches (.ncsxpatch.yaml) for retrofits and tweaks; Code applies them",
        href: "https://github.com/emdzej/ncsx-community-patches",
      },
    ],
  },
];

export function moduleFromHash(hash: string): ModuleDef | undefined {
  const id = hash.replace(/^#\/?/, "").split("/")[0];
  return [...MODULES, ...UTILITIES].find((m) => m.id === id);
}
