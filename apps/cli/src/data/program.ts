/**
 * `probe data` — prepare a BMW data tree (INPA / NCS / NFS install, SP-Daten) for the web app.
 *
 * `bundle` merges installs and SP-Daten sets into one minimal data folder (what PROBE reads, once).
 * `manifest` writes the `csfs-manifest.json` a tree needs before it can be served over plain HTTP (a remote data
 * folder, or the dongle's SD card): HTTP cannot list a directory, so the tree carries a description of itself.
 */
import { Command } from "commander";
import { manifestCommand } from "./manifest.js";
import { bundleCommand } from "./bundle.js";

export const program = new Command("probe data")
  .description("Prepare a BMW data tree for the web app: a minimal bundle, and csfs-manifest.json for HTTP serving")
  .addCommand(manifestCommand)
  .addCommand(bundleCommand);
