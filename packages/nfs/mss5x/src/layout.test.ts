import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePaDa } from '@emdzej/probe-nfs-flash-data';
import {
  ds2Address,
  splitDs2Address,
  variantFromReference,
  writableWindows,
  bmwWriteOrder,
  type Mss5xVariant,
} from './layout.js';

describe('ds2Address', () => {
  it('puts processor and block in the top nibble', () => {
    expect(ds2Address('master', 'program', 0)).toBe(0x500000);
    expect(ds2Address('slave', 'program', 0)).toBe(0xd00000);
    expect(ds2Address('master', 'data', 0x3fef)).toBe(0x203fef);
    expect(ds2Address('slave', 'data', 0x4000)).toBe(0xa04000);
  });

  it('round-trips through splitDs2Address', () => {
    expect(splitDs2Address(0xd2ffef)).toEqual({ cpu: 'slave', block: 'program', offset: 0x2ffef });
    expect(splitDs2Address(0x100000)).toBeNull();
  });

  it('rejects offsets wider than 20 bits', () => {
    expect(() => ds2Address('master', 'data', 0x100000)).toThrow(RangeError);
  });
});

describe('writableWindows', () => {
  it('covers whole blocks (BMW writes the last 16 bytes as a type 0x10 record)', () => {
    expect(writableWindows('MSS54', 'program', 'master').map((w) => [w.start, w.end])).toEqual([
      [0x500000, 0x50ffff],
      [0x510000, 0x51ffff],
      [0x520000, 0x52ffff],
    ]);
    expect(writableWindows('MSS54HP', 'data', 'slave').map((w) => [w.start, w.end])).toEqual([
      [0xa00000, 0xa03fff],
      [0xa04000, 0xa07fff],
    ]);
  });

  it('gives MSS54HP a fourth program block', () => {
    expect(writableWindows('MSS54HP', 'program', 'slave')).toHaveLength(4);
    expect(writableWindows('MSS52', 'program', 'slave')).toHaveLength(3);
  });

  it('can limit MSS54HP to one data block', () => {
    expect(writableWindows('MSS54HP', 'data', 'master', 1)).toHaveLength(1);
  });
});

describe('bmwWriteOrder', () => {
  it('writes slave first, and HP data upper half first', () => {
    expect(bmwWriteOrder('MSS54', 'program').map((w) => w.start)).toEqual([
      0xd00000, 0xd10000, 0xd20000, 0x500000, 0x510000, 0x520000,
    ]);
    expect(bmwWriteOrder('MSS54HP', 'data').map((w) => w.start)).toEqual([0xa04000, 0xa00000, 0x204000, 0x200000]);
    expect(bmwWriteOrder('MSS54HP', 'data', 1).map((w) => w.start)).toEqual([0xa00000, 0x200000]);
  });
});

describe('variantFromReference', () => {
  it.each([
    ['211321000203', 'MSS52', false],
    ['211322000701', 'MSS54', false],
    ['211323001101', 'MSS54HP', false],
    ['211325000101', 'MSS54HP', true],
  ])('%s → %s', (ref, variant, csl) => {
    expect(variantFromReference(ref)).toEqual({ variant, csl });
  });

  it('returns null for other DMEs', () => {
    expect(variantFromReference('111430')).toBeNull();
  });
});

/**
 * Checks the layout against BMW's own WinKFP files. Not run by default: point MSS5X_DATA_DIR at a WinKFP
 * data folder (the one holding MSS54/ and MDS52/).
 */
const dataDir = process.env.MSS5X_DATA_DIR;
describe.skipIf(!dataDir)('BMW WinKFP files', () => {
  const files = dataDir
    ? ['MSS54', 'MDS52'].flatMap((d) =>
        readdirSync(join(dataDir, d))
          .filter((f) => /\.0(PA|DA)$/i.test(f))
          .map((f) => join(dataDir, d, f)),
      )
    : [];

  it('finds files', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('every record lies in a writable window, slave first', () => {
    for (const path of files) {
      const parsed = parsePaDa(readFileSync(path));
      const ref = parsed.metadata.fields['ZL_REFERENZ'] ?? '';
      const detected = variantFromReference(ref);
      expect(detected, `${path}: ${ref}`).not.toBeNull();
      const variant = detected!.variant as Mss5xVariant;
      const block = /\.0PA$/i.test(path) ? 'program' : 'data';
      const windows = (['slave', 'master'] as const).flatMap((cpu) => writableWindows(variant, block, cpu));
      const data = parsed.records.filter((r) => r.type === 0x00 && r.data.length > 0);
      for (const r of data) {
        const end = r.address + r.data.length - 1;
        expect(
          windows.some((w) => r.address >= w.start && end <= w.end),
          `${path}: 0x${r.address.toString(16)}-0x${end.toString(16)}`,
        ).toBe(true);
      }
      // Blocks appear in exactly bmwWriteOrder, so its first start is the file's first record (the erase address).
      const size = block === 'program' ? 0x10000 : 0x4000;
      const seen: number[] = [];
      for (const r of data) {
        const b = r.address - (r.address % size);
        if (seen[seen.length - 1] !== b) seen.push(b);
      }
      const order = bmwWriteOrder(variant, block, block === 'data' ? seen.length / 2 : undefined).map((w) => w.start);
      expect(seen, path).toEqual(order);
    }
  });
});
