import { describe, it, expect } from 'vitest';
import { canonicalCodepage, decode, encode, findUnmappable, isCodepageSupported } from '../codepage.js';

describe('codepage', () => {
  it('canonicalises spellings', () => {
    expect(canonicalCodepage('windows-1252')).toBe('cp1252');
    expect(canonicalCodepage('CP-1250')).toBe('cp1250');
    expect(canonicalCodepage('1252')).toBe('cp1252');
    expect(canonicalCodepage('latin1')).toBe('iso-8859-1');
  });

  it('knows the single-byte codepages, not multi-byte ones', () => {
    expect(isCodepageSupported('cp1252')).toBe(true);
    expect(isCodepageSupported('cp1250')).toBe(true);
    expect(isCodepageSupported('utf-8')).toBe(false);
    expect(isCodepageSupported('no-such-codepage')).toBe(false);
  });

  it('round-trips every cp1252 byte', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    expect(encode(decode(all, 'cp1252'), 'cp1252')).toEqual(all);
  });

  it('encodes German and Polish text in their codepages', () => {
    expect(decode(encode('Kühlwassertemperatur', 'cp1252'), 'cp1252')).toBe('Kühlwassertemperatur');
    expect(decode(encode('Zapłon włączony', 'cp1250'), 'cp1250')).toBe('Zapłon włączony');
    expect(Array.from(encode('ü', 'cp1252'))).toEqual([0xfc]);
  });

  it('flags what a codepage cannot hold, and writes ? for it', () => {
    expect(findUnmappable('Zapłon', 'cp1252')).toEqual({ index: 3, char: 'ł' });
    expect(findUnmappable('Zapłon', 'cp1250')).toBeUndefined();
    expect(Array.from(encode('a→b', 'cp1252'))).toEqual([0x61, 0x3f, 0x62]);
  });
});
