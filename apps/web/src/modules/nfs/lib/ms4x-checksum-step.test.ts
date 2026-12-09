import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { verifyMs4xChecksums } from "@emdzej/probe-nfs-flash-data";
import { correctChecksumsForWrite, ms4xChecksumStatus } from "./ms4x-checksum-step";

describe("ms4xChecksumStatus", () => {
  it("is null for no image and for sizes that aren't MS42/MS43", () => {
    expect(ms4xChecksumStatus(null)).toBeNull();
    expect(ms4xChecksumStatus(new Uint8Array(0x40000))).toBeNull(); // TV module
    expect(ms4xChecksumStatus(new Uint8Array(1234))).toBeNull();
  });

  it("is null for a blank 512 KB image (no MS42/MS43 marker)", () => {
    expect(ms4xChecksumStatus(new Uint8Array(0x80000).fill(0xff))).toBeNull();
  });
});

describe("correctChecksumsForWrite", () => {
  it("throws on an image that isn't MS42/MS43, so the write is refused", () => {
    expect(() => correctChecksumsForWrite(new Uint8Array(0x80000).fill(0xff))).toThrow();
  });

  // Real firmware never goes in the repo: this runs only against the developer's own copy.
  const image = process.env.MS43_IMAGE;
  it.skipIf(!image)("corrects an edited MS43 calibration and leaves a valid image alone", () => {
    const stock = new Uint8Array(readFileSync(image!));
    expect(correctChecksumsForWrite(stock.slice())).toMatch(/already correct/);

    const edited = stock.slice();
    edited[0x7b620] = (edited[0x7b620] + 1) & 0xff; // a calibration byte
    const status = ms4xChecksumStatus(edited);
    expect(status && "report" in status && status.report.allValid).toBe(false);
    expect(correctChecksumsForWrite(edited)).toMatch(/MS43 checksums corrected: Calibration /);
    expect(verifyMs4xChecksums(edited).allValid).toBe(true);
  });
});
