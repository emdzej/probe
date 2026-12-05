// inpax's TS VM with the tracing host of test/ipxrun.c, printing the same
// lines: node tools/ipxrun.mjs <inpax checkout> [-n rounds] [-k round:item] file.ipo
//
// The host system functions are VMConfig overrides that pop their
// arguments as the dispatcher does and answer nothing. The schedulers'
// own timers are switched off; each round runs what they would, in the
// order of ipx_vm_tick: pending setmenu bodies, the menu key, the state
// machine, the screen.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const inpax = argv.shift();
let rounds = 5, path;
const keys = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '-n') rounds = Number(argv[++i]);
  else if (argv[i] === '-k') keys.push(argv[++i].split(':').map(Number));
  else path = argv[i];
}
const load = (p) => import(pathToFileURL(join(inpax, p)));
const { parseIpo } = await load('packages/parser/dist/index.js');
const { VM, MainScheduler, ScreenExecutor } = await load('packages/interpreter/dist/index.js');
const { SystemFunctionDispatcher } = await load('packages/dispatcher/dist/index.js');
const { systemFunctions } = await load('packages/core/dist/index.js');

let now = 1_000_000;
Date.now = () => now;
ScreenExecutor.prototype.scheduleNextTick = function () {};
MainScheduler.prototype.scheduleNextTick = function () {};

const HI = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const back = new Map(HI.map((u, i) => [u, 0x80 + i]));
const quote = (s) => {
  let o = '"';
  for (const ch of s) {
    const u = ch.codePointAt(0);
    const b = u < 0x100 ? u : back.get(u) ?? 0x3f;
    o += b < 0x20 || b === 0x22 || b === 0x5c || b >= 0x7f ? `\\x${b.toString(16).padStart(2, '0')}` : ch;
  }
  return o + '"';
};
const out = (line) => process.stdout.write(line + '\n');

function parseSig(sig) {
  if (sig === '()' || sig === '(...)') return [];
  const inner = sig.slice(1, -1).trim().replace(/,?\s*\.\.\.$/, '');
  return inner.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = p.match(/^(in|out|inout):\s*(\w+)\s+(\w+)$/i);
    return { dir: m[1].toLowerCase(), type: m[2].toLowerCase() };
  });
}
function pop(ctx, type) {
  switch (type) {
    case 'string': return ctx.popString();
    case 'real': return ctx.popReal();
    case 'bool': return ctx.popBool();
    default: return ctx.popInt();
  }
}
const fmt = (v) => (typeof v === 'string' ? quote(v) : String(v));

const dispatcher = new SystemFunctionDispatcher({});
// the internals the C leaves to the host, and the clock made fixed
const HOSTED = new Set(['scriptselect', 'deselect', 'start', 'stop']);
const overrides = new Map();
for (const f of systemFunctions) {
  const params = parseSig(f.signature);
  if (f.name === 'getdate' || f.name === 'gettime') {
    const v = f.name === 'getdate' ? '01.01.2000' : '12:00:00';
    overrides.set(f.id, (ctx) => ctx.setOutParam(ctx.popRef(), { type: 6, flags: 1, value: v }));
    continue;
  }
  if (f.name === 'delay') {
    overrides.set(f.id, (ctx) => { now += Math.max(0, ctx.popInt()); });
    continue;
  }
  if (dispatcher.isInternal(f.id) && !HOSTED.has(f.name)) continue;
  overrides.set(f.id, (ctx) => {
    const args = [];
    for (let i = params.length - 1; i >= 0; i--) {
      const p = params[i];
      args[i] = p.dir === 'in' ? fmt(pop(ctx, p.type)) : (ctx.popRef(), '&');
    }
    out(`sys ${f.name}(${args.join(',')})`);
  });
}

let menuHandle = null;
const ui = {
  setScreen: (id, f) => out(`ui setScreen(${id},${Boolean(f)})`),
  setTotalLines: (n) => out(`ui setTotalLines(${n})`),
  getFirstVisibleLine: () => 0,
  getVisibleLineCount: () => 0,
  setLineBaseRow: (r) => out(`ui setLineBaseRow(${r})`),
  clearRect: (r, c, w, h) => out(`ui clearRect(${r},${c},${w},${h})`),
  blankScreen: () => out('ui blankScreen()'),
  setMenu: (id) => { menuHandle = id; out(`ui setMenu(${id})`); },
  setItem: (n, t, e) => out(`ui setItem(${n},${quote(t)},${Boolean(e)})`),
  emit: (ev) => { if (ev === 'script:exit') out('exit'); },
  on() {},
};
const nativeImports = {
  call({ importName, signature, params, inputs }) {
    out(`native ${importName}:${signature}(${params.map((p, i) => (p.direction === 'in' ? fmt(inputs[i]) : '&')).join(',')})`);
    return [];
  },
};

const ipo = parseIpo(new Uint8Array(readFileSync(path)));
const vm = new VM(ipo, { runtime: { ui, nativeImports }, systemFunctions: overrides });
const scheduler = new MainScheduler(vm, {});
const settle = () => new Promise((r) => setTimeout(r, 2));
let exited = false;
const stop = vm.stop.bind(vm);
vm.stop = () => { exited = true; stop(); };

out('run');
try {
  await vm.run();
} catch (e) {
  out(`error ${e.message}`);
}
await settle();
scheduler.running = true;
for (let r = 1; r <= rounds && !exited; r++) {
  now += 16;
  for (const [kr, item] of keys) {
    if (kr !== r || menuHandle === null) continue;
    const menu = ipo.menus.get(menuHandle);
    const it = menu?.items.find((m) => m.header.flags === item);
    if (it?.func) scheduler.queueMenuAction(item, () => vm.executeMenuItem(it.func));
  }
  out(`round ${r}`);
  await settle();
  await scheduler.tick();
  const se = vm.getScreenExecutor();
  if (se && !exited) await se.tick();
}
process.exit(0);
