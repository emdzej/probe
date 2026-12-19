/**
 * A synthetic MSS5x on the DS2 line, for tests and offline demos. It answers the telegrams in `protocol.ts` the
 * way BMW's flash SGBD expects: a `0D` system-address table with pointers to ident/reference fields, seed/key
 * login, an erase that clears the addressed kind of block on both processors and answers BUSY first, writes that
 * can only clear bits, and the `0A` checksum status.
 *
 * Everything it holds is made up; nothing here comes from a real DME.
 */

import { encodeFrame } from '@emdzej/probe-nfs-directmode';
import { seedKey } from './protocol.js';
import { dataCrc } from './checksum.js';
import type { DirectModeTransport } from '@emdzej/probe-nfs-directmode';
import { DATA_BLOCK_SIZE, MSS5X_VARIANTS, PROGRAM_BLOCK_SIZE, splitDs2Address, type Mss5xVariant } from './layout.js';

const INFO_BASE = 0x0f0000; // where the mock keeps its pointer targets (outside the blocks it models)

export interface MockEcuOptions {
  variant: Mss5xVariant;
  /** 12-character programming reference, e.g. "211322000701". */
  reference: string;
  /** Data blocks per processor (MSS54HP: 1 or 2). */
  dataBlocks?: number;
  /** ECU maximum telegram length (BLOCKLAENGE_MAX reads this; data per write = value − 9). */
  maxTelegramLength?: number;
  /** BUSY answers before an erase completes. */
  eraseBusy?: number;
  /** Start unlocked (seed request answers "already unlocked"). */
  unlocked?: boolean;
  /** Bauds the ECU lists. */
  bauds?: number[];
  /**
   * Whether ending programming (`07 0F` after data writes) stores the data CRC at 0x3FFC itself. BMW's files carry
   * the CRC in their block-end records, so a real DME isn't expected to; default false.
   */
  computesDataCrc?: boolean;
}

export interface MockTelegram {
  request: Uint8Array;
  response: Uint8Array;
}

export class MockMss5x implements DirectModeTransport {
  readonly log: MockTelegram[] = [];
  /** Flash per processor and kind; erased = 0xFF. */
  readonly flash: Record<'master' | 'slave', { program: Uint8Array; data: Uint8Array }>;
  /** Image 0x0000-0x7FFF of each processor (boot sector, free identifiers, EEPROM emulation), read-only here. */
  readonly boot: Record<'master' | 'slave', Uint8Array> = {
    master: new Uint8Array(0x8000).fill(0xff),
    slave: new Uint8Array(0x8000).fill(0xff),
  };
  baud = 9600;
  timeoutMs = 1000;
  checksumBits = 0;
  private unlocked: boolean;
  private pendingSeed: { frame: Uint8Array; z: number } | null = null;
  private eraseBusyLeft = 0;
  private dataWritten = false;
  private readonly info = new Map<number, number>();
  private readonly table: Uint8Array;

  constructor(private readonly opts: MockEcuOptions) {
    const v = MSS5X_VARIANTS[opts.variant];
    const dataBlocks = opts.dataBlocks ?? v.dataBlocks;
    const mk = () => ({
      program: new Uint8Array(v.programBlocks * PROGRAM_BLOCK_SIZE).fill(0xff),
      data: new Uint8Array(dataBlocks * DATA_BLOCK_SIZE).fill(0xff),
    });
    this.flash = { master: mk(), slave: mk() };
    this.unlocked = opts.unlocked ?? false;

    // System table frame payload: status + bytes up to index 0x4A, pointers at the SGBD's offsets.
    const t = new Uint8Array(0x4c - 3).fill(0);
    const put = (frameIndex: number, addr: number) => {
      t[frameIndex - 3] = (addr >> 16) & 0xff;
      t[frameIndex - 2] = (addr >> 8) & 0xff;
      t[frameIndex - 1] = addr & 0xff;
    };
    const ref = opts.reference.padEnd(12, '0');
    const zif = asciiBytes(0x46, { 0: ref.slice(0, 3), 3: ref.slice(3, 8), 8: ref.slice(8, 12) });
    this.place(INFO_BASE + 0x000, zif);
    this.place(INFO_BASE + 0x100, zif); // backup copy
    this.place(INFO_BASE + 0x200, asciiBytes(0x10, { 0: ref.slice(0, 3), 3: ref.slice(3, 8), 8: ref.slice(8, 12), 12: '0001' }));
    this.place(INFO_BASE + 0x300, asciiBytes(0x10, { 0: ref.slice(0, 3), 3: ref.slice(3, 8) }));
    this.place(INFO_BASE + 0x400, new Uint8Array([opts.maxTelegramLength ?? 0x89]));
    this.place(INFO_BASE + 0x410, new Uint8Array([0x1e]));
    const bauds = opts.bauds ?? [9600, 125000];
    const bt = new Uint8Array(3 * (bauds.length + 1)).fill(0xff);
    bauds.forEach((b, i) => bt.set([(b >> 16) & 0xff, (b >> 8) & 0xff, b & 0xff], 3 * i));
    this.place(INFO_BASE + 0x500, bt);
    // The SGBD slices fields from the response frame: field byte k sits at R[3 + k], i.e. at pointer + k.
    put(0x3c, INFO_BASE + 0x000);
    put(0x33, INFO_BASE + 0x100);
    put(0x30, INFO_BASE + 0x200);
    put(0x39, INFO_BASE + 0x300);
    put(0x42, INFO_BASE + 0x400);
    put(0x36, INFO_BASE + 0x410);
    put(0x48, INFO_BASE + 0x500);
    this.table = t;
  }

  private place(addr: number, bytes: Uint8Array): void {
    bytes.forEach((b, i) => this.info.set(addr + i, b));
  }

  async transact(request: Uint8Array): Promise<Uint8Array> {
    const payload = request.subarray(2);
    const response = this.handle(payload);
    this.log.push({ request: request.slice(), response });
    return response;
  }

  async reconfigureBaud(newBaud: number): Promise<void> {
    this.baud = newBaud;
  }

  async setSessionTimeout(timeoutMs: number): Promise<void> {
    this.timeoutMs = timeoutMs;
  }

  /** Requests sent so far, without address and length bytes. */
  get sent(): Uint8Array[] {
    return this.log.map((t) => t.request.subarray(2));
  }

  private reply(status: number, data: ArrayLike<number> = []): Uint8Array {
    return encodeFrame(0x12, new Uint8Array([status, ...Array.from(data)]));
  }

  private handle(p: Uint8Array): Uint8Array {
    const cmd = p[0];
    switch (cmd) {
      case 0x00:
        return this.reply(0xa0, asciiBytes(0x2a, { 0: '7500000', 7: '01', 29: '15', 33: 'MOCK00001' }));
      case 0x0d:
        return this.reply(0xa0, this.table);
      case 0x0a:
        return this.reply(0xa0, [this.checksumBits]);
      case 0x06:
        return this.read(p);
      case 0x90:
        return this.login(p);
      case 0x91:
        return this.reply(0xa0);
      case 0x07:
        return this.program(p);
      default:
        return this.reply(0xb1);
    }
  }

  /** Whole-flash image of one processor as segments 0x05 / 0x0C read it: data at 0x8000, program at 0x10000. */
  fullImage(cpu: 'master' | 'slave'): Uint8Array {
    const len = MSS5X_VARIANTS[this.opts.variant].programBlocks === 4 ? 0x80000 : 0x40000;
    const img = new Uint8Array(len).fill(0xff);
    img.set(this.boot[cpu], 0);
    img.set(this.flash[cpu].data, 0x8000);
    img.set(this.flash[cpu].program.subarray(0, len - 0x10000), 0x10000);
    return img;
  }

  private read(p: Uint8Array): Uint8Array {
    const addr = (p[2]! << 16) | (p[3]! << 8) | p[4]!;
    const n = p[5]!;
    const seg = p[1]!;
    if (seg === 0x05 || seg === 0x0c) {
      const img = this.fullImage(seg === 0x05 ? 'master' : 'slave');
      if (addr + n > img.length) return this.reply(0xb0);
      return this.reply(0xa0, img.subarray(addr, addr + n));
    }
    if (seg !== 0) return this.reply(0xb0);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const b = this.byteAt(addr + i);
      if (b === undefined) return this.reply(0xb0);
      out.push(b);
    }
    return this.reply(0xa0, out);
  }

  private byteAt(addr: number): number | undefined {
    if (this.info.has(addr)) return this.info.get(addr);
    const loc = this.locate(addr);
    return loc ? loc.mem[loc.offset] : undefined;
  }

  private locate(addr: number): { mem: Uint8Array; offset: number } | null {
    const s = splitDs2Address(addr);
    if (!s) return null;
    const mem = this.flash[s.cpu][s.block];
    return s.offset < mem.length ? { mem, offset: s.offset } : null;
  }

  private login(p: Uint8Array): Uint8Array {
    if (p.length === 5 && p[1] === 0x42 && p[2] === 0x4d && p[3] === 0x57) {
      if (this.unlocked) return encodeFrame(0x12, new Uint8Array([0xa0, 0x00]));
      const body = new Uint8Array(46 - 3);
      body[0] = 0xa0;
      for (let i = 1; i < body.length; i++) body[i] = (i * 37 + 11) & 0xff;
      const frame = encodeFrame(0x12, body);
      this.pendingSeed = { frame, z: p[4]! };
      return frame;
    }
    if (p.length === 5 && this.pendingSeed) {
      const want = seedKey(this.pendingSeed.frame, this.pendingSeed.z);
      this.pendingSeed = null;
      if (want.every((b, i) => b === p[1 + i])) {
        this.unlocked = true;
        return this.reply(0xa0);
      }
      return this.reply(0xa2);
    }
    return this.reply(0xb0);
  }

  private program(p: Uint8Array): Uint8Array {
    const sub = p[1]!;
    const addr = (p[2]! << 16) | (p[3]! << 8) | p[4]!;
    const n = p[5]!;
    const answer = (result: number, count = n) =>
      this.reply(0xa0, [sub, (addr >> 16) & 0xff, (addr >> 8) & 0xff, addr & 0xff, count, result]);
    if (!this.unlocked) return this.reply(0xa2);
    if (sub === 0x0f) {
      if (this.dataWritten && (this.opts.computesDataCrc ?? false)) {
        for (const cpu of ['master', 'slave'] as const) {
          const d = this.flash[cpu].data;
          const crc = dataCrc(d);
          d[0x3ffc] = crc >> 8;
          d[0x3ffd] = crc & 0xff;
        }
        this.dataWritten = false;
      }
      return answer(0x01, 0);
    }
    if (sub === 0x06) {
      const s = splitDs2Address(addr);
      if (!s) return answer(0x02, 0);
      if (this.eraseBusyLeft === 0) this.eraseBusyLeft = (this.opts.eraseBusy ?? 2) + 1;
      this.eraseBusyLeft--;
      if (this.eraseBusyLeft > 0) return this.reply(0xa1);
      this.flash.master[s.block].fill(0xff);
      this.flash.slave[s.block].fill(0xff);
      return answer(0x01, 0);
    }
    if (sub === 0x02) {
      const data = p.subarray(6, 6 + n);
      if (data.length !== n) return this.reply(0xb0);
      for (let i = 0; i < n; i++) {
        const loc = this.locate(addr + i);
        if (!loc) return answer(0x02, i);
        if ((loc.mem[loc.offset]! & data[i]!) !== data[i]) return answer(0x03, i);
      }
      if (splitDs2Address(addr)?.block === 'data') this.dataWritten = true;
      for (let i = 0; i < n; i++) {
        const loc = this.locate(addr + i)!;
        loc.mem[loc.offset] = loc.mem[loc.offset]! & data[i]!;
      }
      // Like the reference tool expects from a real DME: the reply points just past the written bytes.
      const next = (addr + n) & 0xffffff;
      return this.reply(0xa0, [sub, (next >> 16) & 0xff, (next >> 8) & 0xff, next & 0xff, n, 0x01]);
    }
    return this.reply(0xb1);
  }
}

function asciiBytes(length: number, fields: Record<number, string>): Uint8Array {
  const out = new Uint8Array(length).fill(0x20);
  for (const [at, s] of Object.entries(fields)) {
    for (let i = 0; i < s.length; i++) out[Number(at) + i] = s.charCodeAt(i);
  }
  return out;
}
