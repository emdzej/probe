import { describe, it, expect } from 'vitest';
import {
  findByIdentKey,
  getProfile,
  pickRegions,
  totalBytesForMode,
  ALL_PROFILES,
  ALL_VARIANTS,
  swapBytes16,
  supportedBauds,
} from './ecu-tables.js';

describe('ECU tables', () => {
  it('looks up MS42 by its 6-char dispatch key', () => {
    expect(findByIdentKey('111011')?.variant).toBe('MS42');
  });

  it('looks up MS43 by its 6-char dispatch key', () => {
    expect(findByIdentKey('111430')?.variant).toBe('MS43');
  });

  it('looks up GS20 by its 6-char dispatch key', () => {
    expect(findByIdentKey('G2210_')?.variant).toBe('GS20');
  });

  it('returns null on an unknown dispatch key', () => {
    expect(findByIdentKey('XXXXXX')).toBeNull();
  });

  it('full mode covers more bytes than calibration on MS42', () => {
    const p = getProfile('MS42');
    expect(totalBytesForMode(p, 'full')).toBeGreaterThan(totalBytesForMode(p, 'calibration'));
  });

  it('full mode covers more bytes than calibration on MS43', () => {
    const p = getProfile('MS43');
    expect(totalBytesForMode(p, 'full')).toBeGreaterThan(totalBytesForMode(p, 'calibration'));
  });

  it('all writable profiles have a separately verified calibration mode', () => {
    for (const p of ALL_PROFILES.filter((x) => !x.readOnly)) {
      expect(p.calibrationVerified, `${p.variant} calibrationVerified`).toBe(true);
    }
  });

  it('GS20 calibration covers only the 64 KB program block at ECU 0x90000', () => {
    const p = getProfile('GS20');
    expect(totalBytesForMode(p, 'calibration')).toBe(0x10000);
    expect(p.calibrationRegions).toHaveLength(1);
    expect(p.calibrationRegions[0].start).toBe(0x90000);
    expect(p.calibrationRegions[0].end).toBe(0x9ffff);
  });

  it('GS20 full mode covers 320 KB across two regions (0x90000+0xA0000)', () => {
    const p = getProfile('GS20');
    expect(totalBytesForMode(p, 'full')).toBe(0x10000 + 0x40000);
    expect(p.fullRegions).toHaveLength(2);
  });

  it('GS20 BIN size is 512 KB (matches MS-class)', () => {
    expect(getProfile('GS20').binSize).toBe(0x80000);
  });


  it('regions never start before binOffset 0', () => {
    for (const p of ALL_PROFILES) {
      for (const mode of ['full', 'calibration'] as const) {
        for (const r of pickRegions(p, mode)) {
          expect(r.binOffset).toBeGreaterThanOrEqual(0);
          expect(r.end).toBeGreaterThanOrEqual(r.start);
        }
      }
    }
  });

  it('MS43 has the +0x80000 ECU/BIN shift on the program region', () => {
    const p = getProfile('MS43');
    const r = p.fullRegions.find((r) => r.start === 0x90000);
    expect(r).toBeDefined();
    expect(r!.binOffset).toBe(0x10000);
    expect(r!.start - r!.binOffset).toBe(0x80000);
  });

  it('GS20 ds2 address is 0x32; MS42/MS43 are 0x12', () => {
    expect(getProfile('GS20').ds2Addr).toBe(0x32);
    expect(getProfile('MS42').ds2Addr).toBe(0x12);
    expect(getProfile('MS43').ds2Addr).toBe(0x12);
  });

  describe('BMS46', () => {
    const p = getProfile('BMS46');

    it('never writes the boot sector, the 0x4000-0x7FFF data or what the boot loader restores itself', () => {
      for (const mode of ['full', 'calibration'] as const) {
        for (const r of pickRegions(p, mode)) {
          expect(r.start).toBeGreaterThanOrEqual(0x8010);
          expect(r.binOffset).toBe(r.start);
          expect((r.end - r.start + 1) % 2).toBe(0);
          for (const [from, to] of [[0x14454, 0x144cf], [0x3fd20, 0x3fff3]]) {
            expect(r.end < from || r.start > to).toBe(true);
          }
        }
      }
    });

    it('writes the program under one erase, its valid marker last, then the calibration', () => {
      const r = pickRegions(p, 'full');
      expect(r.map((x) => x.eraseAddr ?? x.start)).toEqual([0x10000, 0x10000, 0x10000, 0x8010]);
      expect(r[2].end).toBe(0x3ffff);
      expect(r[3]).toEqual(pickRegions(p, 'calibration')[0]);
    });

    it('reads 256 KB, or the 32 KB partial, in the 96-byte blocks the ECU allows', () => {
      expect(totalBytesForMode(p, 'full', 'read')).toBe(0x40000);
      expect(totalBytesForMode(p, 'calibration', 'read')).toBe(0x8000);
      expect(p.readBlockSize).toBe(96);
      expect(p.readSegment).toBe(0x0f);
      expect(supportedBauds(p)).not.toContain(62500);
    });
  });

  it('swapBytes16 swaps 16-bit words and is self-inverse', () => {
    const src = new Uint8Array([1, 2, 3, 4, 5]);
    const swapped = swapBytes16(src);
    expect([...swapped]).toEqual([2, 1, 4, 3, 5]);
    expect([...swapBytes16(swapped)]).toEqual([...src]);
    expect([...src]).toEqual([1, 2, 3, 4, 5]); // input untouched
  });
});
