/**
 * Bootmode for the C165 TV tuner module: an Infineon C165 (ROMless,
 * 18.432 MHz) running from an AMD AM29F200BB (256 KB, bottom boot, 16-bit),
 * on the I-Bus through an ELMOS bus transceiver. Board 37137.010.
 *
 * What differs from the MS42/MS43 path (session.ts):
 *
 * - **BSL ID 0xB5** (C165), not 0xC5.
 * - **The module sleeps** until it hears the bus. The C165 comes out of reset
 *   at the first byte, so a wake byte goes first and the boot pad must be held
 *   through it; the BSL then takes the next 0x00.
 * - **The transceiver's bit compare blocks the C165's replies.** It switches its
 *   transmitter off when TxD and the bus disagree (our bytes) and only re-enables
 *   it ~1-2 ms later, but the BSL and MiniMon answer at once. Two ways round it:
 *   - `split` (default, bench-verified 2026-12-08): send on the bus adapter,
 *     receive with a TTL adapter's RX on C165 pin 20 (TxD0). The C165 never hears
 *     its own bytes, so the plain MiniMon pair (LOAD + MINIMON) runs.
 *   - `single-wire`: pull the transceiver's SEN/STA low (2.2 kOhm to GND) so it
 *     always transmits; the C165 then hears its own echo, like a K-line ECU, and
 *     the K-line pair (LOADK + MINIMONK) runs on one port. Not yet bench-tested.
 * - **No bus setup.** The reset configuration (SYSCON 0x0E00, BUSCON0 0x0680)
 *   already maps the flash; it shows at 0x040000 (and every 0x40000 above it:
 *   only A0-A17 reach it). 0x000000 is the boot ROM while the BSL runs.
 * - **No XRAM.** Stubs and the data buffer live in internal RAM below MiniMon
 *   (which owns 0xFA00-0xFBE7): ID/erase stub at 0xF600, programmer at 0xF700,
 *   data at 0xF800.
 */
import { assertBundleIntegrity, type BundleLoader } from './bundle-loader.js';
import { performHandshake } from './handshake.js';
import { flattenIntelHex, parseIntelHex } from './intel-hex.js';
import { MinimonClient } from './minimon.js';
import type { BootmodeProgressFn } from './session.js';
import type { BootmodeTransport } from './transport-interface.js';

export const C165_BSL_ID = 0xb5;

/** Where the flash shows in the C165's address space during the BSL, and its size. */
export const TV_FLASH_BASE = 0x040000;
export const TV_FLASH_SIZE = 0x40000;

/** AM29F200BB (bottom boot) sector map, offsets within the chip. */
export const AM29F200BB_SECTORS: readonly { index: number; start: number; size: number }[] = [
  { index: 0, start: 0x00000, size: 0x4000 },
  { index: 1, start: 0x04000, size: 0x2000 },
  { index: 2, start: 0x06000, size: 0x2000 },
  { index: 3, start: 0x08000, size: 0x8000 },
  { index: 4, start: 0x10000, size: 0x10000 },
  { index: 5, start: 0x20000, size: 0x10000 },
  { index: 6, start: 0x30000, size: 0x10000 },
];

/** Autoselect IDs (word mode). */
export const AMD_MANUFACTURER_ID = 0x0001;
export const AM29F200BB_DEVICE_ID = 0x2257;

const STUB_ADDR = 0x00f600; // PROBE_STUB / ERASE_STUB (position-independent)
const PROGRAMMER_ADDR = 0x00f700; // C165_PROGRAMMER_STUB
const DATA_BUF = 0x00f800; // 512 bytes free up to MiniMon's registers at 0xFA00
const PROGRAM_CHUNK = 256;
const READ_CHUNK = 1024;

export type C165Link = 'split' | 'single-wire';

export interface C165SessionConfig {
  /** For `split`: a `SplitBootmodeTransport`. For `single-wire`: the bus adapter, with echo. */
  transport: BootmodeTransport;
  bundle: BundleLoader;
  link?: C165Link;
  /**
   * Send one 0x00 first to wake the sleeping module, then wait this long (ms)
   * before the BSL handshake. 0 = no wake byte (the C165 is already in its BSL).
   * Default 1500.
   */
  wakeMs?: number;
  /** BSL ID byte, default 0xB5. */
  expectedBslId?: number;
  /** MiniMon is already running from an earlier call: skip wake and handshake. */
  attached?: boolean;
  skipIntegrityCheck?: boolean;
  loaderInterByteDelayMs?: number;
}

/** The MiniMon calls the C165 flash code needs (MinimonClient has them). */
export interface MinimonLike {
  readWord(addr: number): Promise<number>;
  readBlock(addr: number, length: number): Promise<Uint8Array>;
  writeBlock(addr: number, data: Uint8Array): Promise<void>;
  callFunction(address: number, registers: ReadonlyArray<number>, timeoutMs?: number): Promise<number[]>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function blob(bundle: BundleLoader, name: string): Promise<Uint8Array> {
  return flattenIntelHex(parseIntelHex(new TextDecoder().decode(await bundle.getBlob(name))));
}

/**
 * Wake the module, run the BSL handshake with the MiniMon pair for the link,
 * and return a MiniMon client. Needs a fresh power-up with the boot pad held
 * through the wake byte (unless `attached`).
 */
export async function connectC165(cfg: C165SessionConfig, onProgress?: BootmodeProgressFn): Promise<MinimonClient> {
  const link = cfg.link ?? 'split';
  if (!cfg.skipIntegrityCheck) {
    onProgress?.({ stage: 'integrity', message: 'verifying bundled MiniMon blobs' });
    await assertBundleIntegrity(cfg.bundle);
  }
  const minimon = new MinimonClient(cfg.transport);
  if (cfg.attached) {
    await minimon.testComm();
    return minimon;
  }
  const wakeMs = cfg.wakeMs ?? 1500;
  if (wakeMs > 0) {
    onProgress?.({ stage: 'handshake-primary', message: `waking the module (one 0x00, then ${wakeMs} ms)` });
    cfg.transport.flushInput();
    await cfg.transport.write(new Uint8Array([0x00]));
    await sleep(wakeMs);
    let heard: Uint8Array | null = null;
    try {
      heard = await cfg.transport.read(1, 50);
    } catch {
      /* silence: the C165 is in its BSL, waiting for the 0x00 */
    }
    if (heard) {
      throw new Error(
        `the module answered the wake byte (0x${heard[0]!.toString(16).padStart(2, '0')}): its firmware booted, ` +
          'so the boot pad was not held through the wake byte. Power-cycle with the pad shorted and try again.',
      );
    }
  }
  const [primary, secondary] =
    link === 'split'
      ? [await blob(cfg.bundle, 'LOAD.hex'), await blob(cfg.bundle, 'MINIMON.hex')]
      : [await blob(cfg.bundle, 'LOADK.hex'), await blob(cfg.bundle, 'MINIMONK.hex')];
  await performHandshake(cfg.transport, {
    expectedIdByte: cfg.expectedBslId ?? C165_BSL_ID,
    primaryLoader: primary,
    secondaryLoader: secondary,
    interByteDelayMs: cfg.loaderInterByteDelayMs,
    onProgress: (stage, byte, total) =>
      onProgress?.({
        stage: stage === 'primary' ? 'handshake-primary' : 'handshake-secondary',
        message: `loader byte ${byte}/${total}`,
        fraction: byte / total,
      }),
  });
  await minimon.testComm();
  return minimon;
}

export interface C165BusState {
  syscon: number;
  buscon0: number;
  rp0h: number;
  /** The first 8 bytes at the flash window (a C166 image starts FA 00 xx xx: JMPS). */
  head: Uint8Array;
}

/** Read the bus registers the reset left, and the start of the flash window. */
export async function readC165BusState(mm: MinimonLike): Promise<C165BusState> {
  return {
    syscon: await mm.readWord(0x00ff12),
    buscon0: await mm.readWord(0x00ff0c),
    rp0h: await mm.readWord(0x00f108),
    head: await mm.readBlock(TV_FLASH_BASE, 8),
  };
}

export interface ReadC165Options {
  /** Offset within the flash (default 0) and length (default the whole 256 KB). */
  offset?: number;
  length?: number;
  /** Read every block twice and compare (default true). */
  doubleRead?: boolean;
}

/** Read the flash. Read-only: no stub, no flash command. */
export async function readC165Flash(
  mm: MinimonLike,
  opts: ReadC165Options = {},
  onProgress?: BootmodeProgressFn,
): Promise<Uint8Array> {
  const offset = opts.offset ?? 0;
  const length = opts.length ?? TV_FLASH_SIZE - offset;
  if (offset < 0 || length < 0 || offset + length > TV_FLASH_SIZE) throw new RangeError('read outside the 256 KB flash');
  const doubleRead = opts.doubleRead ?? true;
  const out = new Uint8Array(length);
  onProgress?.({ stage: 'read', message: `reading ${length / 1024} KB`, fraction: 0 });
  for (let off = 0; off < length; off += READ_CHUNK) {
    const len = Math.min(READ_CHUNK, length - off);
    const addr = TV_FLASH_BASE + offset + off;
    let got: Uint8Array | null = null;
    for (let tries = 0; tries < 3 && !got; tries++) {
      const a = await mm.readBlock(addr, len);
      if (!doubleRead) got = a;
      else {
        const b = await mm.readBlock(addr, len);
        if (a.every((x, i) => x === b[i])) got = a;
      }
    }
    if (!got) throw new Error(`two reads of 0x${(offset + off).toString(16)} kept differing (3 tries): check the link`);
    out.set(got, off);
    onProgress?.({ stage: 'read', message: `read ${off + len}/${length}`, fraction: (off + len) / length });
  }
  onProgress?.({ stage: 'done', message: 'read complete', fraction: 1 });
  return out;
}

export interface C165FlashId {
  manufacturer: number;
  device: number;
  /** AMD AM29F200BB: writes reach the chip and the sector map is right. */
  isAm29f200bb: boolean;
}

/**
 * Read the flash chip's ID with the AMD autoselect command (PROBE_STUB).
 * Writes only command cycles, no data. A wrong ID means writes don't reach
 * the chip (or it's another chip): never erase after that.
 */
export async function identifyC165Flash(mm: MinimonLike, bundle: BundleLoader): Promise<C165FlashId> {
  await mm.writeBlock(STUB_ADDR, await blob(bundle, 'PROBE_STUB.hex'));
  const seg = TV_FLASH_BASE >>> 16;
  const r = await mm.callFunction(STUB_ADDR, [0, 0, seg, seg, 0, 0, 0, 0], 5000);
  return {
    manufacturer: r[0]!,
    device: r[1]!,
    isAm29f200bb: r[0] === AMD_MANUFACTURER_ID && r[1] === AM29F200BB_DEVICE_ID,
  };
}

export interface WriteC165Options {
  /** Only these sector indexes (0-6); default: the sectors where `image` differs from `current`, else all. */
  sectors?: readonly number[];
  /** The flash as it is now (a verified read): only differing sectors are written. */
  current?: Uint8Array;
  /** Skip the read-back of the written sectors (not recommended). */
  skipVerify?: boolean;
}

/** Which sectors a write touches. */
export function planC165Write(image: Uint8Array, opts: WriteC165Options = {}): number[] {
  if (image.length !== TV_FLASH_SIZE) throw new Error(`a TV module image is ${TV_FLASH_SIZE} bytes (got ${image.length})`);
  if (opts.sectors) {
    for (const s of opts.sectors) if (!AM29F200BB_SECTORS[s]) throw new RangeError(`no sector ${s} (0-6)`);
    return [...new Set(opts.sectors)].sort((a, b) => a - b);
  }
  if (opts.current) {
    if (opts.current.length !== TV_FLASH_SIZE) throw new Error('`current` must be a full 256 KB read');
    return AM29F200BB_SECTORS.filter((s) => {
      for (let i = s.start; i < s.start + s.size; i++) if (image[i] !== opts.current![i]) return true;
      return false;
    }).map((s) => s.index);
  }
  return AM29F200BB_SECTORS.map((s) => s.index);
}

/**
 * Erase and program sectors, then read them back. Checks the chip ID first and
 * stops before erasing anything if it's wrong. Destructive: the caller must have
 * a verified backup. If it fails part-way, the BSL still works (it's silicon),
 * so the module can be rewritten from the backup.
 */
export async function writeC165Flash(
  mm: MinimonLike,
  bundle: BundleLoader,
  image: Uint8Array,
  opts: WriteC165Options = {},
  onProgress?: BootmodeProgressFn,
): Promise<{ sectors: number[]; verified: boolean }> {
  const sectors = planC165Write(image, opts);
  if (sectors.length === 0) {
    onProgress?.({ stage: 'done', message: 'nothing to write: the image matches the flash', fraction: 1 });
    return { sectors, verified: true };
  }

  onProgress?.({ stage: 'unlock', message: 'reading the flash chip ID' });
  const id = await identifyC165Flash(mm, bundle);
  if (!id.isAm29f200bb) {
    throw new Error(
      `flash ID is mfr 0x${id.manufacturer.toString(16).padStart(4, '0')} dev 0x${id.device.toString(16).padStart(4, '0')}, ` +
        'not AMD AM29F200BB (0x0001/0x2257): writes are not reaching the chip. Nothing was erased.',
    );
  }

  const erase = await blob(bundle, 'ERASE_STUB.hex');
  const programmer = await blob(bundle, 'C165_PROGRAMMER_STUB.hex');
  onProgress?.({ stage: 'driver-upload', message: 'uploading the erase and programmer stubs' });
  await mm.writeBlock(STUB_ADDR, erase);
  await mm.writeBlock(PROGRAMMER_ADDR, programmer);

  const total = sectors.reduce((n, i) => n + AM29F200BB_SECTORS[i]!.size, 0);
  let done = 0;
  for (const i of sectors) {
    const s = AM29F200BB_SECTORS[i]!;
    const seg = (TV_FLASH_BASE + s.start) >>> 16;
    onProgress?.({ stage: 'erase', message: `erasing sector ${i} (0x${s.start.toString(16)}, ${s.size / 1024} KB)`, fraction: done / total });
    const er = await mm.callFunction(STUB_ADDR, [0, s.start & 0xffff, seg, seg, 0, 0, 0, 0], 30_000);
    if (er[7] !== 0) {
      throw new Error(`erasing sector ${i} failed (R15=${er[7]}: 1 = the chip timed out, 2 = not blank after erase)`);
    }
    for (let off = s.start; off < s.start + s.size; off += PROGRAM_CHUNK) {
      const chunk = image.subarray(off, off + PROGRAM_CHUNK);
      if (!chunk.every((b) => b === 0xff)) {
        await mm.writeBlock(DATA_BUF, chunk);
        const r = await mm.callFunction(
          PROGRAMMER_ADDR,
          [0, chunk.length, DATA_BUF & 0xffff, DATA_BUF >>> 16, (TV_FLASH_BASE + off) >>> 16, (TV_FLASH_BASE + off) & 0xffff, 0, 0],
          10_000,
        );
        if (r[7] !== 0) {
          const why = r[7] === 1 ? 'the chip timed out (DQ5)' : r[7] === 2 ? 'read-back differs' : 'no answer from the chip';
          // R8 = the failing offset within the destination segment
          const at = ((((TV_FLASH_BASE + off) >>> 16) << 16) | r[0]!) - TV_FLASH_BASE;
          throw new Error(`programming flash offset 0x${at.toString(16)} failed: ${why}`);
        }
      }
      done += chunk.length;
      onProgress?.({ stage: 'program', message: `sector ${i}: 0x${(off + chunk.length).toString(16)}`, fraction: done / total });
    }
  }

  let verified = false;
  if (!opts.skipVerify) {
    let checked = 0;
    for (const i of sectors) {
      const s = AM29F200BB_SECTORS[i]!;
      const got = await readC165Flash(mm, { offset: s.start, length: s.size, doubleRead: false });
      const bad = got.findIndex((b, k) => b !== image[s.start + k]);
      if (bad >= 0) {
        throw new Error(
          `verify: 0x${(s.start + bad).toString(16)} reads 0x${got[bad]!.toString(16).padStart(2, '0')}, ` +
            `wrote 0x${image[s.start + bad]!.toString(16).padStart(2, '0')}`,
        );
      }
      checked += s.size;
      onProgress?.({ stage: 'verify', message: `verified sector ${i}`, fraction: checked / total });
    }
    verified = true;
  }
  onProgress?.({ stage: 'done', message: `wrote sector${sectors.length > 1 ? 's' : ''} ${sectors.join(', ')}`, fraction: 1 });
  return { sectors, verified };
}
