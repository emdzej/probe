import { describe, expect, it } from 'vitest';
import {
  bms46FullImageProblem,
  bms46Mismatch,
  bms46ProgramId,
  crc16Arc,
  isBms46Image,
  isSwappedBms46Image,
  prepareBms46,
  verifyBms46,
} from './bms46-image.js';
import { fakeBms46 } from './bms46-image.test-util.js';

const swap = (b: Uint8Array) => b.map((_, i) => b[i ^ 1]);

describe('BMS46 images', () => {
  it('uses CRC-16/ARC', () => {
    expect(crc16Arc(new TextEncoder().encode('123456789'))).toBe(0xbb3d);
  });

  it('recognises full, partial and byte-swapped images', () => {
    const full = fakeBms46();
    const partial = full.slice(0x8010, 0x10010);
    expect(isBms46Image(full) && isBms46Image(partial)).toBe(true);
    expect(isSwappedBms46Image(swap(full)) && isSwappedBms46Image(swap(partial))).toBe(true);
    expect(isBms46Image(new Uint8Array(0x40000))).toBe(false); // e.g. a TV module image
    expect(() => verifyBms46(swap(full))).toThrow(/byte-swapped/);
    expect(verifyBms46(full)).toMatchObject({ allValid: true, layout: 'full', progIdent: '01119700F000' });
    expect(verifyBms46(partial)).toMatchObject({ allValid: true, layout: 'partial', progIdent: null });
  });

  it('corrects an edited calibration and program', () => {
    const b = fakeBms46();
    b[0x9000] ^= 1;
    b[0x20000] ^= 1;
    expect(verifyBms46(b).results.map((r) => r.match)).toEqual([false, false]);
    expect(prepareBms46(b)).toMatchObject({ rewritten: true, after: { allValid: true } });
    expect(prepareBms46(b).rewritten).toBe(false);
  });

  it('refuses a calibration and program that do not belong together', () => {
    const b = fakeBms46();
    expect(bms46FullImageProblem(b)).toBeNull();
    expect(bms46FullImageProblem(fakeBms46('EF00T00X', 'F000'))).toMatch(/different software versions/);
    const other = bms46ProgramId(b);
    other.kennung[3] ^= 1;
    expect(bms46Mismatch(b, other)).toMatch(/different version texts/);
    b[0x3fffd] = 0;
    expect(bms46FullImageProblem(b)).toMatch(/not marked valid/);
  });
});
