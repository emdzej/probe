// inpax's TS parser, dumped like test/ipodump.c: node tools/ipodump.mjs <inpax checkout> file.ipo
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [inpax, file] = process.argv.slice(2);
const { parseIpo } = await import(pathToFileURL(join(inpax, 'packages/parser/dist/index.js')));

// CP1252's 0x80–0x9f, back from the code points TextDecoder gave
const HI = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const back = new Map(HI.map((u, i) => [u, 0x80 + i]));
const hex = (s) => {
  if (!s) return '-';
  let o = '';
  for (const ch of s) {
    const u = ch.codePointAt(0);
    const b = u < 0x100 ? u : back.get(u) ?? 0x3f;
    o += b.toString(16).padStart(2, '0');
  }
  return o;
};
const fnv = (fn) => {
  let h = 2166136261;
  for (const ins of fn?.instructions ?? []) {
    const w = (ins.opcode | (ins.operand1 << 8) | (ins.operand2 << 16)) >>> 0;
    for (let b = 0; b < 4; b++) h = Math.imul(h ^ ((w >>> (8 * b)) & 0xff), 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};
const realBits = (r) => {
  const d = new DataView(new ArrayBuffer(8));
  d.setFloat64(0, Number(r));
  return d.getBigUint64(0).toString(16).padStart(16, '0');
};
const hdr = (h) => `${h.type} ${h.blockId} ${hex(h.name)} ${hex(h.arg1)} ${hex(h.arg2)}`;
const func = (tag, fn) => ` ${tag}:${fn?.instructions?.length ?? 0}:${fnv(fn)}`;
const byId = (m) => [...m.values()].sort((a, b) => a.header.blockId - b.header.blockId);

let f;
try {
  f = parseIpo(new Uint8Array(readFileSync(file)));
} catch (e) {
  console.log('error');
  console.error(`${file}: ${e.message}`);
  process.exit(1);
}
const out = [];
out.push(`v ${f.header.versionHi} ${f.header.versionLo}`);
const g = f.globals?.types ?? [];
out.push(`g ${g.length}${g.map((t) => ' ' + t).join('')}`);
const cs = f.constants?.values ?? [];
out.push(`c ${cs.length}`);
for (const v of cs) {
  const val = v.type === 6 ? hex(v.value) : v.type === 5 ? realBits(v.value) : String(Number(v.value) | 0);
  out.push(`  ${v.type} ${val}`);
}
for (const fn of byId(f.functions)) out.push(`f ${hdr(fn.header)}${func('code', fn)}`);
for (const s of byId(f.screens)) {
  out.push(`s ${hdr(s.header)}${func('alloc', s.allocFunc)}${s.initFunc?.instructions?.length ? func('init', s.initFunc) : ''}`);
  for (const l of s.lines) out.push(`  l ${hdr(l.header)}${func('code', l.func)}${l.controls.map((c) => func('ctl', c.func)).join('')}`);
}
for (const m of byId(f.menus)) out.push(`m ${hdr(m.header)}${func('code', m.func)}${m.items.map((i) => func('item', i.func)).join('')}`);
for (const x of byId(f.stateMachines)) out.push(`x ${hdr(x.header)}${func('code', x.func)}${x.states.map((i) => func('item', i.func)).join('')}`);
console.log(out.join('\n'));
