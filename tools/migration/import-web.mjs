#!/usr/bin/env node
/**
 * One-time import of the four web apps (inpax, ncsx, nfsx, tunex) into apps/web as lazy modules:
 *   apps/web/src/modules/<inpa|ncs|nfs|tune>/  (the old src/, minus main.ts and app.css)
 * The shell (src/main.ts, Shell.svelte, modules.ts), vite/tailwind config and public/ are hand-written.
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rename } from "./import-cli.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sib = resolve(root, "..");
const MODULES = [
  { repo: "inpax", id: "inpa" },
  { repo: "ncsx", id: "ncs" },
  { repo: "nfsx", id: "nfs" },
  { repo: "tunex", id: "tune" },
];
const fix = (t) => rename(t).replace(/@tunex\/xdf-parser/g, "@emdzej/probe-tune-xdf-parser");

for (const m of MODULES) {
  const from = join(sib, m.repo, "apps/web/src");
  const to = join(root, "apps/web/src/modules", m.id);
  rmSync(to, { recursive: true, force: true });
  const copy = (a, b) => {
    mkdirSync(b, { recursive: true });
    for (const e of readdirSync(a)) {
      const f = join(a, e);
      const t = join(b, e);
      if (statSync(f).isDirectory()) copy(f, t);
      else if (/\.(ts|svelte|json|css)$/.test(e)) writeFileSync(t, fix(readFileSync(f, "utf8")));
      else cpSync(f, t);
    }
  };
  copy(from, to);
  rmSync(join(to, "main.ts"));
  rmSync(join(to, "app.css"), { force: true });
}
