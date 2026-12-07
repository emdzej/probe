/**
 * Build a minimal PROBE data bundle from BMW installs and SP-Daten sets: plan it (what's kept, merged, left out,
 * and why), then write it to a new folder or clean the base up in place. Reads through csfs, so folders, zips, OPFS
 * and Node all work the same way. Shared by `probe data bundle` and the web app's Utilities → Data bundle builder.
 */
export * from "./rules.js";
export * from "./plan.js";
export * from "./write.js";
