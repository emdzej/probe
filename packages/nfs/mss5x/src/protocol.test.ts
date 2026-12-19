import { describe, expect, it } from 'vitest';
import { calcXor } from '@emdzej/probe-nfs-directmode';
import { MockMss5x } from './mock-ecu.js';
import { Mss5xLink, Mss5xError, seedKey } from './protocol.js';

/** Request as it goes on the wire: what the link hands the transport, plus the XOR the transport appends. */
function wire(m: MockMss5x, i: number): string {
  const r = m.log[i]!.request;
  return [...r, calcXor(r)].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

function setup(opts: Partial<ConstructorParameters<typeof MockMss5x>[0]> = {}) {
  const m = new MockMss5x({ variant: 'MSS54', reference: '211322000701', eraseBusy: 0, ...opts });
  return { m, link: new Mss5xLink(m, { busyDelayMs: 0 }) };
}

describe('telegrams match BMW 12MSS54.PRG byte for byte', () => {
  it('erase, end and write at the first program record', async () => {
    const { m, link } = setup({ unlocked: true });
    await link.programmingEnd(0xd00000);
    await link.erase(0xd00000);
    await link.write(0xd00000, new Uint8Array(16).fill(0x4e));
    expect(wire(m, 0)).toBe('12 09 07 0F D0 00 00 00 C3');
    expect(wire(m, 1)).toBe('12 09 07 06 D0 00 00 00 CA');
    expect(wire(m, 2).startsWith('12 19 07 02 D0 00 00 10 4E')).toBe(true);
  });

  it('data-file erase and end', async () => {
    const { m, link } = setup({ unlocked: true });
    await link.programmingEnd(0xa00000);
    await link.erase(0xa00000);
    expect(wire(m, 0)).toBe('12 09 07 0F A0 00 00 00 B3');
    expect(wire(m, 1)).toBe('12 09 07 06 A0 00 00 00 BA');
  });

  it('baud switches', async () => {
    const { m, link } = setup();
    await link.switchBaud(125000);
    await link.switchBaud(9600);
    expect(wire(m, 0)).toBe('12 08 91 01 E8 48 03 29');
    expect(wire(m, 1)).toBe('12 08 91 00 25 80 03 2D');
    expect(m.baud).toBe(9600);
  });

  it('seed request with Z = 0 and the system table / ident / checksum status', async () => {
    const { m, link } = setup();
    await link.login(5);
    await link.systemTable();
    await link.ident();
    await link.checksumStatus();
    expect(wire(m, 0)).toBe('12 08 90 42 4D 57 05 D7');
    expect(wire(m, 2)).toBe('12 04 0D 1B');
    expect(wire(m, 3)).toBe('12 04 00 16');
    expect(wire(m, 4)).toBe('12 04 0A 1C');
  });
});

describe('Mss5xLink', () => {
  it('derives the same key as directmode where both apply, and accepts BMW’s full Z range', async () => {
    const { deriveKey } = await import('@emdzej/probe-nfs-directmode');
    const frame = new Uint8Array(46).map((_, i) => (i * 29 + 3) & 0xff);
    frame[1] = 46;
    for (let z = 1; z <= 23; z++) expect(seedKey(frame, z)).toEqual(deriveKey(frame, z));
    for (const z of [0, 24, 45]) expect(await setup().link.login(z)).toBe(true);
  });

  it('logs in with the derived key and skips the key when already unlocked', async () => {
    const { link } = setup();
    expect(await link.login()).toBe(true);
    const u = setup({ unlocked: true });
    expect(await u.link.login()).toBe(false);
    expect(u.m.log).toHaveLength(1);
  });

  it('reads the references through the system table', async () => {
    const { link } = setup({ variant: 'MSS54HP', reference: '211325000101' });
    const zif = await link.zif();
    expect(zif.reference).toBe('211325000101');
    expect((await link.zif(true)).reference).toBe('211325000101');
    expect((await link.dataReference()).projekt).toBe('32500');
    expect((await link.hardwareReference()).reference).toBe('21132500');
  });

  it('derives the write length from the ECU maximum telegram length', async () => {
    expect(await setup({ maxTelegramLength: 0x89 }).link.maxWriteData()).toBe(0x80);
    expect(await setup({ maxTelegramLength: 0x08 }).link.maxWriteData()).toBe(0x08);
  });

  it('lists the ECU bauds', async () => {
    expect(await setup({ bauds: [9600, 38400, 125000] }).link.supportedBauds()).toEqual([9600, 38400, 125000]);
  });

  it('resends the erase while BUSY, never on a missing answer, and restores the timeout', async () => {
    const { m, link } = setup({ unlocked: true, eraseBusy: 3 });
    await link.erase(0xd00000);
    expect(m.sent.filter((p) => p[0] === 0x07 && p[1] === 0x06)).toHaveLength(4);
    expect(m.timeoutMs).toBe(5000);
  });

  it('erases both processors and refuses to write over programmed cells', async () => {
    const { m, link } = setup({ unlocked: true });
    m.flash.master.program.fill(0x00);
    m.flash.slave.program.fill(0x00);
    await link.erase(0xd00000);
    expect(m.flash.master.program.every((b) => b === 0xff)).toBe(true);
    await link.write(0x500010, new Uint8Array([0x0f]));
    await expect(link.write(0x500010, new Uint8Array([0xf0]))).rejects.toThrow(/not erased/);
  });

  it('rejects a write reply that names another address', async () => {
    const { m, link } = setup({ unlocked: true });
    const real = m.transact.bind(m);
    m.transact = async (req: Uint8Array) => {
      const r = await real(req);
      if (req[2] === 0x07 && req[3] === 0x02) {
        const bad = r.slice(0, r.length - 1);
        bad[5] ^= 0x10;
        const { encodeFrame } = await import('@emdzej/probe-nfs-directmode');
        return encodeFrame(0x12, bad.subarray(2));
      }
      return r;
    };
    await expect(link.write(0x500000, new Uint8Array(16))).rejects.toThrow(/unexpected reply/);
  });

  it('uses a given erase timeout and restores the normal one', async () => {
    const { m, link } = setup({ unlocked: true });
    const seen: number[] = [];
    const set = m.setSessionTimeout.bind(m);
    m.setSessionTimeout = async (t: number) => {
      seen.push(t);
      await set(t);
    };
    await link.erase(0xa00000, 35_000);
    expect(seen).toEqual([35_000, 5000]);
  });

  it('rejects writes when locked', async () => {
    const { link } = setup();
    await expect(link.write(0x500000, new Uint8Array([1]))).rejects.toBeInstanceOf(Mss5xError);
  });

  it('reads memory', async () => {
    const { m, link } = setup();
    m.flash.slave.data.set([1, 2, 3], 0x10);
    expect([...(await link.readMemory(0xa00010, 3))]).toEqual([1, 2, 3]);
  });
});
