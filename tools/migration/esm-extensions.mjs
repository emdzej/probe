#!/usr/bin/env node
/**
 * One-time codemod: make the formerly-CommonJS ediabas packages valid NodeNext ESM.
 *  - sets "type": "module" in package.json
 *  - rewrites extensionless relative specifiers to explicit `.js` (or `/index.js`)
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const group = join(root, "packages/ediabas");
let changed = 0, files = 0, unresolved = [];

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    if (["node_modules", "dist"].includes(e)) continue;
    const p = join(dir, e);
    statSync(p).isDirectory() ? walk(p, out) : /\.(ts|tsx)$/.test(e) && out.push(p);
  }
  return out;
}

function fix(file, spec) {
  if (!spec.startsWith(".") || /\.(js|mjs|cjs|json|svelte|css)$/.test(spec)) return spec;
  const base = resolve(dirname(file), spec);
  if (existsSync(base + ".ts") || existsSync(base + ".tsx")) return spec + ".js";
  if (existsSync(join(base, "index.ts")) || existsSync(join(base, "index.tsx"))) return spec.replace(/\/$/, "") + "/index.js";
  unresolved.push(`${file}: ${spec}`);
  return spec;
}

const re = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])(\.{1,2}\/[^"']*|\.{1,2})\2/g;
for (const pkg of readdirSync(group)) {
  const pj = join(group, pkg, "package.json");
  if (!existsSync(pj)) continue;
  const j = JSON.parse(readFileSync(pj, "utf8"));
  if (j.type !== "module") {
    const out = {};
    for (const [k, v] of Object.entries(j)) { out[k] = v; if (k === "version") out.type = "module"; }
    writeFileSync(pj, JSON.stringify(out, null, 2) + "\n");
  }
  const src = join(group, pkg, "src");
  if (!existsSync(src)) continue;
  for (const f of walk(src)) {
    const text = readFileSync(f, "utf8");
    const next = text.replace(re, (m, pre, q, spec) => `${pre}${q}${fix(f, spec)}${q}`);
    files++;
    if (next !== text) { writeFileSync(f, next); changed++; }
  }
}
console.log(`scanned ${files} files, rewrote ${changed}`);
if (unresolved.length) console.log("UNRESOLVED:\n" + unresolved.join("\n"));
