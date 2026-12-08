import { describe, expect, it } from 'vitest';
import {
  AM29F200BB_SECTORS,
  connectC165,
  identifyC165Flash,
  planC165Write,
  readC165Flash,
  TV_FLASH_BASE,
  TV_FLASH_SIZE,
  writeC165Flash,
  type MinimonLike,
} from './c165.js';
import { flattenIntelHex, parseIntelHex } from './intel-hex.js';
import { createNodeBundleLoader } from './manifest.js';
import { MockBootmodeTransport, SplitBootmodeTransport } from './transport-interface.js';

const bundle = createNodeBundleLoader();
const blob = async (n: string) => flattenIntelHex(parseIntelHex(new TextDecoder().decode(await bundle.getBlob(n))));
const PROBE = await blob('PROBE_STUB.hex');
const ERASE = await blob('ERASE_STUB.hex');
const PROG = await blob('C165_PROGRAMMER_STUB.hex');
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A C165 + AM29F200BB behind MiniMon: RAM, the flash, and what the three stubs do. */
class FakeTvModule implements MinimonLike {
  flash = new Uint8Array(TV_FLASH_SIZE).fill(0xff);
  ram = new Map<number, Uint8Array>();
  /** false: the board blocks WE# (autoselect reads plain data). */
  writable = true;
  erased: number[] = [];
  calls: string[] = [];

  async readWord(addr: number): Promise<number> {
    return addr === 0xff0c ? 0x0680 : addr === 0xff12 ? 0x0e00 : 0;
  }
  async readBlock(addr: number, length: number): Promise<Uint8Array> {
    const off = (addr - TV_FLASH_BASE) % TV_FLASH_SIZE;
    return this.flash.slice(off, off + length);
  }
  async writeBlock(addr: number, data: Uint8Array): Promise<void> {
    this.ram.set(addr, data.slice());
  }
  async callFunction(address: number, r: ReadonlyArray<number>): Promise<number[]> {
    const code = this.ram.get(address)!;
    const out = [...r];
    if (same(code, PROBE)) {
      this.calls.push('id');
      [out[0], out[1]] = this.writable ? [0x0001, 0x2257] : [this.flash[0]! | (this.flash[1]! << 8), 0xffff];
    } else if (same(code, ERASE)) {
      const off = ((r[2]! << 16) | r[1]!) - TV_FLASH_BASE;
      const s = AM29F200BB_SECTORS.find((x) => off >= x.start && off < x.start + x.size)!;
      this.calls.push(`erase ${s.index}`);
      if (this.writable) this.flash.fill(0xff, s.start, s.start + s.size);
      this.erased.push(s.index);
      out[7] = this.writable ? 0 : 2;
    } else if (same(code, PROG)) {
      const data = this.ram.get(r[2]! | (r[3]! << 16))!.subarray(0, r[1]!);
      const dest = ((r[4]! << 16) | r[5]!) - TV_FLASH_BASE;
      this.calls.push(`program 0x${dest.toString(16)}`);
      for (let i = 0; i < data.length; i++) this.flash[dest + i]! &= data[i]!;
      out[7] = 0;
    } else throw new Error(`call to unknown code at 0x${address.toString(16)}`);
    return out;
  }
}

const image = () => {
  const img = new Uint8Array(TV_FLASH_SIZE).fill(0xff);
  for (let i = 0; i < 0x3000; i++) img[i] = (i * 7 + 3) & 0xff; // sector 0
  for (let i = 0x21000; i < 0x21400; i++) img[i] = i & 0xff; // sector 5
  return img;
};

describe('planC165Write', () => {
  it('writes every sector without a current read', () => {
    expect(planC165Write(image())).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it('writes only the sectors that differ from the current flash', () => {
    const cur = image();
    const next = cur.slice();
    next[0x21005] = 0x00;
    next[0x4001] = 0x12;
    expect(planC165Write(next, { current: cur })).toEqual([1, 5]);
    expect(planC165Write(cur, { current: cur })).toEqual([]);
  });
  it('rejects a wrong size and unknown sectors', () => {
    expect(() => planC165Write(new Uint8Array(0x80000))).toThrow(/262144/);
    expect(() => planC165Write(image(), { sectors: [7] })).toThrow(/no sector 7/);
  });
});

describe('writeC165Flash (fake module)', () => {
  it('checks the ID, erases, programs non-blank chunks and verifies', async () => {
    const m = new FakeTvModule();
    m.flash.fill(0x00); // an old image everywhere
    const img = image();
    const res = await writeC165Flash(m, bundle, img, { sectors: [0, 5] });
    expect(res).toEqual({ sectors: [0, 5], verified: true });
    expect(m.calls[0]).toBe('id');
    expect(m.erased).toEqual([0, 5]);
    // sector 0: 0x3000 of data = 48 chunks of 256; sector 5: one 1 KB run = 4 chunks
    expect(m.calls.filter((c) => c.startsWith('program')).length).toBe(48 + 4);
    expect(same(m.flash.subarray(0, 0x4000), img.subarray(0, 0x4000))).toBe(true);
    expect(same(m.flash.subarray(0x20000, 0x30000), img.subarray(0x20000, 0x30000))).toBe(true);
    expect(m.flash[0x4000]).toBe(0x00); // sector 1 untouched
  });

  it('stops before erasing when the flash ID is wrong', async () => {
    const m = new FakeTvModule();
    m.writable = false;
    await expect(writeC165Flash(m, bundle, image())).rejects.toThrow(/not AMD AM29F200BB.*Nothing was erased/);
    expect(m.erased).toEqual([]);
  });

  it('does nothing when the image matches the current flash', async () => {
    const m = new FakeTvModule();
    const img = image();
    m.flash.set(img);
    expect(await writeC165Flash(m, bundle, img, { current: img })).toEqual({ sectors: [], verified: true });
    expect(m.calls).toEqual([]);
  });
});

describe('readC165Flash / identifyC165Flash', () => {
  it('reads the window at 0x040000 in 1 KB blocks', async () => {
    const m = new FakeTvModule();
    m.flash.set(image());
    const got = await readC165Flash(m, { offset: 0x20000, length: 0x2000 });
    expect(same(got, image().subarray(0x20000, 0x22000))).toBe(true);
  });
  it('reports AMD AM29F200BB', async () => {
    expect(await identifyC165Flash(new FakeTvModule(), bundle)).toEqual({ manufacturer: 1, device: 0x2257, isAm29f200bb: true });
  });
});

describe('SplitBootmodeTransport', () => {
  it('sends on tx, reads from rx, drops tx echo', async () => {
    const tx = new MockBootmodeTransport();
    const rx = new MockBootmodeTransport();
    const t = new SplitBootmodeTransport(tx, rx);
    await t.open();
    tx.enqueueResponse([0x00]); // the bus echo
    rx.enqueueResponse([0xb5]);
    await t.write(new Uint8Array([0x00]));
    expect(tx.writtenBytes).toEqual([0x00]);
    expect(rx.writtenBytes).toEqual([]);
    expect([...(await t.read(1, 100))]).toEqual([0xb5]);
  });
});

describe('connectC165', () => {
  it('refuses when the module answers the wake byte (firmware booted)', async () => {
    const tx = new MockBootmodeTransport();
    const rx = new MockBootmodeTransport();
    const send = tx.write.bind(tx);
    tx.write = async (d) => {
      await send(d);
      rx.enqueueResponse([0xed]); // the firmware's first frame: the TV module's I-Bus address
    };
    const transport = new SplitBootmodeTransport(tx, rx);
    await transport.open();
    await expect(connectC165({ transport, bundle, wakeMs: 1 })).rejects.toThrow(/firmware booted/);
  });
});
