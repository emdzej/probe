// inpax's TS runtime with ui-provider-core's UIProvider, the null EDIABAS
// and the CLI's native imports, dumped like test/inpascreen.c:
//   node tools/inpascreen.mjs <inpax checkout> [-n rounds] [-k round:item] [-r root] file.ipo
// Dialogs are answered "OK" with nothing typed. The schedulers' timers are
// off; each round runs what they would, in ipx_vm_tick's order.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const inpax = argv.shift();
let rounds = 3, path, root = '', list;
const keys = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '-n') rounds = Number(argv[++i]);
  else if (argv[i] === '-r') root = argv[++i];
  else if (argv[i] === '-s') list = argv[++i];
  else if (argv[i] === '-k') keys.push(argv[++i].split(':').map(Number));
  else path = argv[i];
}
const load = (p) => import(pathToFileURL(join(inpax, p)));
const { parseIpo } = await load('packages/parser/dist/index.js');
const { VM, MainScheduler, ScreenExecutor } = await load('packages/interpreter/dist/index.js');
const { UIProvider } = await load('packages/ui-provider-core/dist/index.js');
const { NullEdiabasProvider, NullSimulationProvider, NullPrintProvider, NullPemProvider, NullDtmProvider, NullExternalProvider, NullSpsProvider } =
  await load('packages/providers/dist/index.js');
const { Inp1Adapter } = await load('packages/ediabasx-provider/dist/index.js');
const { NodeNativeImportProvider } = await load('apps/cli/dist/native-imports/index.js');

if (list) {
  const { parseScriptSelect } = await load('packages/web-provider/src/lib/script-select.ts');
  const tree = parseScriptSelect(new TextDecoder('latin1').decode(readFileSync(join(root, 'EC-APPS/INPA/CFGDAT', list))));
  const HI2 = new Map([[0x25cf, 0x6f]]);
  const q = (s) => '"' + [...s].map((c) => { const u = c.codePointAt(0); return u < 0x20 || u === 0x22 || u === 0x5c || u >= 0x7f ? `\\x${(u < 0x100 ? u : 0x3f).toString(16).padStart(2, '0')}` : c; }).join('') + '"';
  const walk = (n, d) => {
    console.log(`${' '.repeat(d * 2)}[${q(n.section)}] ${q(n.description)}`);
    for (const e of n.entries) console.log(`${' '.repeat(d * 2)}- ${q(e.ipo)} ${q(e.text)} ${q(e.extra)}`);
    for (const c of n.children) walk(c, d + 1);
  };
  walk(tree, 0);
  process.exit(0);
}
let now = 1_000_000;
Date.now = () => now;
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [2000, 0, 1, 12, 0, 0])); }
  static now() { return now; }
};
ScreenExecutor.prototype.scheduleNextTick = function () {};
MainScheduler.prototype.scheduleNextTick = function () {};

const HI = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const back = new Map(HI.map((u, i) => [u, 0x80 + i]));
back.set(0x25cf, 0x6f).set(0x25cb, 0x2e); // ● ○: the C writes 'o' '.'
const quote = (s) => {
  let o = '"';
  for (const ch of String(s)) {
    const u = ch.codePointAt(0);
    const b = u < 0x100 ? u : back.get(u) ?? 0x3f;
    o += b < 0x20 || b === 0x22 || b === 0x5c || b >= 0x7f ? `\\x${b.toString(16).padStart(2, '0')}` : String.fromCharCode(b);
  }
  return o + '"';
};
const out = (l) => process.stdout.write(l + '\n');

class Headless extends UIProvider {
  update() {
    super.update();
    if (this._state.inputResolve) this.submitInput('');
  }
}
const ui = new Headless();
const ediabas = new NullEdiabasProvider();
const runtime = {
  ui, ediabas, inp1: new Inp1Adapter(ediabas),
  simulation: new NullSimulationProvider(), print: new NullPrintProvider(), pem: new NullPemProvider(),
  dtm: new NullDtmProvider(), external: new NullExternalProvider(), sps: new NullSpsProvider(),
  nativeImports: new NodeNativeImportProvider({ inpaRoot: root || undefined, ediabasConfig: { ecuPath: '', interfaceName: '', iniPath: '' } }),
};

function dump() {
  const s = ui.state;
  out(`title ${quote(s.title)}`);
  out(`menutitle ${quote(s.menuTitle)}`);
  out(`items${s.menuItems.map((m) => ` ${m.itemNum}:${quote(m.text)}:${m.enabled ? 1 : 0}`).join('')}`);
  out(`screen ${s.screenHandle ?? -1} ${s.screenCyclic ? 1 : 0} lines ${s.firstVisibleLine}/${s.visibleLineCount}/${s.totalLines}`);
  ui.getScreenBuffer().renderPlain().split('\n').forEach((l, r) => {
    if (l.trim()) out(`row ${String(r).padStart(2, ' ')} ${quote(l)}`);
  });
  for (const a of s.analogValues) out(`analog ${a.row} ${a.col} ${a.value} ${a.min} ${a.max} ${a.minValid} ${a.maxValid} ${quote(a.format)}`);
  for (const d of s.digitalValues) out(`digital ${d.row} ${d.col} ${d.value ? 1 : 0} ${quote(d.trueText)} ${quote(d.falseText)}`);
}

const ipo = parseIpo(new Uint8Array(readFileSync(path)));
const vm = new VM(ipo, { runtime });
const scheduler = new MainScheduler(vm, {});
const settle = () => new Promise((r) => setTimeout(r, 2));
let stopped = false;
const stop = vm.stop.bind(vm);
vm.stop = () => { stopped = true; stop(); };
ui.on('script:exit', () => { stopped = true; });
try {
  await vm.run();
} catch (e) {
  out(`error ${e.message}`);
}
await settle();
out('== start');
dump();
scheduler.running = true;
for (let r = 1; r <= rounds; r++) {
  now += 16;
  for (const [kr, item] of keys) {
    if (kr !== r || ui.state.menuHandle === null) continue;
    const it = ipo.menus.get(ui.state.menuHandle)?.items.find((m) => m.header.flags === item);
    if (it?.func && ui.state.menuItems.some((m) => m.itemNum === item && m.enabled))
      scheduler.queueMenuAction(item, () => vm.executeMenuItem(it.func));
  }
  if (stopped) { out('== stopped'); break; }
  await settle();
  await scheduler.tick();
  const se = vm.getScreenExecutor();
  if (se && !stopped) await se.tick();
  if (stopped) { out('== stopped'); break; }
  out(`== round ${r}`);
  dump();
}
process.exit(0);
