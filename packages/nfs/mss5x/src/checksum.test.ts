import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BOOT_FLASH_TABLE_OFFSET,
  checkDataCrcs,
  correctDataCrc,
  correctProgramChecksum,
  crc16Arc,
  masterProgramChecksum,
  blockProgramChecksum,
  correctBlockProgramChecksum,
  bootChecksum,
  cvn,
  dataCrc,
  normaliseDataBlock,
  programChecksum,
  storedDataCrc,
} from './checksum.js';
import { analyseFullImage, backupKind, isFullImage, splitDataBackup, writeSetFromBmwFile } from './flash.js';
import { variantFromReference } from './layout.js';

describe('crc16Arc', () => {
  it('matches the CRC-16/ARC check value', () => {
    expect(crc16Arc(new TextEncoder().encode('123456789'))).toBe(0xbb3d);
  });
  it('continues from a previous value', () => {
    const a = new TextEncoder().encode('12345');
    const b = new TextEncoder().encode('6789');
    expect(crc16Arc(b, crc16Arc(a))).toBe(0xbb3d);
  });
});

describe('dataCrc', () => {
  it('covers the block up to the CRC word, not the word itself', () => {
    const block = new Uint8Array(0x4000).map((_, i) => i & 0xff);
    const word = block.slice();
    word[0x3ffc] ^= 0xff;
    word[0x3fff] ^= 0xff;
    expect(dataCrc(word)).toBe(dataCrc(block));
    const before = block.slice();
    before[0x3ffb] ^= 1;
    expect(dataCrc(before)).not.toBe(dataCrc(block));
    expect(normaliseDataBlock(block.slice(0, 0x3ff0)).subarray(0x3ff0).every((b) => b === 0xff)).toBe(true);
  });

  it('corrects the word', () => {
    const block = new Uint8Array(0x8000).map((_, i) => (i * 5) & 0xff);
    const fixed = correctDataCrc(block);
    expect(checkDataCrcs({ master: fixed, slave: fixed }).every((c) => c.ok)).toBe(true);
  });

  it('covers the upper half first on 32 KB blocks', () => {
    const block = new Uint8Array(0x8000).map((_, i) => (i * 7) & 0xff);
    const changedUpper = block.slice();
    changedUpper[0x4100] ^= 1;
    expect(dataCrc(changedUpper)).not.toBe(dataCrc(block));
    const changedUpperEnd = block.slice();
    changedUpperEnd[0x7ff8] ^= 1;
    expect(dataCrc(changedUpperEnd)).not.toBe(dataCrc(block));
  });

  it('reads and checks the stored word', () => {
    const block = new Uint8Array(0x4000).fill(0x11);
    const crc = dataCrc(block);
    block[0x3ffc] = crc >> 8;
    block[0x3ffd] = crc & 0xff;
    expect(storedDataCrc(block)).toBe(crc);
    expect(checkDataCrcs({ master: block, slave: block }).every((c) => c.ok)).toBe(true);
    block[0x100] ^= 0xff;
    expect(checkDataCrcs({ master: block, slave: block })[0]!.ok).toBe(false);
  });

  it('builds the CVN', () => {
    expect([...cvn(0x1234, 0xabcd)]).toEqual([0x12 ^ 0x35, 0xcd ^ 0x34, 0xab ^ 0x35, 0x34 ^ 0x32]);
  });
});

/** Not run by default: MSS5X_DATA_DIR = a WinKFP data folder (with MSS54/ and MDS52/). */
const dataDir = process.env.MSS5X_DATA_DIR;
describe.skipIf(!dataDir)('BMW data files', () => {
  it('reproduces every listed CVN from the two data CRCs', () => {
    let checked = 0;
    for (const d of ['MSS54', 'MDS52']) {
      for (const f of readdirSync(join(dataDir!, d)).filter((x) => /\.0DA$/i.test(x))) {
        const text = readFileSync(join(dataDir!, d, f), 'latin1');
        const m = /^;?\$CARB_MODE_9_CVN\s+([0-9A-F]{8})/im.exec(text);
        if (!m) continue;
        const set = writeSetFromBmwFile(text);
        const block = (cpu: number) => {
          const out = new Uint8Array(set.dataBlocks * 0x4000).fill(0xff);
          for (const s of set.segments) if (((s.address >> 23) & 1) === cpu) out.set(s.data, s.address & 0xfffff);
          return out;
        };
        const got = cvn(dataCrc(block(0)), dataCrc(block(1)));
        const hex = [...got].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
        expect(hex, `${d}/${f}`).toBe(m[1]!.toUpperCase());
        checked++;
      }
    }
    expect(checked).toBe(90);
  });
});

describe('programChecksum', () => {
  /** A synthetic whole-flash image with a boot flash table and a checksum word. */
  function image(variant: 'MSS54' | 'MSS54HP') {
    const len = variant === 'MSS54HP' ? 0x80000 : 0x40000;
    const img = new Uint8Array(len).map((_, i) => (i * 31 + 7) & 0xff);
    const t = BOOT_FLASH_TABLE_OFFSET[variant];
    const put32 = (at: number, v: number) => img.set([v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff], at);
    put32(t, 0x10000);
    put32(t + 4, len);
    put32(t + 8, 0x10224);
    put32(0x10224, 0x3bd48);
    return img;
  }

  it('reads the window from the boot flash table and corrects the word', () => {
    for (const v of ['MSS54', 'MSS54HP'] as const) {
      const img = image(v);
      const before = programChecksum(v, img);
      expect(before).toMatchObject({ begin: 0x10000, offset: 0x3bd48 });
      const fixed = correctProgramChecksum(v, img);
      expect(programChecksum(v, fixed).ok).toBe(true);
      expect(fixed.length).toBe(img.length);
    }
  });

  it('covers bytes up to the word, not after it', () => {
    const img = correctProgramChecksum('MSS54', image('MSS54'));
    const after = img.slice();
    after[0x3bd50] ^= 1;
    expect(programChecksum('MSS54', after).ok).toBe(true);
    const before = img.slice();
    before[0x20000] ^= 1;
    expect(programChecksum('MSS54', before).ok).toBe(false);
  });

  it('rejects an odd checksum address, as the boot does', () => {
    const img = image('MSS54');
    img.set([0, 3, 0xb0, 0x01], 0x10224);
    expect(() => programChecksum('MSS54', img)).toThrow(/odd/);
  });

  it('corrects a program from its blocks alone, either processor', () => {
    const prog = new Uint8Array(0x30000).map((_, i) => (i * 13) & 0xff);
    prog.set([0, 3, 0xb0, 0x00], 0x288);
    const fixed = correctBlockProgramChecksum('slave', prog);
    expect(blockProgramChecksum('slave', fixed)).toMatchObject({ offset: 0x3b000, ok: true });
  });

  it('checks the boot sector word of each processor', () => {
    const img = new Uint8Array(0x40000).map((_, i) => (i * 3) & 0xff);
    const c = crc16Arc(img.subarray(0, 0x3fe2));
    img.set([c >> 8, c & 0xff], 0x3fe2);
    expect(bootChecksum('slave', img).ok).toBe(true);
    expect(bootChecksum('master', img).offset).toBe(0x3ffe);
  });

  it('builds the program CVN with the "MS_S" mask', () => {
    expect([...cvn(0x1234, 0xabcd, 'program')]).toEqual([0x12 ^ 0x4d, 0xcd ^ 0x53, 0xab ^ 0x5f, 0x34 ^ 0x53]);
  });

  it('refuses an image without a boot flash table', () => {
    expect(() => programChecksum('MSS54', new Uint8Array(0x40000).fill(0xff))).toThrow(/implausible/);
  });
});

describe.skipIf(!dataDir)('BMW program file 7831122E (MSS52) through the boot-table model', () => {
  it('reproduces BMW’s stored checksum with BEGIN 0x10000, as real full reads hold', () => {
    const path = join(dataDir!, 'MDS52', readdirSync(join(dataDir!, 'MDS52')).find((f) => /^7831122E\.0PA$/i.test(f))!);
    const set = writeSetFromBmwFile(readFileSync(path, 'latin1'));
    const img = new Uint8Array(0x40000).fill(0xff);
    for (const s of set.segments) if (!(s.address & 0x800000)) img.set(s.data, 0x10000 + (s.address & 0xfffff));
    const t = BOOT_FLASH_TABLE_OFFSET.MSS52;
    img.set([0, 1, 0x00, 0x00, 0, 4, 0, 0, 0, 1, 0x02, 0x24], t); // synthetic boot table: 0x10000, 0x40000, 0x10224
    const c = programChecksum('MSS52', img);
    expect(c.offset).toBe(0x3b140);
    expect(c.ok).toBe(true);
  });
});

describe.skipIf(!dataDir)('BMW program files: master checksum from the blocks alone', () => {
  it('reproduces both processors’ stored words on every .0PA (block-end records included)', () => {
    let n = 0;
    for (const d of ['MSS54', 'MDS52']) {
      for (const f of readdirSync(join(dataDir!, d)).filter((x) => /\.0PA$/i.test(x))) {
        const set = writeSetFromBmwFile(readFileSync(join(dataDir!, d, f), 'latin1'));
        for (const cpu of ['master', 'slave'] as const) {
          const program = new Uint8Array(0x70000).fill(0xff);
          for (const s of set.segments) if (!!(s.address & 0x800000) === (cpu === 'slave')) program.set(s.data, s.address & 0xfffff);
          expect(blockProgramChecksum(cpu, program).ok, `${d}/${f} ${cpu}`).toBe(true);
        }
        n++;
      }
    }
    expect(n).toBe(14);
  });
});

/**
 * Full reads and partials others have published (e.g. github.com/saildot4k/MSS54-XDFs, "Unmodified BIN Dumps").
 * Not run by default: MSS5X_DUMPS_DIR = a folder holding them; file names must contain the 2113xx reference.
 */
const dumpsDir = process.env.MSS5X_DUMPS_DIR;
describe.skipIf(!dumpsDir)('published MSS54 dumps', () => {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : /\.bin$/i.test(e.name) ? [join(d, e.name)] : [],
    );
  const files = dumpsDir ? walk(dumpsDir) : [];
  const variantOf = (name: string) => variantFromReference(/2113(2[1235])/.exec(name)?.[0] ?? '');

  it('full reads: both processors’ program and data checksums verify (modified conversions excepted)', () => {
    let full = 0;
    for (const p of files) {
      const v = variantOf(p);
      const b = new Uint8Array(readFileSync(p));
      if (!v || !isFullImage(v.variant, b.length)) continue;
      const a = analyseFullImage(v.variant, b);
      expect(a.program.every((x) => x.checksum?.begin === 0x10000), p).toBe(true);
      if (/PAFFY|Modified|1501JD34/i.test(basename(p))) continue; // known edited files
      expect(a.program.every((x) => x.checksum?.ok), p).toBe(true);
      expect(a.data.every((x) => x.ok), p).toBe(true);
      expect(a.boot.every((x) => x.ok), p).toBe(true);
      // the boot table's program pointer and the program's own pointer table agree
      const half = b.length / 2;
      for (const [i, cpu] of (['master', 'slave'] as const).entries()) {
        const blocks = b.subarray(i * half + 0x10000, (i + 1) * half);
        expect(blockProgramChecksum(cpu, blocks).offset, `${p} ${cpu}`).toBe(a.program[i]!.checksum!.offset);
      }
      full++;
    }
    expect(full).toBeGreaterThanOrEqual(12);
  });

  it('partials: slave first, the master found by its DIF, data CRCs verify', () => {
    let parts = 0;
    for (const p of files) {
      const v = variantOf(p);
      const b = new Uint8Array(readFileSync(p));
      if (!v || !backupKind(v.variant, b.length) || backupKind(v.variant, b.length)!.kind !== 'data') continue;
      const d = splitDataBackup(b);
      expect(d.slave, p).toBe(d.slave);
      expect(d.reference?.slice(0, 6), p).toBe(/2113\d\d/.exec(p)![0]);
      expect(b.subarray(0, b.length / 2), p).toEqual(d.slave);
      if (/HP to CSL/i.test(p)) continue; // conversions with edited data
      const c = checkDataCrcs(d);
      if (c.every((x) => x.stored === null)) continue; // a file saved without its block-end records (no CRC word)
      expect(c.every((x) => x.ok), p).toBe(true);
      parts++;
    }
    expect(parts).toBeGreaterThan(50);
  });
});
