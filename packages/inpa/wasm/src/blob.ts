/** Writer for the result-set blob the IPO VM reads (native/ediabas/include/probe/results.h). */
import type { EdiabasResultSet } from "@emdzej/probe-ediabas-core";

export function encodeResults(sets: EdiabasResultSet[]): Uint8Array {
  const out: number[] = [];
  const u16 = (n: number) => out.push(n & 255, (n >> 8) & 255);
  const u32 = (n: number) => out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const f64 = (d: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, d, true);
    out.push(...b);
  };
  u16(sets.length);
  for (const set of sets) {
    const entries = Object.values(set);
    u16(entries.length);
    for (const e of entries) {
      const name = new TextEncoder().encode(e.name.toUpperCase()).subarray(0, 63);
      let kind: number;
      switch (e.type) {
        case "real": kind = 2; break;
        case "text": kind = 3; break;
        case "binary": kind = 4; break;
        default: kind = 1;
      }
      out.push(kind, name.length, ...name);
      if (kind === 1 || kind === 2) f64(Number(e.value));
      else {
        const bytes =
          kind === 3
            ? Uint8Array.from(String(e.value), (c) => c.charCodeAt(0) & 255) // CP1252/Latin-1, as the VM keeps it
            : Uint8Array.from(Array.isArray(e.value) ? e.value : []);
        u32(bytes.length);
        out.push(...bytes);
      }
    }
  }
  return Uint8Array.from(out);
}
