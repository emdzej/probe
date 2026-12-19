/**
 * DS2 telegrams of the MSS52 / MSS54 / MSS54HP, as BMW's flash SGBD (12MSS54.PRG, and 10MSS54.prg for the MSS52)
 * sends them. Requests are written without the trailing XOR byte; the transport appends it and returns the whole
 * response frame `R` (R[0] address, R[1] length, R[2] status, R[3..] data, R[len-1] XOR).
 *
 * Link behaviour follows the SGBD and EDIABAS:
 * - a telegram that gets no or a broken answer is sent at most twice more (EDIABAS `xreps 2`); an erase is
 *   never repeated, because the ECU may still be erasing;
 * - while the ECU answers BUSY (0xA1) the identical telegram is sent again (capped here, BMW has no cap);
 * - erase, write and end responses carry a PROGRESULT code in R[8].
 */

import { decodeFrame } from '@emdzej/probe-nfs-directmode';
import type { DirectModeTransport } from '@emdzej/probe-nfs-directmode';

export const MSS5X_DS2_ADDRESS = 0x12;

export const DS2_OK = 0xa0;
export const DS2_BUSY = 0xa1;

const STATUS_TEXT: Record<number, string> = {
  0xa0: 'OKAY',
  0xa1: 'BUSY',
  0xa2: 'ERROR_SG_REJECTED',
  0xb0: 'ERROR_SG_PARAMETER',
  0xb1: 'ERROR_SG_FUNCTION',
  0xb2: 'ERROR_SG_NUMBER',
  0xff: 'ERROR_SG_NACK',
};

export function statusText(status: number): string {
  return STATUS_TEXT[status] ?? `ERROR_SG_UNBEKANNTES_STATUSBYTE (0x${hex(status, 2)})`;
}

/** PROGRESULT: the result code in R[8] of erase, write and end/status responses. */
export const PROGRESULT: Readonly<Record<number, string>> = {
  0x01: 'programming OK',
  0x02: 'programming not OK',
  0x03: 'memory cell not erased',
  0x04: 'copying or saving the AIF not possible',
  0x05: 'copying or saving the ZIF not possible',
  0x06: 'programming voltage too low / boot-mode field full',
  0x07: 'program programming session active',
  0x08: 'data programming session active',
  0x09: 'BRIF hardware reference implausible',
  0x0a: 'ZIF program reference implausible',
  0x0b: 'program and hardware reference do not match',
  0x0c: 'program incomplete',
  0x0d: 'DIF data reference implausible',
  0x0e: 'program and data reference do not match',
  0x0f: 'data incomplete',
};

export function progResultText(code: number): string {
  return PROGRESULT[code] ?? `unknown result 0x${hex(code, 2)}`;
}

/** Erase and write succeed on 0x01 or any code from 0x80 up (BMW's WinKFP rule). */
export function writeResultOk(code: number): boolean {
  return code === 0x01 || code >= 0x80;
}

/** The end/status telegram fails only on these codes (BMW's WinKFP rule). */
export const END_RESULT_ERRORS: ReadonlySet<number> = new Set([0x02, 0x03, 0x04, 0x05, 0x06, 0x09]);

/**
 * Key for a seed frame, as BMW's SEED_KEY job computes it: for i = 0..3,
 * key[i] = R[0x12+i] + R[0x29+i] + R[(Z+i) mod 46], indices into the whole response frame.
 * Z is the number sent in the seed request (BMW: current second mod 46, so 0..45).
 */
export function seedKey(frame: Uint8Array, z: number): Uint8Array {
  if (!Number.isInteger(z) || z < 0 || z > 45) throw new RangeError(`Z must be 0..45 (got ${z})`);
  if (frame.length < 46) throw new Mss5xError(`seed frame too short (${frame.length} bytes)`, 'seed', frame);
  const key = new Uint8Array(4);
  for (let i = 0; i < 4; i++) key[i] = (frame[0x12 + i]! + frame[0x29 + i]! + frame[(z + i) % 46]!) & 0xff;
  return key;
}

export class Mss5xError extends Error {
  constructor(
    message: string,
    public readonly stage: string,
    public readonly response?: Uint8Array,
  ) {
    super(message);
    this.name = 'Mss5xError';
  }
}

/** Pointers in the `0D` system-address table: frame offsets of 3-byte big-endian addresses. */
export const SYSTEM_TABLE = {
  programmingVoltage: 0x03,
  dataReference: 0x30,
  zifBackup: 0x33,
  eraseDuration: 0x36,
  hardwareReference: 0x39,
  zif: 0x3c,
  aif: 0x3f,
  maxTelegramLength: 0x42,
  manufacturingDate: 0x45,
  baudTable: 0x48,
} as const;
export type SystemTableEntry = keyof typeof SYSTEM_TABLE;

export interface LinkOptions {
  /** Repeats after no or a broken answer (EDIABAS `xreps`). Default 2. */
  repeats?: number;
  /** Cap on BUSY resends. Default 10 000 (BMW has none). */
  maxBusy?: number;
  /** Pause between BUSY resends, ms. Default 10. */
  busyDelayMs?: number;
  /** Response timeout restored after an erase, ms. Default 5000 (the SGBD uses 1000; the web line runs at 5000). */
  timeoutMs?: number;
  /** Response timeout while an erase runs, ms. Default 120 000. */
  eraseTimeoutMs?: number;
  /** Called with every request and response, for logs. */
  trace?: (dir: 'tx' | 'rx', frame: Uint8Array) => void;
}

export interface FlashResponse {
  /** Address echoed in R[4..6]. */
  address: number;
  /** Byte count in R[7]. */
  count: number;
  /** PROGRESULT code in R[8]. */
  result: number;
  frame: Uint8Array;
}

export interface ReferenceFields {
  /** R[3]: 0xFF when the field was never written. */
  status: number;
  /** 3-character control-unit ID (e.g. "211"). */
  sgKennung: string;
  /** 5-character project (e.g. "32200"). */
  projekt: string;
  programmStand?: string;
  datensatz?: string;
  bmwHw?: string;
  bmwPst?: string;
  /** sgKennung + projekt + programmStand: compare with BMW's `ZL_REFERENZ`. */
  reference: string;
  raw: Uint8Array;
}

export interface IdentFields {
  bmwPartNumber: string;
  hardwareNumber: string;
  codingIndex: string;
  diagIndex: string;
  busIndex: string;
  week: string;
  year: string;
  supplierNumber: string;
  softwareNumber: string;
  aiNumber: string;
  productionNumber: string;
  raw: Uint8Array;
}

export class Mss5xLink {
  private readonly o: Required<Omit<LinkOptions, 'trace'>> & Pick<LinkOptions, 'trace'>;
  private table: Uint8Array | null = null;

  constructor(
    private readonly transport: DirectModeTransport,
    options: LinkOptions = {},
  ) {
    this.o = {
      repeats: options.repeats ?? 2,
      maxBusy: options.maxBusy ?? 10_000,
      busyDelayMs: options.busyDelayMs ?? 10,
      timeoutMs: options.timeoutMs ?? 5000,
      eraseTimeoutMs: options.eraseTimeoutMs ?? 120_000,
      trace: options.trace,
    };
  }

  /** One telegram, repeated only on a missing or broken answer. Returns the full response frame. */
  async send(payload: Uint8Array, opts: { repeats?: number } = {}): Promise<Uint8Array> {
    const request = new Uint8Array(payload.length + 2);
    request[0] = MSS5X_DS2_ADDRESS;
    request[1] = payload.length + 3;
    request.set(payload, 2);
    const repeats = opts.repeats ?? this.o.repeats;
    let last: unknown;
    for (let attempt = 0; attempt <= repeats; attempt++) {
      try {
        this.o.trace?.('tx', request);
        const frame = await this.transport.transact(request);
        this.o.trace?.('rx', frame);
        if (frame.length < 4 || frame[0] !== MSS5X_DS2_ADDRESS) {
          throw new Error(`bad response header ${hexBytes(frame.subarray(0, 4))}`);
        }
        decodeFrame(frame);
        return frame;
      } catch (err) {
        last = err;
      }
    }
    throw new Mss5xError(`no valid answer to ${hexBytes(payload)}: ${(last as Error)?.message}`, 'link');
  }

  /** Send, resending the identical telegram while the ECU answers BUSY. Throws unless the final status is OKAY. */
  async request(payload: Uint8Array, stage: string, opts: { repeats?: number } = {}): Promise<Uint8Array> {
    for (let i = 0; ; i++) {
      const frame = await this.send(payload, opts);
      const status = frame[2]!;
      if (status === DS2_BUSY) {
        if (i >= this.o.maxBusy) throw new Mss5xError(`${stage}: ECU still busy after ${i} tries`, stage, frame);
        if (this.o.busyDelayMs > 0) await sleep(this.o.busyDelayMs);
        continue;
      }
      if (status !== DS2_OK) throw new Mss5xError(`${stage}: ${statusText(status)}`, stage, frame);
      return frame;
    }
  }

  // ── reading ────────────────────────────────────────────────────────

  /** `06 <segment> <addr> <n>`: n bytes from a 24-bit DS2 address. The flash SGBD always uses segment 0. */
  async readMemory(address: number, length: number, segment = 0): Promise<Uint8Array> {
    if (length < 1 || length > 0xff) throw new RangeError(`read length must be 1..255 (got ${length})`);
    const frame = await this.request(
      new Uint8Array([0x06, segment, (address >> 16) & 0xff, (address >> 8) & 0xff, address & 0xff, length]),
      'read',
    );
    const data = frame.subarray(3, frame.length - 1);
    if (data.length < length) {
      throw new Mss5xError(`read 0x${hex(address, 6)}: got ${data.length} of ${length} bytes`, 'read', frame);
    }
    return data.slice(0, length);
  }

  /** The `0D` system-address table frame (cached for the session). */
  async systemTable(): Promise<Uint8Array> {
    if (!this.table) this.table = await this.request(new Uint8Array([0x0d]), 'system table');
    return this.table;
  }

  async pointer(entry: SystemTableEntry): Promise<number> {
    const t = await this.systemTable();
    const i = SYSTEM_TABLE[entry];
    if (t.length < i + 4) throw new Mss5xError(`system table too short for ${entry}`, 'system table', t);
    return (t[i]! << 16) | (t[i + 1]! << 8) | t[i + 2]!;
  }

  /** Response frame of a read through a system-table pointer (fields are sliced from it like the SGBD does). */
  private async readThrough(entry: SystemTableEntry, length: number): Promise<Uint8Array> {
    const p = await this.pointer(entry);
    return this.request(
      new Uint8Array([0x06, 0x00, (p >> 16) & 0xff, (p >> 8) & 0xff, p & 0xff, length]),
      entry,
    );
  }

  async ident(): Promise<IdentFields> {
    const r = await this.request(new Uint8Array([0x00]), 'ident');
    const s = (a: number, b: number) => ascii(r, a, b);
    return {
      bmwPartNumber: s(0x03, 0x09),
      hardwareNumber: s(0x0a, 0x0b),
      codingIndex: s(0x0c, 0x0d),
      diagIndex: s(0x0e, 0x0f),
      busIndex: s(0x10, 0x11),
      week: s(0x12, 0x13),
      year: s(0x14, 0x15),
      supplierNumber: s(0x16, 0x1f),
      softwareNumber: s(0x20, 0x21),
      aiNumber: s(0x22, 0x23),
      productionNumber: s(0x24, 0x2c),
      raw: r,
    };
  }

  /** ZIF (program reference); `backup` reads the ZIF backup copy. */
  async zif(backup = false): Promise<ReferenceFields> {
    const r = await this.readThrough(backup ? 'zifBackup' : 'zif', 0x46);
    const f = referenceFields(r, true);
    f.bmwHw = backup ? ascii(r, 0x0f, 0x15) : ascii(r, 0x27, 0x2d);
    f.bmwPst = backup ? ascii(r, 0x16, 0x1c) : ascii(r, 0x3c, 0x42);
    return f;
  }

  /** DIF data reference. */
  async dataReference(): Promise<ReferenceFields> {
    const r = await this.readThrough('dataReference', 0x10);
    const f = referenceFields(r, true);
    f.datensatz = ascii(r, 15, 18);
    return f;
  }

  /** BRIF hardware reference. */
  async hardwareReference(): Promise<ReferenceFields> {
    return referenceFields(await this.readThrough('hardwareReference', 0x10), false);
  }

  /** Largest data length one write telegram may carry (BMW's BLOCKLAENGE_MAX). */
  async maxWriteData(): Promise<number> {
    const r = await this.readThrough('maxTelegramLength', 1);
    const b = r[3]!;
    return b > 9 ? b - 9 : b;
  }

  /** Raw erase-duration byte (pointer named LOESCHDAUER in BMW's diagnosis SGBD; unit unconfirmed). */
  async eraseDuration(): Promise<number> {
    return (await this.readThrough('eraseDuration', 1))[3]!;
  }

  /** Bauds from the ECU's own table (BMW's BAUDRATEN_LESEN), in table order. */
  async supportedBauds(): Promise<number[]> {
    const t = await this.systemTable();
    if (t[1]! < 0x4c) return [];
    const base = await this.pointer('baudTable');
    const out: number[] = [];
    for (let n = 0; n < 16; n++) {
      const r = await this.readMemory(base + 3 * n, 3);
      if (r[0] === 0xff && r[1] === 0xff && r[2] === 0xff) break;
      out.push((r[0]! << 16) | (r[1]! << 8) | r[2]!);
    }
    return out;
  }

  /** `0A`: checksum status bits (0 boot master, 1 program master, 2 data master, 4/5/6 the same for the slave). */
  async checksumStatus(): Promise<number> {
    return (await this.request(new Uint8Array([0x0a]), 'checksum status'))[3]!;
  }

  // ── programming ────────────────────────────────────────────────────

  /**
   * Seed/key login (`90 'BMW' Z`, then `90 K0..K3`). Returns false when the ECU answers that it is already
   * unlocked. Z defaults to BMW's choice, the current second mod 46.
   */
  async login(z = new Date().getSeconds() % 46): Promise<boolean> {
    const seed = await this.request(new Uint8Array([0x90, 0x42, 0x4d, 0x57, z]), 'seed');
    if (seed[1] === 5 && seed[3] === 0) return false;
    if (seed[1] !== 46) throw new Mss5xError(`seed frame length 0x${hex(seed[1]!, 2)}, expected 0x2E`, 'seed', seed);
    const key = seedKey(seed, z);
    const ack = await this.send(new Uint8Array([0x90, ...key]), { repeats: 0 });
    if (ack[2] !== DS2_OK) throw new Mss5xError(`key rejected: ${statusText(ack[2]!)}`, 'key', ack);
    return true;
  }

  /** `07 0F <addr> 00`: programming status / end. Throws on the codes BMW treats as errors. */
  async programmingEnd(address: number): Promise<FlashResponse> {
    const r = flashResponse(await this.request(prog(0x0f, address, 0), 'end'));
    if (END_RESULT_ERRORS.has(r.result)) {
      throw new Mss5xError(`end @0x${hex(address, 6)}: ${progResultText(r.result)}`, 'end', r.frame);
    }
    return r;
  }

  /** `07 06 <addr> 00`: erase. Sent once, waited for with the long erase timeout (or `timeoutMs`). */
  async erase(address: number, timeoutMs = this.o.eraseTimeoutMs): Promise<FlashResponse> {
    await this.transport.setSessionTimeout(timeoutMs);
    let r: FlashResponse;
    try {
      r = flashResponse(await this.request(prog(0x06, address, 0), 'erase', { repeats: 0 }));
    } finally {
      await this.transport.setSessionTimeout(this.o.timeoutMs);
    }
    if (!writeResultOk(r.result)) {
      throw new Mss5xError(`erase @0x${hex(address, 6)}: ${progResultText(r.result)}`, 'erase', r.frame);
    }
    return r;
  }

  /** `07 02 <addr> <n> <data>`: program n bytes. */
  async write(address: number, data: Uint8Array): Promise<FlashResponse> {
    if (data.length < 1 || data.length > 246) throw new RangeError(`write length must be 1..246 (got ${data.length})`);
    const payload = new Uint8Array(6 + data.length);
    payload.set(prog(0x02, address, data.length));
    payload.set(data, 6);
    const r = flashResponse(await this.request(payload, 'write'));
    // Echo checks (BMW's SGBD makes none; karter16's tool expects the next address): the reply must name the write
    // and point at this block's start or just past it.
    if (r.frame[3] !== 0x02 || (r.address !== address && r.address !== ((address + data.length) & 0xffffff))) {
      throw new Mss5xError(
        `write @0x${hex(address, 6)}: unexpected reply ${hexBytes(r.frame.subarray(3, 9))}`,
        'write',
        r.frame,
      );
    }
    if (!writeResultOk(r.result)) {
      throw new Mss5xError(`write @0x${hex(address, 6)}: ${progResultText(r.result)}`, 'write', r.frame);
    }
    if (r.count !== data.length) {
      throw new Mss5xError(
        `write @0x${hex(address, 6)}: ECU took ${r.count} of ${data.length} bytes`,
        'write',
        r.frame,
      );
    }
    return r;
  }

  /**
   * `91 <baud> 03`: ask the ECU to change baud (it answers at the old one), then follow with the interface.
   * BMW only does this with an EDIC interface; with other cables it is untested.
   */
  async switchBaud(baud: number): Promise<void> {
    await this.request(new Uint8Array([0x91, (baud >> 16) & 0xff, (baud >> 8) & 0xff, baud & 0xff, 0x03]), 'baud');
    await sleep(50);
    await this.transport.reconfigureBaud(baud);
  }
}

function prog(sub: number, address: number, n: number): Uint8Array {
  return new Uint8Array([0x07, sub, (address >> 16) & 0xff, (address >> 8) & 0xff, address & 0xff, n]);
}

function flashResponse(frame: Uint8Array): FlashResponse {
  if (frame.length < 10) throw new Mss5xError(`flash response too short (${frame.length} bytes)`, 'flash', frame);
  return {
    address: (frame[4]! << 16) | (frame[5]! << 8) | frame[6]!,
    count: frame[7]!,
    result: frame[8]!,
    frame,
  };
}

function referenceFields(r: Uint8Array, withStand: boolean): ReferenceFields {
  const sgKennung = ascii(r, 3, 5);
  const projekt = ascii(r, 6, 10);
  const programmStand = withStand ? ascii(r, 11, 14) : undefined;
  return {
    status: r[3]!,
    sgKennung,
    projekt,
    programmStand,
    reference: sgKennung + projekt + (programmStand ?? ''),
    raw: r,
  };
}

function ascii(r: Uint8Array, from: number, to: number): string {
  let s = '';
  for (let i = from; i <= to && i < r.length - 1; i++) s += String.fromCharCode(r[i]!);
  return s;
}

function hex(n: number, w: number): string {
  return n.toString(16).toUpperCase().padStart(w, '0');
}

function hexBytes(b: Uint8Array): string {
  return Array.from(b, (x) => hex(x, 2)).join(' ');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
