import { describe, expect, it } from 'vitest';
import { encodeFrame } from './ds2.js';
import { familyFromIdent } from './ecu-tables.js';
import { DirectModeError, probe } from './session.js';
import type { DirectModeTransport } from './transport-interface.js';

/** IDENT payload with BMW's layout: 7-char BMW number, 2-char hardware number, then filler. */
function ident(hw2: string): Uint8Array {
  return new TextEncoder().encode(('7512345' + hw2).padEnd(42, '0'));
}

/** Answers IDENT at 0x12 with the given hardware number; 0x0D is rejected (no dispatch key); 0x32 answers too. */
class FakeDme implements DirectModeTransport {
  readonly requests: Uint8Array[] = [];
  constructor(private readonly hw2: string) {}
  async transact(request: Uint8Array): Promise<Uint8Array> {
    this.requests.push(request.slice());
    const [addr, , cmd] = request;
    if (cmd === 0x00) return encodeFrame(addr!, new Uint8Array([0xa0, ...ident(this.hw2)]));
    return encodeFrame(addr!, new Uint8Array([0xb0]));
  }
  async reconfigureBaud() {}
  async setSessionTimeout() {}
}

describe('familyFromIdent (BMW D_0012 hardware-number rule)', () => {
  it.each([
    ['15', 'MS42'],
    ['19', 'MS43'],
    ['61', 'BMS46'],
    ['60', 'BMS43'],
    ['18', 'MSS5x'],
    ['1B', 'MSS5x'],
  ])('HW %s → %s', (hw, family) => {
    expect(familyFromIdent(ident(hw))).toBe(family);
  });

  it('returns null for unknown or short replies', () => {
    expect(familyFromIdent(ident('A1'))).toBeNull();
    expect(familyFromIdent(new Uint8Array(4))).toBeNull();
  });
});

describe('probe auto-detect', () => {
  it('recognises a BMS46 from its hardware number, without trying address 0x32', async () => {
    const t = new FakeDme('61');
    const r = await probe({ iface: t });
    expect(r.variant).toBe('BMS46');
    expect(t.requests.every((q) => q[0] === 0x12)).toBe(true);
    expect(t.requests.some((q) => q[2] === 0x0d)).toBe(false);
  });

  it('reports an MSS5x as such instead of moving on to the gearbox address', async () => {
    const t = new FakeDme('18');
    const err = await probe({ iface: t }).catch((e) => e);
    expect(err).toBeInstanceOf(DirectModeError);
    expect((err as DirectModeError).family).toBe('MSS5x');
    expect(t.requests.every((q) => q[0] === 0x12)).toBe(true);
  });

  it('still needs the dispatch key for MS4x', async () => {
    const err = await probe({ iface: new FakeDme('19') }).catch((e) => e);
    expect(err).toBeInstanceOf(DirectModeError);
    expect((err as DirectModeError).family).toBeUndefined();
  });
});
