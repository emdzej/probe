/**
 * BMS46 (M43TU DME, MC68336) images: recognise, check and correct.
 *
 * Two layouts: a full 256 KB dump (file offset = ROM address) and the 32 KB partial that starts at ROM 0x8010.
 * Checksums are CRC-16/ARC (poly 0xA001 reflected, init 0). Calibration: 0x8040-0xFFF9, stored at 0xFFFA. Program:
 * 0x10000-0x14453 then 0x144D0 up to the end pointer (0x37560 on F000, 0x37006 on EF00), stored right there.
 * Layout: https://bms46-wiki.bimmerz.app
 */

export const BMS46_FULL_LENGTH = 0x40000;
export const BMS46_PARTIAL_LENGTH = 0x8000;
/** ROM address of a partial file's first byte. */
export const BMS46_PARTIAL_BASE = 0x8010;

const CAL_IDENT = 0x8010;
const CAL_KENNUNG = 0x8040;
const CAL_CRC_START = 0x8040;
const CAL_CRC_AT = 0xfffa;
const CAL_TRAILER = 0xfffc;
const PROG_IDENT = 0x3fcb0;
const PROG_KENNUNG = 0x14040;
const PROG_TRAILER = 0x3fffc;

export interface Bms46Checksum {
  name: 'Program' | 'Calibration';
  resultOffset: number;
  stored: number;
  computed: number;
  match: boolean;
}

export interface Bms46Report {
  variant: 'BMS46';
  layout: 'full' | 'partial';
  /** Calibration ident, e.g. "01119700F000Q28G". */
  calIdent: string;
  /** Program ident, e.g. "01119700F000"; null in a partial file. */
  progIdent: string | null;
  results: Bms46Checksum[];
  allValid: boolean;
}

/** CRC-16/ARC, continuing from `crc`. */
export function crc16Arc(data: Uint8Array, crc = 0): number {
  for (const b of data) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

const ascii = (b: Uint8Array) => String.fromCharCode(...b);
const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

function baseOf(image: Uint8Array): number | null {
  if (image.length === BMS46_FULL_LENGTH) return 0;
  if (image.length === BMS46_PARTIAL_LENGTH) return BMS46_PARTIAL_BASE;
  return null;
}

/** True for a BMS46 image in normal byte order. */
export function isBms46Image(image: Uint8Array): boolean {
  const base = baseOf(image);
  return base !== null && ascii(image.subarray(CAL_IDENT - base, CAL_IDENT - base + 6)) === '011197';
}

/** True for a BMS46 image whose 16-bit words are byte-swapped (some tools save it that way). */
export function isSwappedBms46Image(image: Uint8Array): boolean {
  const base = baseOf(image);
  return base !== null && ascii(image.subarray(CAL_IDENT - base, CAL_IDENT - base + 6)) === '101179';
}

function programCrc(image: Uint8Array): Bms46Checksum | null {
  // The end pointer sits right before the CRC it points at.
  const at = [0x37560, 0x37006].find((a) => u32(image, a - 4) === a);
  if (at === undefined) return null;
  const computed = crc16Arc(image.subarray(0x144d0, at), crc16Arc(image.subarray(0x10000, 0x14454)));
  const stored = u16(image, at);
  return { name: 'Program', resultOffset: at, stored, computed, match: stored === computed };
}

/** `force`: the user says it is a BMS46, so its part number isn't checked (size and end markers still are). */
export function verifyBms46(image: Uint8Array, force = false): Bms46Report {
  if (isSwappedBms46Image(image)) throw new Error('this BMS46 image is byte-swapped: swap its bytes back first');
  const base = baseOf(image);
  if (base === null || (!force && !isBms46Image(image))) throw new Error('not a BMS46 image');
  if (u32(image, CAL_CRC_AT - 4 - base) !== CAL_CRC_AT) throw new Error('the calibration end marker is missing');
  const results: Bms46Checksum[] = [];
  if (base === 0) {
    const p = programCrc(image);
    if (!p) throw new Error('the program end marker is missing');
    results.push(p);
  }
  const computed = crc16Arc(image.subarray(CAL_CRC_START - base, CAL_CRC_AT - base));
  const stored = u16(image, CAL_CRC_AT - base);
  results.push({ name: 'Calibration', resultOffset: CAL_CRC_AT - base, stored, computed, match: stored === computed });
  return {
    variant: 'BMS46',
    layout: base === 0 ? 'full' : 'partial',
    calIdent: ascii(image.subarray(CAL_IDENT - base, CAL_IDENT - base + 16)),
    progIdent: base === 0 ? ascii(image.subarray(PROG_IDENT, PROG_IDENT + 12)) : null,
    results,
    allValid: results.every((r) => r.match),
  };
}

/** Correct stale checksums in place, then check again. */
export function prepareBms46(image: Uint8Array, force = false): { before: Bms46Report; after: Bms46Report; rewritten: boolean } {
  const before = verifyBms46(image, force);
  for (const r of before.results) {
    if (r.match) continue;
    image[r.resultOffset] = r.computed >> 8;
    image[r.resultOffset + 1] = r.computed & 0xff;
  }
  const after = verifyBms46(image, force);
  if (!after.allValid) throw new Error('the BMS46 checksums are still wrong after correcting them');
  return { before, after, rewritten: !before.allValid };
}

/** What the boot code compares between program and calibration before it starts the engine program. */
export interface Bms46ProgramId {
  /** 12 bytes at 0x3FCB0. */
  ident: Uint8Array;
  /** 0x2C bytes at 0x14040. */
  kennung: Uint8Array;
}

export const BMS46_PROGRAM_ID = { ident: { at: PROG_IDENT, length: 12 }, kennung: { at: PROG_KENNUNG, length: 0x2c } };

export function bms46ProgramId(image: Uint8Array): Bms46ProgramId {
  return {
    ident: image.slice(PROG_IDENT, PROG_IDENT + 12),
    kennung: image.slice(PROG_KENNUNG, PROG_KENNUNG + 0x2c),
  };
}

/**
 * Why the boot code would refuse to start this pair, or null if it accepts it (boot 0x34FA). `image` holds the
 * calibration at its ROM address. A refused pair isn't lost, but the engine doesn't start until it's flashed again.
 */
export function bms46Mismatch(image: Uint8Array, program: Bms46ProgramId): string | null {
  const calIdent = image.subarray(CAL_IDENT, CAL_IDENT + 16);
  const same = (a: Uint8Array, b: Uint8Array, from: number, to: number) => {
    for (let i = from; i < to; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const names = `calibration ${ascii(calIdent)}, program ${ascii(program.ident)}`;
  if (!same(calIdent, program.ident, 0, 6) || !same(calIdent, program.ident, 8, 10)) {
    return `calibration and program are from different software versions (${names})`;
  }
  // The compared length depends on a version letter in the calibration's own text (below 'V': 0x26 bytes).
  const length = image[0x8064] < 0x56 ? 0x26 : 0x2c;
  if (!same(image.subarray(CAL_KENNUNG, CAL_KENNUNG + length), program.kennung, 0, length)) {
    return `calibration and program have different version texts (${names})`;
  }
  return null;
}

/** Why a full image must not be flashed, or null. The checksums are checked separately. */
export function bms46FullImageProblem(image: Uint8Array): string | null {
  if (image.length !== BMS46_FULL_LENGTH) return 'not a full 256 KB image';
  if (u32(image, PROG_TRAILER) !== 0x55ffaa00) return 'the program is not marked valid (0x3FFFC)';
  return bms46CalibrationProblem(image) ?? bms46Mismatch(image, bms46ProgramId(image));
}

/** Why a calibration must not be flashed, or null. `image` holds it at its ROM address. */
export function bms46CalibrationProblem(image: Uint8Array): string | null {
  if (u32(image, CAL_TRAILER) !== 0x0055ffaa) return 'the calibration is not marked valid (0xFFFC)';
  return null;
}
