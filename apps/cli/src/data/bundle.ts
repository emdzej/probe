/**
 * `probe data bundle <out> <source...>` — merge BMW installs and SP-Daten sets (folders or zips) into one minimal
 * data folder for PROBE: what it reads, once. The rules and the plan are `@emdzej/probe-data-bundle`'s, shared with
 * the web app's Utilities → Data bundle builder. Sources are only read; `<out>` must be new or empty.
 */
import { existsSync, readdirSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { Command } from "commander";
import chalk from "chalk";
import { nodeFileSystem } from "@emdzej/csfs-node";
import { zipFileSystem } from "@emdzej/csfs-zip";
import { planBundle, writeBundle, type Plan, type Source } from "@emdzej/probe-data-bundle";

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function openSource(path: string): Promise<Source> {
  const abs = resolve(path);
  if (/\.zip$/i.test(abs)) {
    const file = await nodeFileSystem(dirname(abs)).file(basename(abs));
    if (!file) throw new Error(`no such file: ${path}`);
    const root = await zipFileSystem(file).directory("/");
    if (!root) throw new Error(`can't read the zip: ${path}`);
    return { label: basename(abs), root };
  }
  const root = await nodeFileSystem(abs).directory("/");
  if (!root) throw new Error(`no such folder: ${path}`);
  return { label: basename(abs), root };
}

/** The overview: per source, per area, the SP-Daten sets, conflicts and the biggest things left out. */
export function printPlan(plan: Plan, sources: readonly Source[]): void {
  console.log(chalk.bold("Sources"));
  plan.sources.forEach((s, i) => console.log(`  ${i === 0 ? "base " : "add  "} ${s.label}: ${s.kinds.join(", ")}`));
  if (plan.spSets.length) {
    console.log(chalk.bold("\nSP-Daten sets"));
    for (const s of plan.spSets) console.log(`  ${s.name} (${s.chassis ?? "chassis unknown"}) from ${sources[s.source]!.label}/${s.path || "."}`);
  }
  console.log(chalk.bold("\nBy area") + chalk.dim("   kept · left out"));
  for (const [area, t] of Object.entries(plan.byArea)) {
    if (!t.keptFiles && !t.leftFiles) continue;
    console.log(`  ${area.padEnd(13)} ${String(t.keptFiles).padStart(6)} files ${mb(t.keptBytes).padStart(10)}   ·   ${String(t.leftFiles).padStart(6)} files ${mb(t.leftBytes).padStart(10)}`);
  }
  const reasons = new Map<string, { files: number; bytes: number }>();
  for (const d of plan.dropped) {
    const r = reasons.get(d.reason) ?? { files: 0, bytes: 0 };
    r.files++;
    r.bytes += d.from.size;
    reasons.set(d.reason, r);
  }
  const dupBytes = plan.duplicates.reduce((n, d) => n + d.from.size, 0);
  console.log(chalk.bold("\nLeft out"));
  console.log(`  ${String(plan.duplicates.length).padStart(6)} files ${mb(dupBytes).padStart(10)}  duplicates of files kept`);
  for (const [reason, r] of [...reasons].sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`  ${String(r.files).padStart(6)} files ${mb(r.bytes).padStart(10)}  ${reason}`);
  }
  const moved = plan.copies.filter((c) => c.note).length;
  if (moved) console.log(`\n  ${moved} scripts move to where their format belongs (v1 → NCSEXPER/SGDAT, v2–5 → EC-APPS/INPA/SGDAT)`);
  if (plan.conflicts.length) {
    console.log(chalk.yellow(`\nConflicts (${plan.conflicts.length}): same file, different content; the first is kept`));
    for (const c of plan.conflicts.slice(0, 20)) {
      console.log(`  ${c.target}: ${c.candidates.map((f, i) => `${i === c.chosen ? "*" : " "}${sources[f.source]!.label}/${f.path}`).join("  ")}`);
    }
    if (plan.conflicts.length > 20) console.log(`  … and ${plan.conflicts.length - 20} more (--report has them all)`);
  }
  const t = plan.totals;
  console.log(chalk.bold(`\n${t.inFiles} files, ${mb(t.inBytes)}  →  ${t.outFiles} files, ${mb(t.outBytes)}`) + chalk.dim(`  (${Math.round((1 - t.outBytes / Math.max(1, t.inBytes)) * 100)}% smaller)`));
}

export const bundleCommand = new Command("bundle")
  .description("Merge BMW installs and SP-Daten sets (folders or zips) into one minimal data folder for PROBE")
  .argument("<out>", "the bundle's folder (new or empty)")
  .argument("<sources...>", "the base install first, then more folders or zips to merge in")
  .option("--dry-run", "show what would happen, write nothing")
  .option("--report <file>", "write the full plan (every file kept, moved or left out) as JSON")
  .option("--no-manifest", "don't write csfs-manifest.json (it lets the bundle be served over HTTP as it is)")
  .action(async (out: string, paths: string[], opts: { dryRun?: boolean; report?: string; manifest: boolean }) => {
    const sources = await Promise.all(paths.map(openSource));
    const plan = await planBundle(sources, {
      onProgress: (p) => process.stderr.write(chalk.dim(`\r  ${p.phase === "scan" ? "reading" : "comparing"} ${p.done}${p.total ? ` / ${p.total}` : ""} …   `)),
    });
    process.stderr.write("\r" + " ".repeat(40) + "\r");
    printPlan(plan, sources);
    if (opts.report) {
      await writeFile(opts.report, JSON.stringify({ ...plan, sources: plan.sources }, null, 1));
      console.log(chalk.dim(`\nfull plan: ${opts.report}`));
    }
    if (opts.dryRun) return;

    const target = resolve(out);
    if (existsSync(target) && readdirSync(target).length) throw new Error(`${out} isn't empty: give a new or empty folder`);
    mkdirSync(target, { recursive: true });
    let last = 0;
    await writeBundle(plan, sources, nodeFileSystem(target), {
      manifest: opts.manifest ? { label: basename(target) } : false,
      onProgress: (p) => {
        if (p.done - last >= 100 || p.done === p.total) {
          last = p.done;
          process.stderr.write(chalk.dim(`\r  writing ${p.done} / ${p.total} …   `));
        }
      },
    });
    process.stderr.write("\n");
    console.log(chalk.green(`\nWritten: ${target}`));
    if (opts.manifest) console.log(chalk.dim("With csfs-manifest.json: serve the folder over HTTP(S) and open PROBE with ?data=<its URL>."));
  });
