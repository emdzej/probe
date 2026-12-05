#!/usr/bin/env node
/**
 * One-time import of the four CLIs (ediabasx, inpax, ncsx, nfsx) into apps/cli as subcommand groups:
 *   probe ediabas …   (was ediabasx)     probe inpa …  (was inpax)
 *   probe ncs …       (was ncsx)         probe nfs …   (was nfsx)
 * Sources are copied to apps/cli/src/<group>/, package names rewritten, entry points are patched by hand
 * afterwards into `program.ts` (exports a commander `Command`, no process-level side effects).
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sib = resolve(root, "..");
const GROUPS = [
  { repo: "ediabasx", group: "ediabas", entry: "index.ts" },
  { repo: "inpax", group: "inpa", entry: "index.ts" },
  { repo: "ncsx", group: "ncs", entry: "cli.ts" },
  { repo: "nfsx", group: "nfs", entry: "cli.ts" },
];

export function rename(text) {
  return text
    .replace(/@emdzej\/bimmerz-/g, "@emdzej/probe-")
    .replace(/@emdzej\/ediabasx-ediabas(?![A-Za-z0-9_-])/g, "@emdzej/probe-ediabas")
    .replace(/@emdzej\/ediabasx-/g, "@emdzej/probe-ediabas-")
    .replace(/@emdzej\/inpax-/g, "@emdzej/probe-inpa-")
    .replace(/@emdzej\/ncsx-/g, "@emdzej/probe-ncs-")
    .replace(/@emdzej\/nfsx-nfsx-/g, "@emdzej/probe-nfs-")
    .replace(/@emdzej\/nfsx-/g, "@emdzej/probe-nfs-");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
function main() {
const deps = {};
for (const g of GROUPS) {
  const base = join(sib, g.repo, "apps/cli");
  const pj = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
  for (const f of ["dependencies"]) {
    for (const [k, v] of Object.entries(pj[f] ?? {})) {
      const nk = rename(k);
      deps[nk] = nk.startsWith("@emdzej/probe-") ? "workspace:*" : (deps[nk] ?? v);
    }
  }
  const copy = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const e of readdirSync(from)) {
      const f = join(from, e);
      const t = join(to, e);
      if (statSync(f).isDirectory()) copy(f, t);
      else if (/\.(ts|tsx|json)$/.test(e)) writeFileSync(t, rename(readFileSync(f, "utf8")));
      else cpSync(f, t);
    }
  };
  copy(join(base, "src"), join(root, "apps/cli/src", g.group));
}
writeFileSync(join(root, "apps/cli/.imported-deps.json"), JSON.stringify(deps, null, 2) + "\n");
console.log(Object.keys(deps).length, "deps");
}
