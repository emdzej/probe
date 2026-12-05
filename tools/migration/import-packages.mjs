#!/usr/bin/env node
/**
 * One-time import of the library packages from the frozen sibling repos
 * (bimmerz-core, ediabasx, inpax, ncsx, nfsx, tunex) into this monorepo.
 *
 * - Copies source only (no node_modules / dist / CHANGELOG), no git history.
 * - Renames every package to `@emdzej/probe-*` and rewrites every internal
 *   reference (package.json deps, imports, tsconfig extends/references).
 * - Leaves apps (web/cli) alone: those are merged by hand into apps/web and apps/cli.
 *
 * Usage: node tools/migration/import-packages.mjs [--dry]
 * Sources are read from ../ (the sibling repos next to this one).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const siblings = resolve(root, "..");
const dry = process.argv.includes("--dry");

/** repo -> how to map its packages. `rename(oldName)` returns the new unscoped name part. */
const SOURCES = [
  { repo: "bimmerz-core", group: "core", rename: (n) => n.replace(/^bimmerz-/, "probe-") },
  {
    repo: "ediabasx",
    group: "ediabas",
    rename: (n) => (n === "ediabasx-ediabas" ? "probe-ediabas" : n.replace(/^ediabasx-/, "probe-ediabas-")),
  },
  { repo: "inpax", group: "inpa", rename: (n) => n.replace(/^inpax-/, "probe-inpa-") },
  { repo: "ncsx", group: "ncs", rename: (n) => n.replace(/^ncsx-/, "probe-ncs-") },
  { repo: "nfsx", group: "nfs", rename: (n) => n.replace(/^nfsx-/, "probe-nfs-").replace("probe-nfs-nfsx-", "probe-nfs-") },
  { repo: "tunex", group: "tune", scope: "@tunex/", rename: (n) => `probe-tune-${n}` },
];

const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", "dist-embedded", "coverage", ".svelte-kit", "build"]);
const SKIP_FILES = new Set([".DS_Store", "CHANGELOG.md"]);
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|svelte|md|css|html|yaml|yml)$/;

/** Directory name for a package inside its group: new name minus `probe-<group>-` / `probe-`. */
function dirFor(group, newName) {
  return newName.replace(new RegExp(`^probe-(${group}-)?`), "") || newName;
}

// ---- 1. discover packages ---------------------------------------------------
const pkgs = [];
for (const s of SOURCES) {
  const pdir = join(siblings, s.repo, "packages");
  for (const d of readdirSync(pdir)) {
    const src = join(pdir, d);
    const pj = join(src, "package.json");
    if (!existsSync(pj)) continue;
    const meta = JSON.parse(readFileSync(pj, "utf8"));
    const scope = s.scope ?? "@emdzej/";
    const bare = meta.name.startsWith(scope) ? meta.name.slice(scope.length) : meta.name;
    const newBare = s.rename(bare);
    const newName = `@emdzej/${newBare}`;
    const newDir = join(root, "packages", s.group, dirFor(s.group, newBare));
    pkgs.push({ repo: s.repo, oldName: meta.name, oldDirBase: d, src, newName, newDir, group: s.group });
  }
}

const nameMap = new Map(pkgs.map((p) => [p.oldName, p.newName]));
const dirMap = new Map(pkgs.map((p) => [`${p.repo}/${p.oldDirBase}`, basename(p.newDir)]));
const oldNames = [...nameMap.keys()].sort((a, b) => b.length - a.length);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const nameRe = new RegExp(`(${oldNames.map(esc).join("|")})(?![A-Za-z0-9_-])`, "g");

const rewriteText = (text) => text.replace(nameRe, (m) => nameMap.get(m));

// ---- 2. copy + rewrite ------------------------------------------------------
function copyTree(from, to, p) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    if (SKIP_FILES.has(entry) || entry.endsWith(".tsbuildinfo")) continue;
    const f = join(from, entry);
    const t = join(to, entry);
    const st = statSync(f);
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      copyTree(f, t, p);
    } else if (TEXT_EXT.test(entry)) {
      let text = readFileSync(f, "utf8");
      if (entry === "package.json") text = rewritePackageJson(text, p);
      else if (entry.startsWith("tsconfig") && entry.endsWith(".json")) text = rewriteTsconfig(text, p);
      else text = rewriteText(text);
      writeFileSync(t, text);
    } else {
      cpSync(f, t);
    }
  }
}

function rewritePackageJson(text, p) {
  const j = JSON.parse(text);
  j.name = p.newName;
  j.version = "0.1.0";
  j.repository = {
    type: "git",
    url: "git+https://github.com/emdzej/probe.git",
    directory: relative(root, p.newDir),
  };
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    if (!j[field]) continue;
    const out = {};
    for (const [k, v] of Object.entries(j[field])) {
      if (nameMap.has(k)) out[nameMap.get(k)] = "workspace:*";
      else out[k] = v;
    }
    j[field] = out;
  }
  // Rewrite name mentions inside scripts, exports etc.
  return rewriteText(JSON.stringify(j, null, 2)) + "\n";
}

function rewriteTsconfig(text, p) {
  return rewriteText(text)
    // packages/<group>/<pkg> is one level deeper than packages/<pkg>
    .replace(/"extends": "\.\.\/\.\.\/(tsconfig\.[a-z]+\.json)"/g, '"extends": "../../../$1"')
    .replace(/"path": "\.\.\/([^"]+)"/g, (m, d) => {
      const mapped = dirMap.get(`${p.repo}/${d}`);
      return mapped ? `"path": "../${mapped}"` : m;
    });
}

for (const p of pkgs) {
  console.log(`${p.repo.padEnd(13)} ${p.oldName.padEnd(42)} -> ${p.newName.padEnd(44)} ${relative(root, p.newDir)}`);
  if (!dry) copyTree(p.src, p.newDir, p);
}
console.log(`\n${pkgs.length} packages${dry ? " (dry run, nothing written)" : " imported"}`);
