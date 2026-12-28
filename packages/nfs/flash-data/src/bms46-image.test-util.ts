import { crc16Arc } from './bms46-image.js';

/** A made-up BMS46 image (no BMW data): the idents, texts, markers and checksums the ECU looks at, noise elsewhere. */
export function fakeBms46(cal = 'F000T00X', prog = 'F000'): Uint8Array {
  const b = new Uint8Array(0x40000).map((_, i) => (i * 7 + (i >> 8)) & 0xff);
  const put = (at: number, s: string) => b.set(new TextEncoder().encode(s), at);
  const u32 = (at: number, v: number) => b.set([v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255], at);
  for (let i = 0; i < 3; i++) put(0x8010 + 16 * i, '01119700' + cal);
  for (let i = 0; i < 3; i++) put(0x3fcb0 + 12 * i, '01119700' + prog);
  const text = 'FAKE TEXT FOR TESTS ONLY, NOT FROM AN ECU A1';
  put(0x8040, text);
  put(0x14040, text);
  u32(0xfff6, 0xfffa);
  u32(0xfffc, 0x0055ffaa);
  u32(0x3755c, 0x37560);
  u32(0x3fffc, 0x55ffaa00);
  const cp = crc16Arc(b.subarray(0x144d0, 0x37560), crc16Arc(b.subarray(0x10000, 0x14454)));
  b.set([cp >> 8, cp & 255], 0x37560);
  const cc = crc16Arc(b.subarray(0x8040, 0xfffa));
  b.set([cc >> 8, cc & 255], 0xfffa);
  return b;
}
