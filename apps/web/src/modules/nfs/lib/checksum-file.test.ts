import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { correctChecksums, correctedName, detectChecksumEcu, inspectChecksums, type ChecksumEcu } from "./checksum-file";

const noise = (n: number) => new Uint8Array(n).map((_, i) => (i * 31 + (i >> 8) + 7) & 0xff);

/** An MS42 / MS43 calibration file (no BMW data): noise with the CRC's region table. */
function ms4xCal(ecu: "MS42" | "MS43"): Uint8Array {
  const b = noise(ecu === "MS42" ? 0x8000 : 0x10000);
  const [base, at] = ecu === "MS42" ? [0x48000, 0x7ee0] : [0x70000, 0x3fe0];
  const v = new DataView(b.buffer);
  v.setUint16(at + 2, 1, true);
  v.setUint32(at + 4, base, true);
  v.setUint32(at + 8, base + 0x2fff, true);
  return b;
}

describe("checksum page", () => {
  it.each(["MS42", "MS43"] as const)("corrects an %s calibration file", (ecu) => {
    const b = ms4xCal(ecu);
    const r = inspectChecksums(b);
    expect(r).toMatchObject({ ecu, content: "Calibration", allOk: false });
    expect(r.rows[0].ranges).toEqual([{ start: 0, end: 0x2fff }]);
    expect(r.note === null).toBe(ecu === "MS42");
    const before = b.slice();
    const out = correctChecksums(b);
    expect(b).toEqual(before);
    expect(inspectChecksums(out).allOk).toBe(true);
    expect(out.reduce((n, x, i) => n + (x !== b[i] ? 1 : 0), 0)).toBeLessThanOrEqual(2);
  });

  it("doesn't take unknown files, and says to pick the ECU", () => {
    for (const n of [1234, 0x8000, 0x10000, 0x40000, 0x100000]) expect(() => inspectChecksums(noise(n))).toThrow(/pick the ECU/);
  });

  it("uses the picked ECU, and refuses one that can't fit", () => {
    const noRef = noise(0x8000);
    expect(detectChecksumEcu(noRef)).toBeNull();
    expect(inspectChecksums(correctChecksums(noRef, "MSS54"), "MSS54").allOk).toBe(true);
    expect(() => inspectChecksums(noRef, "MS43")).toThrow(/64 KB/);
    for (const [n, ecu] of [[0x80000, "MS42"], [0x80000, "MS43"], [0x80000, "MSS52"], [0x40000, "BMS46"], [0x8000, "MS42"]] as Array<[number, ChecksumEcu]>) {
      expect(() => correctChecksums(noise(n), ecu), ecu).toThrow();
    }
  });

  it("names the copy", () => {
    expect(correctedName("a.b.bin")).toBe("a.b_corrected.bin");
    expect(correctedName("dump")).toBe("dump_corrected.bin");
  });

  // Real files never go in the repo: this runs only against the developer's own folder of stock images.
  const dir = process.env.CHECKSUM_IMAGES;
  it.skipIf(!dir || !existsSync(dir))("corrects edited real files back to the original", () => {
    let n = 0;
    for (const f of readdirSync(dir!, { recursive: true }) as string[]) {
      if (!/\.bin$/i.test(f)) continue;
      const stock = new Uint8Array(readFileSync(join(dir!, f)));
      let r;
      try { r = inspectChecksums(stock); } catch (e) { console.log(f, (e as Error).message); continue; }
      if (!r.allOk) { console.log("not stock:", f, r.ecu); expect(inspectChecksums(correctChecksums(stock)).allOk).toBe(true); continue; }
      const broken = stock.slice();
      // Break every stored checksum by changing a covered byte, then undo the byte after correcting.
      for (const row of r.rows) broken[row.ranges[0].start + 0x20] ^= 0x55;
      const fixed = correctChecksums(broken, r.ecu.replace(" CSL", "") as ChecksumEcu);
      expect(inspectChecksums(fixed).allOk, f).toBe(true);
      for (const row of r.rows) fixed[row.ranges[0].start + 0x20] ^= 0x55;
      expect(Buffer.compare(Buffer.from(correctChecksums(fixed)), Buffer.from(stock)), f).toBe(0);
      n++;
    }
    console.log("round-tripped", n);
    expect(n).toBeGreaterThan(0);
  }, 300_000);
});
