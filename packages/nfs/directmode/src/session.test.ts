import { describe, it, expect, vi } from 'vitest';
import { fakeBms46 } from '../../flash-data/src/bms46-image.test-util.js';
import { readFlash, writeFlash, testReadBauds, probe } from './session.js';
import { encodeFrame } from './ds2.js';
import { deriveKey } from './seed-key.js';
import type { DirectModeTransport } from './transport-interface.js';

/**
 * A BMS46 as its own code behaves: 96-byte reads, 0x4000-0x7FFF only with segment 0x0F, SEED/KEY refused at first,
 * erase and write only once unlocked, flash that can only clear bits, 0x91 only in the boot loader (after an erase).
 */
class FakeBms46 implements DirectModeTransport {
  readonly requests: Uint8Array[] = [];
  refuseSeeds = 0;
  inBoot = false;
  /** Speeds the ECU switches to but where the line garbles everything. */
  noisy: number[] = [];
  ecuBaud = 9600;
  hostBaud = 9600;
  readonly written: number[] = [];
  private unlocked = false;
  private seedFrame: Uint8Array | null = null;
  constructor(
    readonly rom = fakeBms46(),
    private readonly hw = '61',
  ) {}

  async transact(r: Uint8Array): Promise<Uint8Array> {
    this.requests.push(r.slice());
    if (this.ecuBaud !== this.hostBaud) throw new Error('timeout');
    if (this.noisy.includes(this.hostBaud) && r[2] !== 0x91) throw new Error('garbled');
    const reply = (...b: number[]) => encodeFrame(r[0], new Uint8Array(b));
    const at = (r[4] << 16) | (r[5] << 8) | r[6];
    const op = (result: number) => reply(0xa0, r[3], r[4], r[5], r[6], r[7], result);
    const ident = new TextEncoder().encode(`1234567${this.hw}A345678`.padEnd(42, '0'));
    switch (r[2]) {
      case 0x00:
        return reply(0xa0, ...ident);
      case 0x06:
        if (r[3] === 0 && at >= 0x4000 && at < 0x8000) return reply(0xb0);
        return reply(0xa0, ...this.rom.subarray(at, at + Math.min(r[7], 96)));
      case 0x90:
        if (this.seedFrame) {
          this.unlocked = deriveKey(this.seedFrame, 7).every((k, i) => k === r[3 + i]);
          return this.unlocked ? reply(0xa0, 0) : reply(0xa2);
        }
        if (this.refuseSeeds-- > 0) return reply(0xa2);
        return (this.seedFrame = reply(0xa0, ...ident));
      case 0x07:
        if (!this.unlocked) return reply(0xa2);
        if (r[3] === 0x06) {
          this.inBoot = true;
          if (at >= 0x10000) {
            this.rom.fill(0xff, 0x4000, 0x8000);
            this.rom.fill(0xff, 0x10000, 0x3fd20);
            this.rom.fill(0xff, 0x3fff4);
          } else this.rom.fill(0xff, 0x8000, 0x10000);
        } else if (r[3] === 0x02) {
          this.written.push(this.hostBaud);
          for (let i = 0; i < r[7]; i++) {
            this.rom[at + i] &= r[8 + i];
            if (this.rom[at + i] !== r[8 + i]) return op(2);
          }
        }
        return op(1);
      case 0x91:
        if (!this.inBoot) return reply(0xff);
        this.ecuBaud = (r[3] << 16) | (r[4] << 8) | r[5];
        return reply(0xa0);
      default:
        return reply(0xff);
    }
  }
  async reconfigureBaud(baud: number) {
    this.hostBaud = baud;
  }
  async setSessionTimeout() {}
  get programming() {
    return this.requests.filter((r) => r[2] === 0x90 || r[2] === 0x07);
  }
}

describe('BMS46 session', () => {
  it('is recognised by its IDENT and read in full', async () => {
    const t = new FakeBms46();
    expect((await probe({ iface: t })).variant).toBe('BMS46');
    const { image, baud } = await readFlash({ iface: t }, { mode: 'full', readBaud: 38400 });
    expect(image).toEqual(t.rom);
    expect(baud).toBe(9600); // the running program refuses 0x91
    expect(t.programming).toHaveLength(0);
  });

  it('reads the calibration as the usual 32 KB partial, and swaps bytes on request', async () => {
    const t = new FakeBms46();
    const { image } = await readFlash({ iface: t }, { mode: 'calibration' });
    expect(image).toEqual(t.rom.slice(0x8010, 0x10010));
    const swapped = await readFlash({ iface: t }, { mode: 'calibration', swapBytes: true });
    expect([swapped.image[0], swapped.image[1]]).toEqual([image[1], image[0]]);
  });

  it('reads faster from the boot loader, and ends at 9600', async () => {
    const t = new FakeBms46();
    t.inBoot = true;
    const { image, baud } = await readFlash({ iface: t }, { mode: 'calibration', readBaud: 125000 });
    expect(baud).toBe(125000);
    expect(image).toEqual(t.rom.slice(0x8010, 0x10010));
    expect([t.ecuBaud, t.hostBaud]).toEqual([9600, 9600]);
    await expect(readFlash({ iface: t }, { mode: 'full', readBaud: 62500 })).rejects.toThrow(/62500/);
  });

  it('tests every speed without writing', async () => {
    const t = new FakeBms46();
    const program = await testReadBauds({ iface: t });
    expect(program.results.map((r) => r.result)).toEqual(['ok', ...Array(5).fill('refused')]);
    t.inBoot = true;
    t.noisy = [100000];
    const boot = await testReadBauds({ iface: t });
    expect(boot.results.map((r) => [r.baud, r.result])).toEqual([
      [9600, 'ok'], [19200, 'ok'], [38400, 'ok'], [50000, 'ok'], [100000, 'failed'], [125000, 'ok'],
    ]);
    expect(boot.error).toBeUndefined();
    expect([t.ecuBaud, t.hostBaud]).toEqual([9600, 9600]);
    expect(t.programming).toHaveLength(0);
  });

  it('writes at 9600 unless told otherwise, and switches only after the erase', async () => {
    const next = fakeBms46('F000T01X');
    for (const [writeBaud, noisy, at] of [[undefined, [], 9600], [38400, [], 38400], [38400, [38400], 9600]] as const) {
      const t = new FakeBms46();
      t.noisy = [...noisy];
      const r = await writeFlash(next, { iface: t }, { mode: 'full', writeBaud });
      expect([r.verified, r.baud]).toEqual([true, at]);
      expect(new Set(t.written)).toEqual(new Set([at]));
      expect([t.ecuBaud, t.hostBaud]).toEqual([9600, 9600]);
    }
  });

  it.each(['full', 'partial'])('writes only the calibration from a %s file', async (kind) => {
    const t = new FakeBms46();
    const before = t.rom.slice();
    const next = fakeBms46('F000T01X');
    const file = kind === 'full' ? next : next.slice(0x8010, 0x10010);
    const r = await writeFlash(file, { iface: t }, { mode: 'calibration' });
    expect(r.verified).toBe(true);
    expect(t.rom.slice(0x8010, 0x10000)).toEqual(next.slice(0x8010, 0x10000));
    expect(t.rom.slice(0, 0x8000)).toEqual(before.slice(0, 0x8000));
    expect(t.rom.slice(0x10000)).toEqual(before.slice(0x10000));
  });

  it('writes a full image and leaves the ECU its own production data', async () => {
    const t = new FakeBms46();
    const before = t.rom.slice();
    const next = fakeBms46('F000T01X').fill(0x11, 0x3fd20, 0x3fff4);
    const r = await writeFlash(next, { iface: t }, { mode: 'full' });
    expect(r.verified).toBe(true);
    expect(t.rom.slice(0x144d0, 0x3fd20)).toEqual(next.slice(0x144d0, 0x3fd20));
    expect(t.rom.slice(0x3fd20, 0x3fff4)).toEqual(before.slice(0x3fd20, 0x3fff4));
    expect(t.rom.slice(0, 0x4000)).toEqual(before.slice(0, 0x4000));
  });

  it('waits while the ECU refuses SEED/KEY after ignition on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
    try {
      const t = new FakeBms46();
      t.refuseSeeds = 3;
      const r = await writeFlash(fakeBms46(), { iface: t }, { mode: 'calibration', skipVerify: true });
      expect(r.bytesWritten).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to write another ECU, even when BMS46 is forced', async () => {
    const t = new FakeBms46(fakeBms46(), '19'); // an MS43
    await expect(
      writeFlash(fakeBms46(), { iface: t, forceVariant: 'BMS46' }, { mode: 'full' }),
    ).rejects.toThrow(/not a BMS46/);
    expect(t.programming).toHaveLength(0);
  });

  it('refuses an image the ECU would not start with, before unlocking or erasing', async () => {
    const edited = fakeBms46();
    edited[0x9000] ^= 1;
    const cases: Array<[Uint8Array, 'full' | 'calibration', RegExp]> = [
      [edited, 'calibration', /checksum is wrong/],
      [edited, 'full', /checksum is wrong/],
      [fakeBms46('EF00T00X', 'EF00'), 'calibration', /different software versions/],
      [new Uint8Array(0x40000), 'full', /not a BMS46 image/],
    ];
    for (const [image, mode, why] of cases) {
      const t = new FakeBms46();
      await expect(writeFlash(image, { iface: t }, { mode })).rejects.toThrow(why);
      expect(t.programming).toHaveLength(0);
    }
  });
});
