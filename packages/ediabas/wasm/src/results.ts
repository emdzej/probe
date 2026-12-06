/** Reader for the result-set blob (native/ediabas/include/probe/results.h). */
import type { EdiabasResultSet } from "@emdzej/probe-ediabas-core";

export function parseResults(blob: Uint8Array): EdiabasResultSet[] {
  const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const dec = new TextDecoder("latin1");
  let at = 0;
  const nsets = v.getUint16(at, true);
  at += 2;
  const sets: EdiabasResultSet[] = [];
  for (let s = 0; s < nsets; s++) {
    const n = v.getUint16(at, true);
    at += 2;
    const set: EdiabasResultSet = {};
    for (let i = 0; i < n; i++) {
      const kind = blob[at++];
      const nl = blob[at++];
      const name = dec.decode(blob.subarray(at, at + nl));
      at += nl;
      if (kind === 1 || kind === 2) {
        set[name] = { name, type: kind === 1 ? "integer" : "real", value: v.getFloat64(at, true) };
        at += 8;
      } else {
        const len = v.getUint32(at, true);
        at += 4;
        const data = blob.subarray(at, at + len);
        at += len;
        set[name] =
          kind === 3
            ? { name, type: "text", value: dec.decode(data) }
            : { name, type: "binary", value: Array.from(data) };
      }
    }
    sets.push(set);
  }
  return sets;
}
