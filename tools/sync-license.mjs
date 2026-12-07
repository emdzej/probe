#!/usr/bin/env node
/**
 * Copy the root LICENSE (AGPL-3.0) and NOTICE.md (copyright + section 7 attribution) into every workspace package and
 * set its `license` field, so each published npm package ships both (npm only includes files from the package folder).
 *
 *   node tools/sync-license.mjs          write
 *   node tools/sync-license.mjs --check  exit 1 if any package is out of date
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const check = process.argv.includes("--check");
const COPIED = ["LICENSE", "NOTICE.md"];
const texts = Object.fromEntries(COPIED.map((f) => [f, readFileSync(join(root, f), "utf8")]));
const FIELD = "AGPL-3.0-only";

const dirs = [root, ...["apps", "packages"].flatMap((top) => walk(join(root, top)))];
function walk(dir) {
  if (!existsSync(dir)) return [];
  if (existsSync(join(dir, "package.json"))) return [dir];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== "node_modules")
    .flatMap((e) => walk(join(dir, e.name)));
}

/** Edit only the `license` line (or add one after `version`/`name`), keeping the file's own formatting. */
function withLicenseField(raw, has) {
  const value = JSON.stringify(FIELD);
  if (has) return raw.replace(/("license"\s*:\s*)"[^"]*"/, `$1${value}`);
  return raw.replace(/^(\s*)("(?:version|name)"\s*:\s*"[^"]*",?)$/m, (line, indent, entry) => {
    const comma = entry.endsWith(",") ? "" : ",";
    return `${line}${comma}\n${indent}"license": ${value}${comma ? "" : ","}`;
  });
}

/** Add "NOTICE.md" first in the `files` array, keeping its one-line or multi-line layout. */
function withNoticeInFiles(raw) {
  const multi = /("files"\s*:\s*\[\n)(\s+)/;
  if (multi.test(raw)) return raw.replace(multi, `$1$2"NOTICE.md",\n$2`);
  return raw.replace(/("files"\s*:\s*\[)\s*/, `$1"NOTICE.md", `);
}

const stale = [];
for (const dir of dirs) {
  const pkgPath = join(dir, "package.json");
  const raw = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(raw);
  // A `files` allow-list drops NOTICE.md from the tarball (npm adds only LICENSE and README on its own).
  const needsNotice = Array.isArray(pkg.files) && !pkg.files.includes("NOTICE.md");
  if (pkg.license !== FIELD || needsNotice) {
    stale.push(pkgPath);
    if (!check) {
      let next = pkg.license !== FIELD ? withLicenseField(raw, "license" in pkg) : raw;
      if (needsNotice) next = withNoticeInFiles(next);
      writeFileSync(pkgPath, next);
    }
  }
  if (dir === root) continue;
  for (const f of COPIED) {
    const path = join(dir, f);
    if (!existsSync(path) || readFileSync(path, "utf8") !== texts[f]) {
      stale.push(path);
      if (!check) writeFileSync(path, texts[f]);
    }
  }
}

const rel = (p) => p.slice(root.length);
if (check) {
  if (stale.length) {
    console.error(`Licence out of date in ${stale.length} file(s); run \`pnpm license:sync\`:\n  ${stale.map(rel).join("\n  ")}`);
    process.exit(1);
  }
  console.log(`Licence up to date in ${dirs.length} packages.`);
} else {
  console.log(`Updated ${stale.length} file(s) across ${dirs.length} packages.`);
}
