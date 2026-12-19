/**
 * Checksums of the MSS52 / MSS54 / MSS54HP, as the boot's checksum routine computes them (confirmed from the code
 * of published full reads; see the mss54-wiki "Checksums" page). All are CRC-16/ARC (reflected polynomial 0x8005,
 * start 0, no final XOR), stored big-endian.
 *
 * - Data: over the data sector's upper 16 KB (offset 0x4000-0x7FFF; erased on MSS52 / MSS54, whose data is 16 KB),
 *   then data 0x0000-0x3FFB; stored at data offset 0x3FFC. BMW's data files carry the word in their block-end
 *   (type 0x10) record, so a modified data block must carry the corrected word (`correctDataCrc`).
 * - Program: over CPU 0x10000 up to the checksum word, whose address the program's pointer table holds at program
 *   offset 0x224 (master) or 0x288 (slave).
 * - Boot sector: master over 0x0000-0x3FFD, stored at 0x3FFE; slave over 0x0000-0x3FE1, stored at 0x3FE2.
 *
 * BMW's OBD calibration verification numbers (`$CARB_MODE_9_CVN` in data files) are built from these: see `cvn`.
 */

import { DATA_BLOCK_SIZE } from './layout.js';

/** CRC-16/ARC over `bytes`, continuing from `crc`. */
export function crc16Arc(bytes: Uint8Array, crc = 0): number {
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]!;
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

export const DATA_CRC_OFFSET = 0x3ffc;
const CVN_MASK = [0x35, 0x34, 0x35, 0x32] as const; // "5452"
const PROGRAM_CVN_MASK = [0x4d, 0x53, 0x5f, 0x53] as const; // "MS_S"

/** One processor's data (16 or 32 KB), padded with 0xFF to whole blocks when shorter. */
export function normaliseDataBlock(data: Uint8Array): Uint8Array {
  const blocks = Math.ceil(data.length / DATA_BLOCK_SIZE);
  if (blocks < 1 || blocks > 2) throw new RangeError(`data block must be 16 or 32 KB (got ${data.length} bytes)`);
  if (data.length === blocks * DATA_BLOCK_SIZE) return data;
  const out = new Uint8Array(blocks * DATA_BLOCK_SIZE).fill(0xff);
  out.set(data);
  return out;
}

/** Copy of one processor's data block with the CRC word at 0x3FFC set to the computed value. */
export function correctDataCrc(data: Uint8Array): Uint8Array {
  const out = normaliseDataBlock(data).slice();
  const crc = dataCrc(out);
  out[DATA_CRC_OFFSET] = crc >> 8;
  out[DATA_CRC_OFFSET + 1] = crc & 0xff;
  return out;
}

/** The CRC one processor's data block should carry at 0x3FFC: upper 16 KB (or 16 KB of 0xFF), then 0x0000-0x3FFB. */
export function dataCrc(data: Uint8Array): number {
  const d = normaliseDataBlock(data);
  const upper = d.length === 2 * DATA_BLOCK_SIZE ? d.subarray(DATA_BLOCK_SIZE) : ERASED_16K;
  return crc16Arc(d.subarray(0, DATA_CRC_OFFSET), crc16Arc(upper));
}

const ERASED_16K = new Uint8Array(DATA_BLOCK_SIZE).fill(0xff);

/** The CRC stored at 0x3FFC of a full data block read from the DME (null when it reads FF FF, i.e. unset). */
export function storedDataCrc(block: Uint8Array): number | null {
  if (block.length < DATA_CRC_OFFSET + 2) return null;
  const v = (block[DATA_CRC_OFFSET]! << 8) | block[DATA_CRC_OFFSET + 1]!;
  return v === 0xffff ? null : v;
}

/**
 * OBD mode 9 calibration verification number. `data` (default) from the two data CRCs, XOR "5452": the value BMW's
 * data files list as `$CARB_MODE_9_CVN`. `program` from the two program checksums, XOR "MS_S".
 */
export function cvn(masterCrc: number, slaveCrc: number, kind: 'data' | 'program' = 'data'): Uint8Array {
  const mask = kind === 'data' ? CVN_MASK : PROGRAM_CVN_MASK;
  const raw = [masterCrc >> 8, slaveCrc & 0xff, slaveCrc >> 8, masterCrc & 0xff];
  return new Uint8Array(raw.map((b, i) => (b ^ mask[i]!) & 0xff));
}

export interface DataCrcCheck {
  cpu: 'master' | 'slave';
  /** CRC of the block's content. */
  computed: number;
  /** CRC stored in the block (null: not present / FF FF). */
  stored: number | null;
  ok: boolean;
}

/** Check the stored data CRCs of a data backup's two processor blocks. */
export function checkDataCrcs(images: { master: Uint8Array; slave: Uint8Array }): DataCrcCheck[] {
  return (['master', 'slave'] as const).map((cpu) => {
    const block = images[cpu];
    const computed = dataCrc(block);
    const stored = storedDataCrc(block);
    return { cpu, computed, stored, ok: stored === computed };
  });
}

// ── program checksum ────────────────────────────────────────────────

/**
 * Each processor's boot sector holds a flash table (16-byte entries at 0x3D82 on MSS52 / MSS54, 0x3DEC on MSS54HP:
 * index, group, mask, BE32 start, BE32 end, BE32 pointer to the checksum word's address) for its boot, data and
 * program groups. These offsets are the program entry's start / end / pointer fields. The pointer is the program's
 * own pointer-table entry: CPU 0x10224 on the master, 0x10288 on the slave.
 *
 * The checksum is a big-endian CRC-16/ARC of the flash from BEGIN up to the word itself. On every full read seen
 * BEGIN is 0x10000 (the program block start) and MAX the end of the program area, and the same CRC reproduces on
 * all of BMW's program files once their block-end (type 0x10) records are included: see `masterProgramChecksum`.
 */
export const BOOT_FLASH_TABLE_OFFSET: Readonly<Record<'MSS52' | 'MSS54' | 'MSS54HP', number>> = {
  MSS52: 0x3db6,
  MSS54: 0x3db6,
  MSS54HP: 0x3e20,
};

export interface ProgramChecksum {
  /** Program window from the boot flash table, image offsets: BEGIN inclusive, MAX exclusive. */
  begin: number;
  max: number;
  /** Image offset of the checksum word. */
  offset: number;
  stored: number;
  computed: number;
  ok: boolean;
}

function be32(b: Uint8Array, at: number): number {
  if (at < 0 || at + 4 > b.length) throw new RangeError(`BE32 at 0x${at.toString(16)} is outside the image`);
  return ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
}

/**
 * Program checksum of one processor's whole-flash image (256 KB on MSS52 / MSS54, 512 KB on MSS54HP).
 * Throws when the boot flash table doesn't hold a plausible window (e.g. the image isn't a real full read).
 */
export function programChecksum(variant: 'MSS52' | 'MSS54' | 'MSS54HP', image: Uint8Array): ProgramChecksum {
  const t = BOOT_FLASH_TABLE_OFFSET[variant];
  const begin = be32(image, t);
  const max = be32(image, t + 4);
  const ref = be32(image, t + 8);
  if (!(begin > 0 && begin < max && max <= image.length)) {
    throw new RangeError(`boot flash table holds an implausible window 0x${begin.toString(16)}-0x${max.toString(16)}`);
  }
  if (ref >= image.length - 3) throw new RangeError(`boot flash table checksum reference 0x${ref.toString(16)} is outside`);
  const offset = be32(image, ref);
  if (!(offset > begin && offset < max - 1) || offset % 2 !== 0) {
    throw new RangeError(`program checksum offset 0x${offset.toString(16)} is outside its window or odd`);
  }
  const stored = (image[offset]! << 8) | image[offset + 1]!;
  const computed = crc16Arc(image.subarray(begin, offset));
  return { begin, max, offset, stored, computed, ok: stored === computed };
}

/** Copy of the image with its program checksum word set to the computed value. */
export function correctProgramChecksum(variant: 'MSS52' | 'MSS54' | 'MSS54HP', image: Uint8Array): Uint8Array {
  const c = programChecksum(variant, image);
  const out = image.slice();
  out[c.offset] = c.computed >> 8;
  out[c.offset + 1] = c.computed & 0xff;
  return out;
}

/** Copy of a whole-flash image with its data CRC (at image 0x8000 + 0x3FFC) set to the computed value. */
export function correctDataChecksumInImage(image: Uint8Array, dataBlocks: number): Uint8Array {
  const out = image.slice();
  const data = out.subarray(0x8000, 0x8000 + dataBlocks * DATA_BLOCK_SIZE);
  const crc = dataCrc(data);
  data[DATA_CRC_OFFSET] = crc >> 8;
  data[DATA_CRC_OFFSET + 1] = crc & 0xff;
  return out;
}

/** Program offset of the pointer to each processor's program checksum word (pointer-table entry). */
export const PROGRAM_CHECKSUM_POINTER: Readonly<Record<'master' | 'slave', number>> = { master: 0x224, slave: 0x288 };

export interface BlockProgramChecksum {
  /** CPU address of the checksum word. */
  offset: number;
  stored: number;
  computed: number;
  ok: boolean;
}

/**
 * Program checksum from one processor's program blocks alone (`program` from program offset 0 = CPU 0x10000): CRC
 * over CPU 0x10000 up to the word the pointer at program offset 0x224 (master) / 0x288 (slave) names. Reproduces
 * all of BMW's MSS52 / MSS54 / MSS54HP program files, both processors.
 */
export function blockProgramChecksum(cpu: 'master' | 'slave', program: Uint8Array): BlockProgramChecksum {
  const e = be32(program, PROGRAM_CHECKSUM_POINTER[cpu]);
  const at = e - 0x10000;
  if (!(at > PROGRAM_CHECKSUM_POINTER[cpu] && at + 2 <= program.length) || e % 2 !== 0) {
    throw new RangeError(`${cpu} program checksum pointer (0x${e.toString(16)}) is not inside the program`);
  }
  const stored = (program[at]! << 8) | program[at + 1]!;
  const computed = crc16Arc(program.subarray(0, at));
  return { offset: e, stored, computed, ok: stored === computed };
}

/** Master program checksum from the program blocks (see `blockProgramChecksum`). */
export function masterProgramChecksum(program: Uint8Array): BlockProgramChecksum {
  return blockProgramChecksum('master', program);
}

/** Copy of one processor's program blocks with the checksum word set to the computed value. */
export function correctBlockProgramChecksum(cpu: 'master' | 'slave', program: Uint8Array): Uint8Array {
  const c = blockProgramChecksum(cpu, program);
  const out = program.slice();
  out[c.offset - 0x10000] = c.computed >> 8;
  out[c.offset - 0x10000 + 1] = c.computed & 0xff;
  return out;
}

// ── boot sector ─────────────────────────────────────────────────────

/** Boot-sector checksum word per processor: covers 0x0000 up to it (boot code, flash table, BRIF). */
export const BOOT_CHECKSUM_OFFSET: Readonly<Record<'master' | 'slave', number>> = { master: 0x3ffe, slave: 0x3fe2 };

export function bootChecksum(cpu: 'master' | 'slave', image: Uint8Array): { offset: number; stored: number; computed: number; ok: boolean } {
  const at = BOOT_CHECKSUM_OFFSET[cpu];
  if (image.length < at + 2) throw new RangeError('image too short for a boot sector');
  const stored = (image[at]! << 8) | image[at + 1]!;
  const computed = crc16Arc(image.subarray(0, at));
  return { offset: at, stored, computed, ok: stored === computed };
}

/** Data-sector words that make the boot jump into 0x8000 at reset; a data write must not put them at 0x7FFC. */
export const DATA_RESET_MAGIC = [0x5a, 0xa5, 0x56, 0xc9] as const;

export function hasDataResetMagic(data: Uint8Array): boolean {
  return data.length >= 0x8000 && DATA_RESET_MAGIC.every((b, i) => data[0x7ffc + i] === b);
}
