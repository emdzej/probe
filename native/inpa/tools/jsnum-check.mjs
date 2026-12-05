// Makes jsnum test lines and JS's answers: node tools/jsnum-check.mjs gen N > cases; node tools/jsnum-check.mjs js < cases
import { readFileSync } from 'node:fs';
const [mode, count] = process.argv.slice(2);
const dv = new DataView(new ArrayBuffer(8));
const hex = (d) => { dv.setFloat64(0, d); return dv.getBigUint64(0).toString(16).padStart(16, '0'); };
const of = (h) => { dv.setBigUint64(0, BigInt('0x' + h)); return dv.getFloat64(0); };
if (mode === 'gen') {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const nums = [0, -0, 1, -1, 0.1, 0.2, 0.3, 0.1 + 0.2, 1e21, 1e-7, 123456789012345680000, 5e-324, 1.7976931348623157e308, 2.5, 0.5, 1.5,
    -2.5, 12.6, 13.8, 0.4, 4.6, 1 / 3, 2 / 3, 100, 1e-6, 1.23e-5, 0.000001, 9.999999999999999e22, 4294967295.5, -4294967296.7, 1.005, 2 ** 53, 2 ** 53 + 2,
    NaN, Infinity, -Infinity, 99.995, 0.045, 1.45, 8.345];
  for (let i = 0; i < Number(count); i++) {
    const r = rnd();
    if (r < 0.3) nums.push((rnd() - 0.5) * 10 ** Math.floor(rnd() * 40 - 20));
    else if (r < 0.5) nums.push(Math.round((rnd() - 0.5) * 2e6) / 10 ** Math.floor(rnd() * 5));
    else if (r < 0.6) { dv.setUint32(0, Math.floor(rnd() * 2 ** 32)); dv.setUint32(4, Math.floor(rnd() * 2 ** 32)); nums.push(dv.getFloat64(0)); }
    else nums.push((rnd() - 0.5) * 2 ** Math.floor(rnd() * 64));
  }
  const out = [];
  for (const d of nums) {
    const h = hex(d);
    out.push(`${h} s 0`, `${h} f ${Math.floor(rnd() * 8)}`, `${h} f 0`, `${h} e -1`, `${h} e ${Math.floor(rnd() * 10)}`, `${h} p ${1 + Math.floor(rnd() * 16)}`,
      `${h} i 0`, `${h} t 0`, `${h} l 0`);
    if (Number.isFinite(d)) out.push(`0 n ${String(d)}`, `0 n ${d.toExponential(Math.floor(rnd() * 20))}`, `0 n ${d.toFixed(Math.floor(rnd() * 10))}`);
  }
  out.push('0 n 12.5abc', '0 n .5', '0 n 5.', '0 n -0.0001e-3', '0 n 1e400', '0 n 1e-400', '0 n 2.4703282292062328e-324', '0 n 0.1000000000000000055511151231257827021181583404541015625');
  console.log(out.join('\n'));
} else {
  const lines = readFileSync(0, 'utf8').split('\n').filter(Boolean);
  const res = [];
  for (const l of lines) {
    const m = l.match(/^(\S+) (\S) (.*)$/);
    const d = of(m[1].padStart(16, '0')), arg = Number(m[3]);
    switch (m[2]) {
      case 's': res.push(String(d)); break;
      case 'f': res.push(d.toFixed(arg)); break;
      case 'e': res.push(arg < 0 ? d.toExponential() : d.toExponential(arg)); break;
      case 'p': res.push(d.toPrecision(arg)); break;
      case 'n': {
        const t = m[3];
        const mm = t.match(/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
        const v = mm ? Number(mm[0]) : 0;
        res.push(`${hex(v)} ${mm ? mm[0].length : 0}`);
        break;
      }
      case 'i': res.push(String(d | 0)); break;
      case 't': res.push(hex(Math.trunc(d))); break;
      case 'l': res.push(hex(Math.floor(d))); break;
    }
  }
  console.log(res.join('\n'));
}
