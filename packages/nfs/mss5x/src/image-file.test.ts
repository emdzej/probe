import { describe, expect, it } from 'vitest';
import { BOOT_FLASH_TABLE_OFFSET } from './checksum.js';
import { correctMss5xFile, detectMss5xFile, mss5xFileChecksums } from './image-file.js';
import type { Mss5xVariant } from './layout.js';

const be = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const noise = (n: number) => new Uint8Array(n).map((_, i) => (i * 31 + (i >> 8) + 7) & 0xff);
const ref = (b: Uint8Array, at: number, s: string) => b.set(new TextEncoder().encode(s), at);

function full(variant: Mss5xVariant, reference: string): Uint8Array {
  const half = variant === 'MSS54HP' ? 0x80000 : 0x40000;
  const b = noise(2 * half);
  for (const [cpu, pointer] of [[0, 0x10224], [1, 0x10288]] as const) {
    const base = cpu * half;
    b.set([...be(0x10000), ...be(half), ...be(pointer)], base + BOOT_FLASH_TABLE_OFFSET[variant]);
    b.set(be(0x3b000), base + pointer);
  }
  ref(b, 0x8000 + 0x3fb8, reference);
  return b;
}
function data(size: number, reference: string, masterFirst = false): Uint8Array {
  const b = noise(size);
  ref(b, (masterFirst ? 0 : size / 2) + 0x3fb8, reference);
  return b;
}
/** Files are made with wrong checksums; correcting must fix them all and touch only the checksum words. */
function corrects(bytes: Uint8Array, forced?: Mss5xVariant): number {
  const info = detectMss5xFile(bytes, forced)!;
  const before = mss5xFileChecksums(info, bytes);
  const words = new Set(before.flatMap((c) => [c.offset, c.offset + 1]));
  const out = correctMss5xFile(info, bytes);
  expect(before.every((c) => c.ok)).toBe(false);
  expect(mss5xFileChecksums(info, out).every((c) => c.ok)).toBe(true);
  expect(out.every((v, i) => v === bytes[i] || words.has(i))).toBe(true);
  return before.length;
}

describe('MSS5x files without a DME', () => {
  it.each([
    ['MSS52', '211321000101', false],
    ['MSS54', '211322000101', false],
    ['MSS54HP', '211323000101', false],
    ['MSS54HP', '211325000101', true],
  ] as const)('recognises and corrects a full %s image (%s)', (variant, reference, csl) => {
    const b = full(variant, reference);
    expect(detectMss5xFile(b)).toEqual({ variant, csl, reference, kind: 'full' });
    expect(corrects(b)).toBe(6);
  });

  it('recognises and corrects calibration files, either processor first', () => {
    for (const first of [false, true]) {
      const small = data(0x8000, '211321000101', first);
      expect(detectMss5xFile(small)).toMatchObject({ variant: 'MSS52', kind: 'data' });
      expect(corrects(small)).toBe(2);
      const master = mss5xFileChecksums(detectMss5xFile(small)!, small).find((c) => c.cpu === 'master')!;
      expect(master.offset).toBe((first ? 0 : 0x4000) + 0x3ffc);
      expect(corrects(data(0x10000, '211323000101', first))).toBe(2);
    }
  });

  it('recognises and corrects a program file', () => {
    const b = noise(0x60000);
    b.set(be(0x3b000), 0x224);
    b.set(be(0x3b000), 0x30000 + 0x288);
    expect(detectMss5xFile(b)).toMatchObject({ kind: 'program', reference: null });
    ref(b, 0x20000, '211322000101');
    expect(detectMss5xFile(b)).toMatchObject({ variant: 'MSS54', reference: '211322000101' });
    expect(corrects(b)).toBe(2);
  });

  it("isn't fooled by other files of the same sizes", () => {
    for (const n of [0x8000, 0x10000, 0x40000, 0x60000, 0x80000, 0x100000]) {
      expect(detectMss5xFile(noise(n))).toBeNull();
      expect(detectMss5xFile(new Uint8Array(n).fill(0xff))).toBeNull();
    }
    expect(detectMss5xFile(data(0x10000, '211322000101'))).toBeNull(); // MSS54 data is 32 KB
  });

  it('takes the variant the user names, when the size fits', () => {
    const b = noise(0x8000); // no reference: not recognised
    expect(detectMss5xFile(b, 'MSS54')).toMatchObject({ variant: 'MSS54', kind: 'data', reference: null });
    expect(corrects(b, 'MSS54')).toBe(2);
    expect(detectMss5xFile(b.subarray(0, 0x4000), 'MSS54')).toBeNull();
    const junk = noise(0x80000);
    expect(() => mss5xFileChecksums(detectMss5xFile(junk, 'MSS54')!, junk)).toThrow();
  });
});
