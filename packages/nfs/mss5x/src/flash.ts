/**
 * Reading and programming an MSS5x over DS2, following the order BMW's WinKFP script (12MSS54.IPO / 11MDS52.IPO)
 * uses for a program (`.0PA`) or data (`.0DA`) flash:
 *
 *   IDENT → max write length → seed/key → end/status @first → erase @first → [125 kBd] → write everything in
 *   file order → [9600] → end/status → checksum status
 *
 * "first" is the first record of the file: the slave's first block. One erase there clears that kind of block
 * on both processors; then the slave is written, then the master.
 *
 * Programming here has not been run on a real DME yet.
 */

import { isDataRecord, parsePaDa } from '@emdzej/probe-nfs-flash-data';
import {
  DATA_BLOCK_SIZE,
  MSS5X_VARIANTS,
  PROGRAM_BLOCK_SIZE,
  bmwWriteOrder,
  ds2Address,
  variantFromReference,
  writableWindows,
  type Mss5xBlock,
  type Mss5xCpu,
  type Mss5xVariant,
} from './layout.js';
import { Mss5xError, type Mss5xLink } from './protocol.js';
import {
  blockProgramChecksum,
  bootChecksum,
  checkDataCrcs,
  correctBlockProgramChecksum,
  correctDataCrc,
  hasDataResetMagic,
  dataCrc,
  programChecksum,
  storedDataCrc,
  type DataCrcCheck,
  type ProgramChecksum,
} from './checksum.js';

export interface Mss5xSegment {
  address: number;
  data: Uint8Array;
}

/** What to program: one kind of block, as segments in the order they go to the ECU. */
export interface Mss5xWriteSet {
  variant: Mss5xVariant;
  csl: boolean;
  kind: Mss5xBlock;
  /** Programming reference the data belongs to (`ZL_REFERENZ`), when known. */
  reference?: string;
  /** Data blocks per processor (MSS54HP data sets: 1 or 2). */
  dataBlocks: number;
  segments: Mss5xSegment[];
  /** Where the end/status check and the single erase go (default: the first segment, as in BMW's flow). */
  eraseAddress?: number;
  /**
   * Skip write telegrams whose bytes are all 0xFF (already erased), as karter16's tool does for whole-program
   * writes. BMW's own files are written in full.
   */
  skipErased?: boolean;
}

export interface Mss5xProgress {
  stage: 'ident' | 'login' | 'erase' | 'baud' | 'write' | 'end' | 'verify' | 'read' | 'done';
  message: string;
  done?: number;
  total?: number;
}

export interface Mss5xWriteOptions {
  /** Switch to this baud for writing (BMW: 125000, EDIC only). Default: stay at 9600. */
  fastBaud?: number | null;
  /** Read everything back and compare. Default true. */
  verify?: boolean;
  /** Allow a write set whose variant or reference prefix differs from the ECU's ZIF. Default false. */
  allowMismatch?: boolean;
  onProgress?: (p: Mss5xProgress) => void;
}

export interface Mss5xWriteResult {
  variant: Mss5xVariant;
  kind: Mss5xBlock;
  bytesWritten: number;
  telegrams: number;
  /** `0A` checksum status after programming (bit set = CRC error). */
  checksumStatus: number;
  verified: boolean;
  /**
   * Data writes only: the CRC each processor should carry (from what was written) and what its block holds at
   * 0x3FFC after programming. BMW never writes that word, so a match shows the DME computed it.
   */
  dataCrc?: DataCrcCheck[];
}

/** Convert a BMW `.0PA` / `.0DA` file into a write set, keeping its record order. */
export function writeSetFromBmwFile(bytes: Uint8Array | string): Mss5xWriteSet {
  const parsed = parsePaDa(bytes);
  const bad = parsed.records.filter((r) => !r.checksumOk);
  if (bad.length > 0) throw new Mss5xError(`${bad.length} record(s) with bad Intel HEX checksums`, 'file');
  const reference = parsed.metadata.fields['ZL_REFERENZ'] ?? '';
  const detected = variantFromReference(reference);
  if (!detected) throw new Mss5xError(`not an MSS52/MSS54/MSS54HP file (reference "${reference}")`, 'file');
  // Type 0x10 records with data are the last 16 bytes of each block (block-end code, the data CRC): part of the image.
  const data = parsed.records.filter(isDataRecord);
  if (data.length === 0) throw new Mss5xError('file holds no data records', 'file');
  const kindOf = (a: number): Mss5xBlock => ((a >>> 20) % 8 === 5 ? 'program' : 'data');
  const kind = kindOf(data[0]!.address);
  // Merge adjacent records within a block so writes can be longer than one 16-byte record.
  const blockOf = (a: number) => (kindOf(a) === 'program' ? a & ~(PROGRAM_BLOCK_SIZE - 1) : a & ~(DATA_BLOCK_SIZE - 1));
  const segments: Mss5xSegment[] = [];
  for (const r of data) {
    const last = segments[segments.length - 1];
    if (last && last.address + last.data.length === r.address && blockOf(last.address) === blockOf(r.address)) {
      const merged = new Uint8Array(last.data.length + r.data.length);
      merged.set(last.data);
      merged.set(r.data, last.data.length);
      last.data = merged;
    } else {
      segments.push({ address: r.address, data: r.data.slice() });
    }
  }
  const windows = (['slave', 'master'] as const).flatMap((cpu) =>
    writableWindows(detected.variant, kind, cpu),
  );
  for (const s of segments) {
    const end = s.address + s.data.length - 1;
    if (!windows.some((w) => s.address >= w.start && end <= w.end)) {
      throw new Mss5xError(`record 0x${s.address.toString(16)}-0x${end.toString(16)} outside the writable blocks`, 'file');
    }
  }
  const dataBlocks =
    kind === 'data' && detected.variant === 'MSS54HP'
      ? new Set(segments.map((s) => Math.floor((s.address & 0xfffff) / DATA_BLOCK_SIZE))).size
      : MSS5X_VARIANTS[detected.variant].dataBlocks;
  return { variant: detected.variant, csl: detected.csl, kind, reference, dataBlocks, segments };
}

/**
 * Build a write set from per-processor block images: `program` images are the program blocks back to back
 * (programBlocks × 64 KB), `data` images the data blocks (dataBlocks × 16 KB). Whole blocks are written, as BMW's
 * files do. Data blocks get their CRC word corrected first (`correctDataCrc: false` writes them as they are).
 */
export function writeSetFromImages(
  variant: Mss5xVariant,
  kind: Mss5xBlock,
  images: Record<Mss5xCpu, Uint8Array>,
  opts: { csl?: boolean; reference?: string; correctDataCrc?: boolean } = {},
): Mss5xWriteSet {
  const size = kind === 'program' ? PROGRAM_BLOCK_SIZE : DATA_BLOCK_SIZE;
  const maxBlocks = kind === 'program' ? MSS5X_VARIANTS[variant].programBlocks : MSS5X_VARIANTS[variant].dataBlocks;
  const blocks = images.master.length / size;
  if (!Number.isInteger(blocks) || blocks < 1 || blocks > maxBlocks || images.slave.length !== images.master.length) {
    throw new Mss5xError(
      `${variant} ${kind} images must be the same size, a multiple of ${size} bytes up to ${maxBlocks} blocks`,
      'image',
    );
  }
  if (kind === 'program' && blocks !== maxBlocks) {
    throw new Mss5xError(`${variant} program images must have ${maxBlocks} blocks`, 'image');
  }
  if (kind === 'data') {
    for (const cpu of ['master', 'slave'] as const) {
      if (hasDataResetMagic(images[cpu])) {
        throw new Mss5xError(`${cpu} data holds 5A A5 56 C9 at 0x7FFC, which makes the boot jump into the data at reset`, 'image');
      }
    }
  }
  const source =
    kind === 'data' && (opts.correctDataCrc ?? true)
      ? { master: correctDataCrc(images.master), slave: correctDataCrc(images.slave) }
      : images;
  const segments = bmwWriteOrder(variant, kind, blocks).map((w) => {
    const off = w.index * size;
    return { address: w.start, data: source[w.cpu].slice(off, off + size) };
  });
  return {
    variant,
    csl: opts.csl ?? false,
    kind,
    reference: opts.reference,
    dataBlocks: kind === 'data' ? blocks : MSS5X_VARIANTS[variant].dataBlocks,
    segments,
  };
}

/** Identify the DME from its ZIF. */
export async function identifyMss5x(
  link: Mss5xLink,
): Promise<{ variant: Mss5xVariant; csl: boolean; reference: string }> {
  await link.ident();
  const zif = await link.zif();
  const detected = variantFromReference(zif.reference);
  if (!detected) throw new Mss5xError(`not an MSS52/MSS54/MSS54HP (ZIF "${zif.reference}")`, 'ident');
  return { ...detected, reference: zif.reference };
}

/** Largest multiple of 16 that fits the ECU's write limit, so every telegram carries whole BMW records. */
export function chunkSize(maxWriteData: number): number {
  const n = Math.floor(Math.min(maxWriteData, 246) / 16) * 16;
  if (n < 16) throw new Mss5xError(`ECU write limit ${maxWriteData} is below one 16-byte record`, 'ident');
  return n;
}

export async function writeMss5x(
  link: Mss5xLink,
  set: Mss5xWriteSet,
  opts: Mss5xWriteOptions = {},
): Promise<Mss5xWriteResult> {
  const p = opts.onProgress ?? (() => {});
  if (set.segments.length === 0) throw new Mss5xError('nothing to write', 'precheck');

  p({ stage: 'ident', message: 'identifying the DME' });
  const ecu = await identifyMss5x(link);
  if (!opts.allowMismatch) {
    if (ecu.variant !== set.variant || ecu.csl !== set.csl) {
      throw new Mss5xError(
        `DME is ${ecu.variant}${ecu.csl ? ' (CSL)' : ''}, the file is for ${set.variant}${set.csl ? ' (CSL)' : ''}`,
        'precheck',
      );
    }
    if (set.reference && set.reference.slice(0, 8) !== ecu.reference.slice(0, 8)) {
      throw new Mss5xError(`file reference ${set.reference} does not match the DME's ${ecu.reference}`, 'precheck');
    }
  }
  const chunk = chunkSize(await link.maxWriteData());
  // Erase wait: the DME's own erase duration (seconds, as karter16's tool reads it) plus 5 s, at least 120 s.
  // Read here, with the other system-table reads, so the programming telegrams below stay in BMW's order.
  const duration = await link.eraseDuration().catch(() => null);
  const eraseTimeoutMs = Math.max(120_000, duration !== null && duration !== 0xff ? (duration + 5) * 1000 : 0);

  p({ stage: 'login', message: 'seed/key' });
  await link.login();

  const first = set.eraseAddress ?? set.segments[0]!.address;
  p({ stage: 'end', message: `programming status @0x${first.toString(16)}` });
  await link.programmingEnd(first);
  p({
    stage: 'erase',
    message: `erasing ${set.kind} (both processors) @0x${first.toString(16)}, waiting up to ${eraseTimeoutMs / 1000} s`,
  });
  await link.erase(first, eraseTimeoutMs);

  const total = set.segments.reduce((n, s) => n + s.data.length, 0);
  let written = 0;
  let telegrams = 0;
  const fast = opts.fastBaud && opts.fastBaud !== 9600 ? opts.fastBaud : null;
  if (fast) {
    p({ stage: 'baud', message: `switching to ${fast} baud` });
    await link.switchBaud(fast);
  }
  try {
    for (const s of set.segments) {
      for (let off = 0; off < s.data.length; off += chunk) {
        const part = s.data.subarray(off, Math.min(off + chunk, s.data.length));
        if (set.skipErased && part.every((b) => b === 0xff)) continue;
        await link.write(s.address + off, part);
        written += part.length;
        telegrams++;
        p({ stage: 'write', message: `0x${(s.address + off).toString(16)}`, done: written, total });
      }
    }
  } finally {
    if (fast) {
      p({ stage: 'baud', message: 'back to 9600 baud' });
      await link.switchBaud(9600);
    }
  }

  p({ stage: 'end', message: 'ending programming' });
  await link.programmingEnd(0);
  const checksumStatus = await link.checksumStatus();

  let verified = false;
  if (opts.verify ?? true) {
    let checked = 0;
    for (const s of set.segments) {
      // Skipped (all-0xFF) chunks aren't read back: they may lie past the blocks BMW's files use.
      const end = set.skipErased ? lastNonErased(s.data) : s.data.length;
      const back = await readRange(link, s.address, end, (n) =>
        p({ stage: 'verify', message: `0x${s.address.toString(16)}`, done: checked + n, total }),
      );
      for (let i = 0; i < end; i++) {
        if (back[i] !== s.data[i]) {
          throw new Mss5xError(
            `verify: 0x${(s.address + i).toString(16)} reads 0x${back[i]!.toString(16)}, wrote 0x${s.data[i]!.toString(16)}`,
            'verify',
          );
        }
      }
      checked += s.data.length;
    }
    verified = true;
  }
  let crcs: DataCrcCheck[] | undefined;
  if (set.kind === 'data') {
    crcs = [];
    for (const cpu of ['master', 'slave'] as const) {
      const image = new Uint8Array(set.dataBlocks * DATA_BLOCK_SIZE).fill(0xff);
      for (const s of set.segments) {
        if (((s.address >>> 23) & 1) === (cpu === 'slave' ? 1 : 0)) image.set(s.data, s.address & 0xfffff);
      }
      const computed = dataCrc(image);
      const word = await link.readMemory(ds2Address(cpu, 'data', 0x3ffc), 2);
      const stored = storedDataCrc(Uint8Array.from([...new Uint8Array(0x3ffc), ...word]));
      crcs.push({ cpu, computed, stored, ok: stored === computed });
    }
  }
  p({ stage: 'done', message: 'complete' });
  return {
    variant: set.variant,
    kind: set.kind,
    bytesWritten: written,
    telegrams,
    checksumStatus,
    verified,
    dataCrc: crcs,
  };
}

function lastNonErased(data: Uint8Array): number {
  let n = data.length;
  while (n > 0 && data[n - 1] === 0xff) n--;
  return n;
}

/** Read `length` bytes from `address` in reads of up to `step` bytes. */
export async function readRange(
  link: Mss5xLink,
  address: number,
  length: number,
  onBytes?: (n: number) => void,
  step = 0x80,
): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  for (let off = 0; off < length; off += step) {
    const n = Math.min(step, length - off);
    out.set(await link.readMemory(address + off, n), off);
    onBytes?.(off + n);
  }
  return out;
}

/** Program or data blocks of both processors, whole blocks. */
export interface Mss5xBlockImages {
  variant: Mss5xVariant;
  kind: Mss5xBlock;
  master: Uint8Array;
  slave: Uint8Array;
}

/**
 * Read one kind of block from both processors through the flash SGBD's read (`06 00 <addr>`). Whether the ECU
 * answers reads of program memory before seed/key is unconfirmed, so this logs in first.
 */
export async function readMss5xBlocks(
  link: Mss5xLink,
  kind: Mss5xBlock,
  opts: { variant?: Mss5xVariant; dataBlocks?: number; onProgress?: (p: Mss5xProgress) => void } = {},
): Promise<Mss5xBlockImages> {
  const p = opts.onProgress ?? (() => {});
  const variant = opts.variant ?? (await identifyMss5x(link)).variant;
  await link.login();
  const info = MSS5X_VARIANTS[variant];
  const size = kind === 'program' ? PROGRAM_BLOCK_SIZE : DATA_BLOCK_SIZE;
  const blocks = kind === 'program' ? info.programBlocks : Math.min(opts.dataBlocks ?? info.dataBlocks, info.dataBlocks);
  const length = blocks * size;
  const total = 2 * length;
  const result: Record<Mss5xCpu, Uint8Array> = { master: new Uint8Array(0), slave: new Uint8Array(0) };
  let base = 0;
  for (const cpu of ['master', 'slave'] as const) {
    result[cpu] = await readRange(link, ds2Address(cpu, kind, 0), length, (n) =>
      p({ stage: 'read', message: `${cpu} ${kind}`, done: base + n, total }),
    );
    base += length;
  }
  p({ stage: 'done', message: 'complete' });
  return { variant, kind, master: result.master, slave: result.slave };
}

/**
 * A backup file of one kind of block, whole blocks: program backups hold the master's blocks then the slave's; data
 * backups the slave's then the master's, the order of the community "partial" files read by other MSS54 tools.
 * Sizes: data 32 KB (MSS52/MSS54, US MSS54HP) or 64 KB (MSS54HP); program 384 KB (MSS52/MSS54) or 512 KB (MSS54HP).
 */
export function backupFile(images: Mss5xBlockImages): Uint8Array {
  const [first, second] = images.kind === 'data' ? [images.slave, images.master] : [images.master, images.slave];
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

/** The DIF (data reference) at data offset 0x3FB8: only the master's data carries it. */
export function dataReferenceIn(block: Uint8Array): string | null {
  if (block.length < 0x3fc4) return null;
  let s = '';
  for (let i = 0x3fb8; i < 0x3fb8 + 12; i++) s += String.fromCharCode(block[i]!);
  return /^2113\d{8}$/.test(s) ? s : null;
}

/**
 * Split a data backup into its processors. The master half is the one carrying the DIF; files without one are
 * taken as slave first (the community partial order, and PROBE's).
 */
export function splitDataBackup(bytes: Uint8Array): { master: Uint8Array; slave: Uint8Array; reference: string | null } {
  const half = bytes.length / 2;
  const a = bytes.subarray(0, half);
  const b = bytes.subarray(half);
  const refA = dataReferenceIn(a);
  const refB = dataReferenceIn(b);
  if (refA && !refB) return { master: a, slave: b, reference: refA };
  return { master: b, slave: a, reference: refB };
}

/** What a backup file of this size holds, for the given variant; null if the size doesn't fit. */
export function backupKind(variant: Mss5xVariant, size: number): { kind: Mss5xBlock; dataBlocks: number } | null {
  const v = MSS5X_VARIANTS[variant];
  if (size === 2 * v.programBlocks * PROGRAM_BLOCK_SIZE) return { kind: 'program', dataBlocks: v.dataBlocks };
  for (let n = v.dataBlocks; n >= 1; n--) if (size === 2 * n * DATA_BLOCK_SIZE) return { kind: 'data', dataBlocks: n };
  return null;
}

/** Write set from a backup file (see `backupFile`). */
export function writeSetFromBackup(
  variant: Mss5xVariant,
  bytes: Uint8Array,
  opts: { csl?: boolean; reference?: string } = {},
): Mss5xWriteSet {
  const k = backupKind(variant, bytes.length);
  if (!k) throw new Mss5xError(`${bytes.length} bytes is not a ${variant} program or data backup`, 'image');
  if (k.kind === 'data') {
    const d = splitDataBackup(bytes);
    return writeSetFromImages(variant, 'data', d, { ...opts, reference: d.reference ?? opts.reference });
  }
  const half = bytes.length / 2;
  return writeSetFromImages(variant, k.kind, { master: bytes.subarray(0, half), slave: bytes.subarray(half) }, opts);
}

/**
 * EXPERIMENTAL whole-flash read of both processors, linear from address 0, through DS2 read segments
 * 0x05 (master) and 0x0C (slave). These segment numbers are not in BMW's SGBDs (they come from a third-party tool's
 * behaviour), so this is read-only and checks itself: the image must hold the program block at 0x10000 and the data
 * block at 0x8000, as read through the flash SGBD's own addresses.
 */
export const FULL_READ_SEGMENT: Readonly<Record<Mss5xCpu, number>> = { master: 0x05, slave: 0x0c };
/** Image offsets of the blocks in a whole-flash image. */
export const FULL_IMAGE_OFFSET = { data: 0x8000, program: 0x10000 } as const;

export interface Mss5xFullImage {
  variant: Mss5xVariant;
  master: Uint8Array;
  slave: Uint8Array;
  /** Per processor: whether the image matches the blocks read through the SGBD addresses. */
  layout: Record<Mss5xCpu, { program: boolean; data: boolean }>;
}

/** Bytes per processor in a whole-flash image: 256 KB (MSS52 / MSS54) or 512 KB (MSS54HP). */
export function fullImageLength(variant: Mss5xVariant): number {
  return variant === 'MSS54HP' ? 0x80000 : 0x40000;
}

export async function readMss5xFull(
  link: Mss5xLink,
  opts: { variant?: Mss5xVariant; onProgress?: (p: Mss5xProgress) => void } = {},
): Promise<Mss5xFullImage> {
  const p = opts.onProgress ?? (() => {});
  const variant = opts.variant ?? (await identifyMss5x(link)).variant;
  await link.login();
  const length = fullImageLength(variant);
  const total = 2 * length;
  const images: Record<Mss5xCpu, Uint8Array> = { master: new Uint8Array(length), slave: new Uint8Array(length) };
  let base = 0;
  for (const cpu of ['master', 'slave'] as const) {
    const seg = FULL_READ_SEGMENT[cpu];
    for (let off = 0; off < length; off += 0x80) {
      const n = Math.min(0x80, length - off);
      images[cpu].set(await link.readMemory(off, n, seg), off);
      p({ stage: 'read', message: `${cpu} flash (segment 0x${seg.toString(16).padStart(2, '0')})`, done: base + off + n, total });
    }
    base += length;
  }
  const layout = {} as Mss5xFullImage['layout'];
  for (const cpu of ['master', 'slave'] as const) {
    const same = async (kind: Mss5xBlock) => {
      const probe = await link.readMemory(ds2Address(cpu, kind, 0), 0x80);
      const at = FULL_IMAGE_OFFSET[kind];
      return probe.every((b, i) => images[cpu][at + i] === b);
    };
    layout[cpu] = { program: await same('program'), data: await same('data') };
  }
  p({ stage: 'done', message: 'complete' });
  return { variant, master: images.master, slave: images.slave, layout };
}


// ── whole-flash images ───────────────────────────────────────────────

/** A whole-flash file (the full read's format): the master's image, then the slave's. */
export function isFullImage(variant: Mss5xVariant, size: number): boolean {
  return size === 2 * fullImageLength(variant);
}

export interface FullImageAnalysis {
  variant: Mss5xVariant;
  dataBlocks: number;
  data: DataCrcCheck[];
  /** Per processor; `error` when its boot flash table can't be read (not a real full read). */
  program: Array<{ cpu: Mss5xCpu; checksum?: ProgramChecksum; error?: string }>;
  /** Boot-sector checksum per processor (covers the boot code, its flash table and the BRIF). */
  boot: Array<{ cpu: Mss5xCpu; ok: boolean; stored: number; computed: number }>;
}

function halves(variant: Mss5xVariant, bytes: Uint8Array): Record<Mss5xCpu, Uint8Array> {
  if (!isFullImage(variant, bytes.length)) {
    throw new Mss5xError(`${bytes.length} bytes is not a ${variant} whole-flash image`, 'image');
  }
  const n = fullImageLength(variant);
  return { master: bytes.subarray(0, n), slave: bytes.subarray(n, 2 * n) };
}

export function analyseFullImage(variant: Mss5xVariant, bytes: Uint8Array): FullImageAnalysis {
  const h = halves(variant, bytes);
  const dataBlocks = MSS5X_VARIANTS[variant].dataBlocks;
  const dataLen = dataBlocks * DATA_BLOCK_SIZE;
  const at = FULL_IMAGE_OFFSET.data;
  return {
    variant,
    dataBlocks,
    data: checkDataCrcs({ master: h.master.subarray(at, at + dataLen), slave: h.slave.subarray(at, at + dataLen) }),
    program: (['master', 'slave'] as const).map((cpu) => {
      try {
        return { cpu, checksum: programChecksum(variant, h[cpu]) };
      } catch (err) {
        return { cpu, error: (err as Error).message };
      }
    }),
    boot: (['master', 'slave'] as const).map((cpu) => ({ cpu, ...bootChecksum(cpu, h[cpu]) })),
  };
}

/** Program checksums of a program backup (master blocks, then slave blocks), from the programs' pointer tables. */
export function programBackupChecksums(variant: Mss5xVariant, bytes: Uint8Array) {
  const k = backupKind(variant, bytes.length);
  if (k?.kind !== 'program') throw new Mss5xError(`${bytes.length} bytes is not a ${variant} program backup`, 'image');
  const half = bytes.length / 2;
  return (['master', 'slave'] as const).map((cpu) => {
    try {
      return { cpu, ...blockProgramChecksum(cpu, bytes.subarray(cpu === 'master' ? 0 : half, cpu === 'master' ? half : bytes.length)) };
    } catch (err) {
      return { cpu, error: (err as Error).message };
    }
  });
}

/** Copy of a program backup with both processors' program checksums corrected. */
export function correctProgramBackup(variant: Mss5xVariant, bytes: Uint8Array): Uint8Array {
  if (backupKind(variant, bytes.length)?.kind !== 'program') {
    throw new Mss5xError(`${bytes.length} bytes is not a ${variant} program backup`, 'image');
  }
  const half = bytes.length / 2;
  const out = new Uint8Array(bytes.length);
  out.set(correctBlockProgramChecksum('master', bytes.subarray(0, half)), 0);
  out.set(correctBlockProgramChecksum('slave', bytes.subarray(half)), half);
  return out;
}

/**
 * Write set from a whole-flash image.
 *
 * - `data`: the data blocks, whole, like BMW's own data flash, with each processor's data CRC corrected.
 * - `program`: each processor's program window [BEGIN, MAX) from its boot flash table, master then slave, erased
 *   once at the slave program block, all-0xFF chunks skipped. This is how karter16's MSS54 DS2 Tool writes a
 *   modified program; the program checksum must already be right (see `correctProgramChecksum`).
 */
export function writeSetFromFullImage(
  variant: Mss5xVariant,
  bytes: Uint8Array,
  kind: Mss5xBlock,
  opts: { csl?: boolean; reference?: string } = {},
): Mss5xWriteSet {
  const h = halves(variant, bytes);
  const info = MSS5X_VARIANTS[variant];
  if (kind === 'data') {
    const len = info.dataBlocks * DATA_BLOCK_SIZE;
    const at = FULL_IMAGE_OFFSET.data;
    return writeSetFromImages(
      variant,
      'data',
      { master: h.master.subarray(at, at + len), slave: h.slave.subarray(at, at + len) },
      opts,
    );
  }
  // The window can run past BMW's program blocks (MSS54HP: to 0x80000); that part is erased (0xFF) and skipped.
  const programEnd = fullImageLength(variant);
  const segments = (['master', 'slave'] as const).map((cpu) => {
    const c = programChecksum(variant, h[cpu]);
    if (!c.ok) {
      throw new Mss5xError(`${cpu} program checksum is wrong (stored ${hex4(c.stored)}, computed ${hex4(c.computed)})`, 'image');
    }
    if (c.begin < FULL_IMAGE_OFFSET.program || c.max > programEnd) {
      throw new Mss5xError(
        `${cpu} program window 0x${c.begin.toString(16)}-0x${c.max.toString(16)} is outside the program blocks`,
        'image',
      );
    }
    return {
      address: ds2Address(cpu, 'program', c.begin - FULL_IMAGE_OFFSET.program),
      data: h[cpu].slice(c.begin, c.max),
    };
  });
  return {
    variant,
    csl: opts.csl ?? false,
    kind: 'program',
    reference: opts.reference,
    dataBlocks: info.dataBlocks,
    segments,
    eraseAddress: ds2Address('slave', 'program', 0),
    skipErased: true,
  };
}

function hex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, '0');
}
