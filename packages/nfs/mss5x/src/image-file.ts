/**
 * Checksums of an MSS52 / MSS54 / MSS54HP .bin file without a DME connected: recognise what the file holds (whole
 * flash, program or data of both processors), list its checksums, correct them.
 *
 * Data and whole-flash files are recognised by the data reference (DIF) in the master's data, program files by both
 * processors' checksum pointers. The DIF also names the variant, so other 32 KB / 64 KB files aren't mistaken for one.
 */
import {
  BOOT_CHECKSUM_OFFSET,
  DATA_CRC_OFFSET,
  blockProgramChecksum,
  bootChecksum,
  dataCrc,
  programChecksum,
} from './checksum.js';
import { FULL_IMAGE_OFFSET, backupKind, dataReferenceIn, isFullImage } from './flash.js';
import { DATA_BLOCK_SIZE, MSS5X_VARIANTS, variantFromReference, type Mss5xCpu, type Mss5xVariant } from './layout.js';

export interface Mss5xFileInfo {
  /** For a program file without a reference: the variant its size and layout fit (MSS52 and MSS54 are alike). */
  variant: Mss5xVariant;
  csl: boolean;
  /** Null when the file doesn't name its software. */
  reference: string | null;
  kind: 'full' | 'program' | 'data';
}

export interface Mss5xFileChecksum {
  cpu: Mss5xCpu;
  part: 'boot' | 'program' | 'data';
  /** File offset of the checksum word. */
  offset: number;
  /** File ranges it covers, in order; ends inclusive. */
  ranges: Array<{ start: number; end: number }>;
  stored: number;
  computed: number;
  ok: boolean;
}

const VARIANTS: readonly Mss5xVariant[] = ['MSS52', 'MSS54', 'MSS54HP'];

function readable(f: () => unknown): boolean {
  try {
    f();
    return true;
  } catch {
    return false;
  }
}

/** The first software reference in a program (it carries its own number in its text). */
function programReference(program: Uint8Array): string | null {
  for (let i = 0; i + 12 <= program.length; i++) {
    if (program[i] !== 0x32 || program[i + 1] !== 0x31 || program[i + 2] !== 0x31 || program[i + 3] !== 0x33) continue;
    const s = String.fromCharCode(...program.subarray(i, i + 12));
    if (/^\d{12}$/.test(s) && variantFromReference(s)) return s;
  }
  return null;
}

function forcedFile(bytes: Uint8Array, variant: Mss5xVariant): Mss5xFileInfo | null {
  const kind = isFullImage(variant, bytes.length) ? 'full' : backupKind(variant, bytes.length)?.kind;
  if (!kind) return null;
  const a = bytes.subarray(0, bytes.length / 2);
  const reference =
    kind === 'data'
      ? (dataReferenceIn(a) ?? dataReferenceIn(bytes.subarray(bytes.length / 2)))
      : ((kind === 'full' ? dataReferenceIn(a.subarray(FULL_IMAGE_OFFSET.data)) : null) ?? programReference(a));
  return { variant, csl: variant === 'MSS54HP' && (reference?.startsWith('211325') ?? false), reference, kind };
}

/**
 * What an MSS5x .bin holds, or null when it isn't one. With `forced` the user names the variant: only the size decides
 * then, and `mss5xFileChecksums` throws if the content doesn't fit.
 */
export function detectMss5xFile(bytes: Uint8Array, forced?: Mss5xVariant): Mss5xFileInfo | null {
  if (forced) return forcedFile(bytes, forced);
  const half = bytes.length / 2;
  const a = bytes.subarray(0, half);
  const b = bytes.subarray(half);

  if (bytes.length === 2 * DATA_BLOCK_SIZE || bytes.length === 4 * DATA_BLOCK_SIZE) {
    const reference = dataReferenceIn(a) ?? dataReferenceIn(b);
    const v = reference ? variantFromReference(reference) : null;
    if (!v || backupKind(v.variant, bytes.length)?.kind !== 'data') return null;
    return { ...v, reference, kind: 'data' };
  }

  for (const variant of VARIANTS) {
    if (isFullImage(variant, bytes.length)) {
      if (!readable(() => programChecksum(variant, a)) || !readable(() => programChecksum(variant, b))) continue;
      const reference = dataReferenceIn(a.subarray(FULL_IMAGE_OFFSET.data)) ?? programReference(a);
      const v = reference ? variantFromReference(reference) : null;
      return { variant: v?.variant ?? variant, csl: v?.csl ?? false, reference, kind: 'full' };
    }
    if (backupKind(variant, bytes.length)?.kind === 'program') {
      if (!readable(() => blockProgramChecksum('master', a)) || !readable(() => blockProgramChecksum('slave', b))) continue;
      const reference = programReference(a);
      const v = reference ? variantFromReference(reference) : null;
      return { variant: v?.variant ?? variant, csl: v?.csl ?? false, reference, kind: 'program' };
    }
  }
  return null;
}

function dataEntry(cpu: Mss5xCpu, block: Uint8Array, base: number): Mss5xFileChecksum {
  const stored = (block[DATA_CRC_OFFSET]! << 8) | block[DATA_CRC_OFFSET + 1]!;
  const computed = dataCrc(block);
  const lower = { start: base, end: base + DATA_CRC_OFFSET - 1 };
  const ranges =
    block.length > DATA_BLOCK_SIZE ? [{ start: base + DATA_BLOCK_SIZE, end: base + block.length - 1 }, lower] : [lower];
  return { cpu, part: 'data', offset: base + DATA_CRC_OFFSET, ranges, stored, computed, ok: stored === computed };
}

/** Every checksum in the file. */
export function mss5xFileChecksums(info: Mss5xFileInfo, bytes: Uint8Array): Mss5xFileChecksum[] {
  const half = bytes.length / 2;
  const halves = [bytes.subarray(0, half), bytes.subarray(half)] as const;

  if (info.kind === 'data') {
    // The master's half carries the DIF; the usual order is slave first.
    const masterFirst = dataReferenceIn(halves[0]) !== null && dataReferenceIn(halves[1]) === null;
    return (['master', 'slave'] as const).map((cpu) => {
      const i = (cpu === 'master') === masterFirst ? 0 : 1;
      return dataEntry(cpu, halves[i], i * half);
    });
  }

  return (['master', 'slave'] as const).flatMap((cpu, i): Mss5xFileChecksum[] => {
    const image = halves[i]!;
    const base = i * half;
    if (info.kind === 'program') {
      const c = blockProgramChecksum(cpu, image);
      const at = base + c.offset - 0x10000;
      return [{ cpu, part: 'program', offset: at, ranges: [{ start: base, end: at - 1 }], stored: c.stored, computed: c.computed, ok: c.ok }];
    }
    const boot = bootChecksum(cpu, image);
    const p = programChecksum(info.variant, image);
    const dataAt = FULL_IMAGE_OFFSET.data;
    const dataLen = MSS5X_VARIANTS[info.variant].dataBlocks * DATA_BLOCK_SIZE;
    return [
      { cpu, part: 'boot', offset: base + boot.offset, ranges: [{ start: base, end: base + BOOT_CHECKSUM_OFFSET[cpu] - 1 }], stored: boot.stored, computed: boot.computed, ok: boot.ok },
      { cpu, part: 'program', offset: base + p.offset, ranges: [{ start: base + p.begin, end: base + p.offset - 1 }], stored: p.stored, computed: p.computed, ok: p.ok },
      dataEntry(cpu, image.subarray(dataAt, dataAt + dataLen), base + dataAt),
    ];
  });
}

/** Copy of the file with every wrong checksum set to the computed value. Only checksum words change. */
export function correctMss5xFile(info: Mss5xFileInfo, bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  // No checksum word lies in another checksum's range, so the order doesn't matter.
  for (const c of mss5xFileChecksums(info, bytes)) {
    out[c.offset] = c.computed >> 8;
    out[c.offset + 1] = c.computed & 0xff;
  }
  return out;
}
