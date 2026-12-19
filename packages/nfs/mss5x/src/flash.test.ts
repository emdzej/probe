import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chunkSize,
  readMss5xBlocks,
  readMss5xFull,
  analyseFullImage,
  writeSetFromFullImage,
  writeMss5x,
  writeSetFromBmwFile,
  writeSetFromImages,
  writeSetFromBackup,
  backupFile,
  programBackupChecksums,
  correctProgramBackup,
  backupKind,
  type Mss5xWriteSet,
} from './flash.js';
import { bmwWriteOrder, type Mss5xVariant } from './layout.js';
import { MockMss5x } from './mock-ecu.js';
import { BOOT_FLASH_TABLE_OFFSET, correctDataCrc, correctProgramChecksum } from './checksum.js';
import { Mss5xLink } from './protocol.js';

/**
 * A synthetic BMW-style Intel HEX file: header comments, 16-byte records in BMW order, the last record of every
 * block as type 0x10, a correct data CRC per processor, made-up data.
 */
function synthFile(variant: Mss5xVariant, reference: string, kind: 'program' | 'data', dataBlocks?: number): string {
  const lines = [`;;ZL_System:        ${variant}`, `;;ZL_REFERENZ:      ${reference}`];
  const size = kind === 'program' ? 0x10000 : 0x4000;
  const order = bmwWriteOrder(variant, kind, dataBlocks);
  const images: Record<string, Uint8Array> = {};
  for (const cpu of ['master', 'slave']) {
    const n = order.filter((w) => w.cpu === cpu).length;
    const img = new Uint8Array(n * size).map((_, i) => ((i + (cpu === 'slave' ? 3 : 0)) * 7) & 0xff);
    images[cpu] = kind === 'data' ? correctDataCrc(img) : img;
  }
  let upper = -1;
  for (const w of order) {
    for (let a = w.start; a <= w.end; a += 16) {
      if (a >>> 16 !== upper) {
        upper = a >>> 16;
        lines.push(rec(0x04, 0, [upper >> 8, upper & 0xff]));
      }
      const off = w.index * size + (a - w.start);
      lines.push(rec(a + 16 > w.end ? 0x10 : 0x00, a & 0xffff, [...images[w.cpu]!.subarray(off, off + 16)]));
    }
  }
  lines.push(':00000010F0', ':00000001FF');
  return lines.join('\n');
}

function rec(type: number, addr: number, data: number[]): string {
  const bytes = [data.length, addr >> 8, addr & 0xff, type, ...data];
  const sum = (0x100 - (bytes.reduce((a, b) => a + b, 0) & 0xff)) & 0xff;
  return ':' + [...bytes, sum].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
}

function ecu(variant: Mss5xVariant, reference: string, dataBlocks?: number) {
  const m = new MockMss5x({ variant, reference, dataBlocks, eraseBusy: 1 });
  return { m, link: new Mss5xLink(m, { busyDelayMs: 0 }) };
}

function expectFlashHolds(m: MockMss5x, set: Mss5xWriteSet) {
  for (const s of set.segments) {
    const cpu = s.address & 0x800000 ? 'slave' : 'master';
    const mem = m.flash[cpu][set.kind];
    const off = s.address & 0xfffff;
    expect(mem.subarray(off, off + s.data.length)).toEqual(s.data);
  }
}

describe('writeSetFromBmwFile', () => {
  it('reads variant, kind and order from a BMW-style file', () => {
    const set = writeSetFromBmwFile(synthFile('MSS54HP', '211325000101', 'data'));
    expect(set).toMatchObject({ variant: 'MSS54HP', csl: true, kind: 'data', dataBlocks: 2 });
    expect(set.segments.map((s) => s.address)).toEqual([0xa04000, 0xa00000, 0x204000, 0x200000]);
    expect(set.segments[0]!.data.length).toBe(0x4000);
  });

  it('rejects other DMEs and records outside the blocks', () => {
    expect(() => writeSetFromBmwFile(synthFile('MSS54', '111430000000', 'data'))).toThrow(/not an MSS/);
    const bad = [';;ZL_REFERENZ: 211322000701', rec(0x04, 0, [0x00, 0x50]), rec(0x00, 0xfff8, new Array(16).fill(0)), ':00000001FF'];
    expect(() => writeSetFromBmwFile(bad.join('\n'))).toThrow(/outside/);
  });
});

describe('data guard', () => {
  it('refuses data holding the boot’s reset marker at 0x7FFC', () => {
    const d = new Uint8Array(0x8000).fill(0x11);
    d.set([0x5a, 0xa5, 0x56, 0xc9], 0x7ffc);
    expect(() => writeSetFromImages('MSS54HP', 'data', { master: d, slave: new Uint8Array(0x8000) })).toThrow(/reset/);
  });
});

describe('program backups', () => {
  it('checks and corrects both processors from the pointer tables', () => {
    const half = new Uint8Array(0x30000).map((_, i) => (i * 11) & 0xff);
    half.set([0, 3, 0xa0, 0x00], 0x224);
    half.set([0, 3, 0xa0, 0x00], 0x288);
    const bytes = new Uint8Array([...half, ...half]);
    expect(programBackupChecksums('MSS54', bytes).some((c) => 'ok' in c && !c.ok)).toBe(true);
    const fixed = correctProgramBackup('MSS54', bytes);
    expect(programBackupChecksums('MSS54', fixed).every((c) => 'ok' in c && c.ok)).toBe(true);
  });
});

describe('backupKind', () => {
  it('tells program and data backups apart by size', () => {
    expect(backupKind('MSS54HP', 0x80000)).toEqual({ kind: 'program', dataBlocks: 2 });
    expect(backupKind('MSS54HP', 0x10000)).toEqual({ kind: 'data', dataBlocks: 2 });
    expect(backupKind('MSS54HP', 0x8000)).toEqual({ kind: 'data', dataBlocks: 1 });
    expect(backupKind('MSS54', 0x60000)).toEqual({ kind: 'program', dataBlocks: 1 });
    expect(backupKind('MSS54', 0x10000)).toBeNull();
  });
});

describe('writeMss5x', () => {
  it('runs BMW’s order: end and erase at the first record, writes, end, checksum status', async () => {
    const { m, link } = ecu('MSS54', '211322000701');
    const set = writeSetFromBmwFile(synthFile('MSS54', '211322000701', 'program'));
    const res = await writeMss5x(link, set, { fastBaud: 125000 });
    expect(res).toMatchObject({ variant: 'MSS54', kind: 'program', verified: true, checksumStatus: 0 });
    expect(res.bytesWritten).toBe(6 * 0x10000);
    expectFlashHolds(m, set);

    const ops = m.sent.map((p) =>
      p[0] === 0x07 ? `07${p[1]!.toString(16).padStart(2, '0')}@${((p[2]! << 16) | (p[3]! << 8) | p[4]!).toString(16)}` : p[0]!.toString(16),
    );
    const firstProg = ops.findIndex((o) => o.startsWith('07'));
    expect(ops.slice(firstProg, firstProg + 4)).toEqual(['070f@d00000', '0706@d00000', '0706@d00000', '91']);
    expect(ops.filter((o) => o.startsWith('0706'))).toHaveLength(2); // one erase, answered BUSY once
    expect(ops[ops.indexOf('91') + 1]).toBe('0702@d00000');
    const lastWrite = ops.map((o) => o.startsWith('0702')).lastIndexOf(true);
    expect(ops.slice(lastWrite + 1, lastWrite + 4)).toEqual(['91', '070f@0', 'a']);
    expect(m.baud).toBe(9600);
  });

  it('reports the data CRC the DME stored after a data write', async () => {
    const set = writeSetFromBmwFile(synthFile('MSS54HP', '211323001101', 'data'));
    const good = ecu('MSS54HP', '211323001101');
    const res = await writeMss5x(good.link, set);
    expect(res.dataCrc).toHaveLength(2);
    expect(res.dataCrc!.every((c) => c.ok && c.stored === c.computed)).toBe(true);

    // A data set whose CRC words are wrong is written as given; the read-back shows the mismatch.
    const bad = { ...set, segments: set.segments.map((s) => ({ ...s, data: s.data.map((b) => b ^ 1) })) };
    const m = new MockMss5x({ variant: 'MSS54HP', reference: '211323001101', eraseBusy: 0 });
    const res2 = await writeMss5x(new Mss5xLink(m, { busyDelayMs: 0 }), bad);
    expect(res2.dataCrc!.some((c) => !c.ok)).toBe(true);
  });

  it('waits at least 120 s for the erase, longer when the DME says so', async () => {
    const { m, link } = ecu('MSS54', '211322000701');
    const timeouts: number[] = [];
    const set = m.setSessionTimeout.bind(m);
    m.setSessionTimeout = async (t: number) => {
      timeouts.push(t);
      await set(t);
    };
    await writeMss5x(link, writeSetFromBmwFile(synthFile('MSS54', '211322000701', 'data')), { verify: false });
    expect(timeouts[0]).toBe(120_000); // mock erase duration 0x1E = 30 s → floor
  });

  it('writes whole 16-byte records per telegram under the ECU limit', async () => {
    expect(chunkSize(0x80)).toBe(0x80);
    expect(chunkSize(122)).toBe(112);
    expect(() => chunkSize(10)).toThrow();
    const { m, link } = ecu('MSS54', '211322000701');
    await writeMss5x(link, writeSetFromBmwFile(synthFile('MSS54', '211322000701', 'data')), { verify: false });
    const lens = m.sent.filter((p) => p[0] === 0x07 && p[1] === 0x02).map((p) => p[5]);
    expect(new Set(lens)).toEqual(new Set([0x80]));
  });

  it('refuses a file for another variant or project', async () => {
    const set = writeSetFromBmwFile(synthFile('MSS54HP', '211323001101', 'data'));
    await expect(writeMss5x(ecu('MSS54', '211322000701').link, set)).rejects.toThrow(/DME is MSS54/);
    await expect(writeMss5x(ecu('MSS54HP', '211325000101').link, set)).rejects.toThrow(/CSL/);
  });

  it('round-trips through block images', async () => {
    const { m, link } = ecu('MSS52', '211321000203');
    await writeMss5x(link, writeSetFromBmwFile(synthFile('MSS52', '211321000203', 'data')), { verify: false });
    const back = await readMss5xBlocks(link, 'data');
    expect(back.master.length).toBe(0x4000);
    expect(backupKind('MSS52', backupFile(back).length)).toEqual({ kind: 'data', dataBlocks: 1 });
    const again = writeSetFromBackup('MSS52', backupFile(back));
    expect(again.segments).toEqual(writeSetFromImages('MSS52', 'data', back).segments);
    const m2 = ecu('MSS52', '211321000203');
    await writeMss5x(m2.link, again);
    expect(m2.m.flash).toEqual(m.flash);
  });
});

describe('readMss5xFull (experimental)', () => {
  it('reads both processors through segments 05 / 0C and checks the layout', async () => {
    const { m, link } = ecu('MSS54HP', '211325000101');
    await writeMss5x(link, writeSetFromBmwFile(synthFile('MSS54HP', '211325000101', 'data')), { verify: false });
    const full = await readMss5xFull(link);
    expect(full.master.length).toBe(0x80000);
    expect(full.layout).toEqual({ master: { program: true, data: true }, slave: { program: true, data: true } });
    expect(full.slave).toEqual(m.fullImage('slave'));
    const segs = new Set(m.sent.filter((p) => p[0] === 0x06).map((p) => p[1]));
    expect(segs).toEqual(new Set([0x00, 0x05, 0x0c]));
  });
});

describe('whole-flash images', () => {
  /** A mock DME whose boot sectors carry a flash table as real full reads show: BEGIN 0x10000, MAX end of program area. */
  async function dmeWithBoot(variant: 'MSS54' | 'MSS54HP', reference: string) {
    const { m, link } = ecu(variant, reference);
    await writeMss5x(link, writeSetFromBmwFile(synthFile(variant, reference, 'program')), { verify: false });
    const max = variant === 'MSS54HP' ? 0x80000 : 0x40000;
    const t = BOOT_FLASH_TABLE_OFFSET[variant];
    for (const cpu of ['master', 'slave'] as const) {
      const be = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
      m.boot[cpu].set([...be(0x10000), ...be(max), ...be(0x10224)], t);
      // the pointer at image 0x10224 = program offset 0x224; point the checksum word at image 0x3B000
      m.flash[cpu].program.set(be(0x3b000), 0x224);
      const img = m.fullImage(cpu);
      const fixed = correctProgramChecksum(variant, img);
      m.flash[cpu].program.set(fixed.subarray(0x3b000, 0x3b002), 0x3b000 - 0x10000);
    }
    return { m, link };
  }

  it('reads, analyses, corrects and writes a modified program the reference way', async () => {
    const { m, link } = await dmeWithBoot('MSS54', '211322000701');
    const full = await readMss5xFull(link);
    const bytes = new Uint8Array([...full.master, ...full.slave]);
    expect(analyseFullImage('MSS54', bytes).program.every((p) => p.checksum?.ok)).toBe(true);

    bytes[0x20000] ^= 0x5a; // tune a master byte
    expect(analyseFullImage('MSS54', bytes).program[0]!.checksum!.ok).toBe(false);
    expect(() => writeSetFromFullImage('MSS54', bytes, 'program')).toThrow(/checksum is wrong/);
    const half = bytes.length / 2;
    bytes.set(correctProgramChecksum('MSS54', bytes.subarray(0, half)), 0);

    const set = writeSetFromFullImage('MSS54', bytes, 'program');
    expect(set.segments.map((s) => s.address)).toEqual([0x500000, 0xd00000]);
    expect(set.segments[0]!.data.length).toBe(0x30000);
    const sentBefore = m.log.length;
    await writeMss5x(link, set);
    const erase = m.sent.slice(sentBefore).find((p) => p[0] === 0x07 && p[1] === 0x06)!;
    expect(((erase[2]! << 16) | (erase[3]! << 8) | erase[4]!)).toBe(0xd00000);

    const again = await readMss5xFull(link);
    expect(analyseFullImage('MSS54', new Uint8Array([...again.master, ...again.slave])).program.every((p) => p.checksum?.ok)).toBe(true);
    expect(again.master[0x20000]).toBe(bytes[0x20000]);
  });

  it('writes the data blocks from a whole-flash image BMW’s way', async () => {
    const { link } = await dmeWithBoot('MSS54HP', '211325000101');
    const full = await readMss5xFull(link);
    const set = writeSetFromFullImage('MSS54HP', new Uint8Array([...full.master, ...full.slave]), 'data', { csl: true });
    expect(set.segments.map((s) => s.address)).toEqual([0xa04000, 0xa00000, 0x204000, 0x200000]);
    expect(set.segments.every((s) => s.data.length === 0x4000)).toBe(true);
  });
});

const dataDir = process.env.MSS5X_DATA_DIR;
describe.skipIf(!dataDir)('BMW WinKFP files through the mock', () => {
  it('programs every file byte for byte', { timeout: 600_000 }, async () => {
    const files = ['MSS54', 'MDS52'].flatMap((d) =>
      readdirSync(join(dataDir!, d))
        .filter((f) => /\.0(PA|DA)$/i.test(f))
        .map((f) => join(dataDir!, d, f)),
    );
    for (const path of files) {
      const set = writeSetFromBmwFile(readFileSync(path));
      const { m, link } = ecu(set.variant, set.reference!, set.dataBlocks);
      await writeMss5x(link, set, { verify: false });
      expectFlashHolds(m, set);
      const erase = m.sent.find((p) => p[0] === 0x07 && p[1] === 0x06)!;
      expect(((erase[2]! << 16) | (erase[3]! << 8) | erase[4]!), path).toBe(set.segments[0]!.address);
    }
  });
});
