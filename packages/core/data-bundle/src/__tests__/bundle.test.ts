/**
 * Plan, write and in-place cleanup on made-up trees (synthetic files only: no BMW data).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, statSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { nodeFileSystem } from "@emdzej/csfs-node";
import { planBundle, writeBundle, cleanupInPlace, inPlaceChanges, type Source } from "../index.js";

/** A compiled-script header: version byte, 0x02, the magic and its separator. */
const ipo = (version: number, body: string) => {
  const head = new Uint8Array([version, 0x02, ...new TextEncoder().encode("TEST-Infotext\n")]);
  return new Uint8Array([...head, ...new TextEncoder().encode(body)]);
};

function tree(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
}

function list(root: string): string[] {
  const out: string[] = [];
  const go = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      statSync(p).isDirectory() ? go(p) : out.push(relative(root, p));
    }
  };
  go(root);
  return out.sort();
}

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "probe-bundle-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function makeBase(): string {
  const base = join(tmp, "base");
  tree(base, {
    "index.json": "{}",
    "EDIABAS/Ecu/A.PRG": "prg-a",
    "EDIABAS/Bin/EDIABAS.INI": "[Configuration]",
    "EDIABAS/Bin/tool.exe": "MZ",
    "EDIABAS/Doku/manual.pdf": "%PDF",
    "EC-APPS/INPA/CFGDAT/INPA.INI": "[INPA]",
    "EC-APPS/INPA/SGDAT/S5.IPO": ipo(5, "inpa script"),
    "EC-APPS/INPA/SGDAT/S1.IPO": ipo(1, "ncs script"),
    "EC-APPS/INPA/SGDAT/EMPTY.IPO": "\r\n",
    "EC-APPS/INPA/SGDAT/inpa.h": "// header",
    "EC-APPS/INPA/SGDAT/S4.IPO": ipo(4, "older inpa format"),
    "EC-APPS/INPA/SGDAT/A_KMB.IPO": ipo(1, "dispatcher, other version"),
    "NCSEXPER/SGDAT/A_KMB.ipo": ipo(1, "dispatcher"),
    "EC-APPS/INPA/BIN/inpa.exe": "MZ",
    "EC-APPS/NFS/BIN/winkfpt.exe": "MZ",
    "EC-APPS/NFS/SGDAT/S5.IPO": ipo(5, "inpa script"),
    "NCSEXPER/SGDAT/S1.IPO": ipo(1, "ncs script"),
    "NCSEXPER/SGDAT/S5.IPO": ipo(5, "inpa script"),
    "NCSEXPER/DATEN/E46/BR.DAT": "e46 daten",
    "NCSEXPER/CFGDAT/NCSEXPER.INI": "[NCS]",
    "NCSEXPER/BIN/ncsexper.exe": "MZ",
    "NCSEXPER/WORK/FSW_PSW.TRC": "old run",
    "E46_v74/data/gdaten/HWNR.DA2": "hwnr",
    "E46_v74/data/MS43/X.0PA": "firmware",
    "E46_v74/sgdat/10FLASH.IPO": ipo(5, "flash"),
    "E46_v74/kmmData/kmm_SIT.txt": "kmm",
    "E46_v74/cfgdat/coapi.ini": "[Baureihe]\nBaureihe = E46\n",
    "E46_v74/ecu/A.PRG": "prg-a",
    "E46_v74/ecu/B.PRG": "prg-b",
    "E46_v74/daten/C.C01": "coding",
    "E46_v74/work/tmp.txt": "x",
    "BMW SOFTWARE/NCS Dummy/Translations.csv": "CONTRIBUTORS,a\nLASTMODIFIED,20190101\nk,v\n",
    "BMW SOFTWARE/Coding Tool/Translations.csv": "CONTRIBUTORS,a\nLASTMODIFIED,20210101\nk,v\n",
    "BMW SOFTWARE/Dr.Gini.exe": "MZ",
  });
  return base;
}

async function source(path: string, label: string): Promise<Source> {
  return { label, root: (await nodeFileSystem(path).directory("/"))! };
}

describe("planBundle", () => {
  it("keeps what PROBE reads, routes scripts by version, folds duplicates", async () => {
    const plan = await planBundle([await source(makeBase(), "base")]);
    const targets = plan.copies.map((c) => c.target).sort();
    expect(targets).toEqual(
      [
        "E46_v74/cfgdat/coapi.ini",
        "E46_v74/data/MS43/X.0PA",
        "E46_v74/data/gdaten/HWNR.DA2",
        "E46_v74/kmmData/kmm_SIT.txt",
        "E46_v74/sgdat/10FLASH.IPO",
        "EC-APPS/INPA/CFGDAT/INPA.INI",
        "EC-APPS/INPA/SGDAT/S4.IPO",
        "EC-APPS/INPA/SGDAT/S5.IPO",
        "EC-APPS/INPA/SGDAT/inpa.h",
        "EDIABAS/Bin/EDIABAS.INI",
        "EDIABAS/Ecu/A.PRG",
        "EDIABAS/Ecu/B.PRG",
        "NCSEXPER/CFGDAT/NCSEXPER.INI",
        "NCSEXPER/DATEN/E46/BR.DAT",
        "NCSEXPER/DATEN/E46/C.C01",
        "NCSEXPER/SGDAT/A_KMB.ipo",
        "NCSEXPER/SGDAT/S1.IPO",
        "Translations.csv",
      ].sort(),
    );
    // The newest Translations.csv wins.
    expect(plan.copies.find((c) => c.target === "Translations.csv")!.from.path).toBe("BMW SOFTWARE/Coding Tool/Translations.csv");
    // The SP set's SGBD that EDIABAS already has is a duplicate; the misplaced v1 script is too (NCS has it).
    const dupes = plan.duplicates.map((d) => d.from.path).sort();
    expect(dupes).toContain("E46_v74/ecu/A.PRG");
    expect(dupes).toContain("NCSEXPER/SGDAT/S5.IPO");
    expect(dupes).toContain("EC-APPS/INPA/SGDAT/S1.IPO");
    // A file already at its target is the one kept; its twins elsewhere are the duplicates.
    expect(dupes).not.toContain("NCSEXPER/SGDAT/S1.IPO");
    expect(dupes).not.toContain("EDIABAS/Ecu/A.PRG");
    const reasons = new Map(plan.dropped.map((d) => [d.from.path, d.reason]));
    expect(reasons.get("EC-APPS/INPA/SGDAT/EMPTY.IPO")).toMatch(/not a compiled script/);
    expect(reasons.get("EDIABAS/Bin/tool.exe")).toMatch(/EDIABAS programs/);
    expect(reasons.get("EC-APPS/NFS/BIN/winkfpt.exe")).toMatch(/WinKFP/);
    expect(reasons.get("E46_v74/work/tmp.txt")).toMatch(/work files/);
    expect(reasons.get("index.json")).toMatch(/listing/);
    expect(plan.spSets).toEqual([{ source: 0, path: "E46_v74", name: "E46_v74", chassis: "E46" }]);
    expect(plan.conflicts).toEqual([]);
    // NCS's own dispatcher wins over the differing copy under INPA, without asking.
    expect(plan.copies.find((c) => c.target === "NCSEXPER/SGDAT/A_KMB.ipo")!.from.path).toBe("NCSEXPER/SGDAT/A_KMB.ipo");
    expect(plan.duplicates.find((d) => d.from.path === "EC-APPS/INPA/SGDAT/A_KMB.IPO")!.reason).toMatch(/own copy is kept/);
    expect(plan.totals.outFiles).toBe(18);
  });

  it("reports a conflict when two sources hold different files for one target, and honours a choice", async () => {
    const base = makeBase();
    const extra = join(tmp, "extra");
    tree(extra, { "EDIABAS/Ecu/A.PRG": "prg-a, newer", "E39_v70/data/gdaten/HWNR.DA2": "e39", "E39_v70/ecu/E39.PRG": "e39 sgbd" });
    const sources = [await source(base, "base"), await source(extra, "extra")];
    const plan = await planBundle(sources);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]!.target).toBe("EDIABAS/Ecu/A.PRG");
    expect(plan.conflicts[0]!.chosen).toBe(0);
    expect(plan.spSets.map((s) => `${s.name}:${s.chassis}`).sort()).toEqual(["E39_v70:E39", "E46_v74:E46"]);
    expect(plan.copies.map((c) => c.target)).toContain("EDIABAS/Ecu/E39.PRG");

    const again = await planBundle(sources, { choices: new Map([["ediabas/ecu/a.prg", 1]]) });
    expect(again.copies.find((c) => c.target === "EDIABAS/Ecu/A.PRG")!.from.source).toBe(1);
  });
});

describe("writeBundle / cleanupInPlace", () => {
  it("writes the planned tree into an empty folder", async () => {
    const base = makeBase();
    const sources = [await source(base, "base")];
    const plan = await planBundle(sources);
    const out = join(tmp, "out");
    mkdirSync(out);
    await writeBundle(plan, sources, nodeFileSystem(out));
    expect(list(out)).toEqual([...plan.copies.map((c) => c.target), "csfs-manifest.json"].sort());
    expect(statSync(join(out, "NCSEXPER/WORK")).isDirectory()).toBe(true);
    // The manifest lists every file with its size, so the folder can be served over HTTP as it is.
    const m = JSON.parse(readFileSync(join(out, "csfs-manifest.json"), "utf8"));
    expect(m.csfs).toBe(1);
    expect(Object.keys(m.files).sort()).toEqual(plan.copies.map((c) => `/${c.target}`).sort());
    expect(m.files["/EDIABAS/Ecu/A.PRG"]).toBe(5);
  });

  it("in place, leaves the base holding exactly the bundle", async () => {
    const base = makeBase();
    const copy = join(tmp, "copy");
    cpSync(base, copy, { recursive: true });
    const sources = [await source(copy, "copy")];
    const plan = await planBundle(sources);
    const preview = inPlaceChanges(plan, sources);
    expect(preview.deletes).toContain("EDIABAS/Bin/tool.exe");
    expect(preview.deletes).not.toContain("EDIABAS/Ecu/A.PRG");
    expect(preview.writes.map((w) => w.target)).toContain("NCSEXPER/DATEN/E46/C.C01");

    await cleanupInPlace(plan, sources, nodeFileSystem(copy));
    expect(list(copy)).toEqual([...plan.copies.map((c) => c.target), "csfs-manifest.json"].sort());
    expect(statSync(join(copy, "NCSEXPER/WORK")).isDirectory()).toBe(true);
  });
});
