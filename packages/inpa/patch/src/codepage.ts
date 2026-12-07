/**
 * Single-byte codepages (cp1252, cp1250, …, ISO-8859-x) without a dependency: `TextDecoder` (in every browser and
 * in Node) decodes, and the encoder is the decoder's table read backwards. IPO strings are single-byte, so that is
 * all this needs; multi-byte encodings are reported as unsupported.
 */

/**
 * Canonicalise common codepage spellings: `cp1252`, `cp-1252`, `windows-1252`, `1252`, `latin1`, etc. become the
 * `cpNNNN` / `iso-8859-N` form patch files use.
 */
export function canonicalCodepage(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/[\s_]/g, '-');
  if (/^(cp-?|windows-?|win-?|)?(\d{3,4})$/.test(s)) {
    const m = s.match(/(\d{3,4})$/)!;
    return `cp${m[1]}`;
  }
  if (s === 'latin1' || s === 'latin-1') return 'iso-8859-1';
  if (s === 'latin2' || s === 'latin-2') return 'iso-8859-2';
  return s;
}

/** The WHATWG encoding label for a canonical codepage name. */
function whatwgLabel(canonical: string): string {
  const m = canonical.match(/^cp(\d{3,4})$/);
  if (!m) return canonical;
  const n = Number(m[1]);
  if (n === 866) return 'ibm866';
  return `windows-${n}`; // 874, 1250…1258
}

interface Table {
  /** byte → character ('�' where the codepage has none). */
  decode: string[];
  /** character → byte. */
  encode: Map<string, number>;
}

const SINGLE_BYTE = /^(windows-\d+|iso-8859-\d+|koi8-[ru]|ibm866|macintosh|x-mac-cyrillic)$/;

const tables = new Map<string, Table | null>();

function table(codepage: string): Table | null {
  const key = canonicalCodepage(codepage);
  if (tables.has(key)) return tables.get(key)!;
  let t: Table | null = null;
  try {
    const decoder = new TextDecoder(whatwgLabel(key));
    const all = new Uint8Array(256).map((_, i) => i);
    const chars = Array.from(decoder.decode(all));
    // UTF-8 also yields 256 characters here (one replacement per invalid byte): go by the encoding the label resolves
    // to, which must be one of the single-byte families.
    if (SINGLE_BYTE.test(decoder.encoding) && chars.length === 256) {
      const encode = new Map<string, number>();
      chars.forEach((ch, byte) => {
        if (ch !== '�' && !encode.has(ch)) encode.set(ch, byte);
      });
      t = { decode: chars, encode };
    }
  } catch {
    t = null; // unknown label
  }
  tables.set(key, t);
  return t;
}

export function isCodepageSupported(name: string): boolean {
  return table(name) !== null;
}

function required(codepage: string): Table {
  const t = table(codepage);
  if (!t) throw new Error(`Unsupported codepage: ${codepage}`);
  return t;
}

export function decode(buf: Uint8Array, codepage: string): string {
  const t = required(codepage);
  let out = '';
  for (const b of buf) out += t.decode[b];
  return out;
}

/** Characters the codepage can't hold become `?` (callers check with `findUnmappable` first). */
export function encode(value: string, codepage: string): Uint8Array {
  const t = required(codepage);
  const chars = Array.from(value);
  const out = new Uint8Array(chars.length);
  chars.forEach((ch, i) => (out[i] = t.encode.get(ch) ?? 0x3f));
  return out;
}

/**
 * Returns the first character (and its index) that would be lost when
 * encoding `value` to `codepage`. Used by the string editor to flag
 * out-of-range characters before save.
 */
export function findUnmappable(value: string, codepage: string): { index: number; char: string } | undefined {
  const t = required(codepage);
  let index = 0;
  for (const ch of value) {
    if (!t.encode.has(ch)) return { index, char: ch };
    index += ch.length;
  }
  return undefined;
}
