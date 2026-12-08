/**
 * Run the flash stubs on a real C166 CPU model before they ever touch a board.
 *
 * Uses the C167 core of ms43-emu (github.com/emdzej/ms43-emu, packages/core) and an
 * AM29F200BB model below: the AMD command state machine, DQ7/DQ5 data polling and
 * the bottom-boot sector map. The stubs are loaded where the C165 path loads them
 * (internal RAM, 0xF600/0xF700) and called the way MiniMon's C_CALL_FUNCTION does.
 * The flash sits at segment 0x10 here (the stubs take the segment in a register;
 * on the TV module it's 0x04): the emulator models external RAM at 0x40000.
 *
 *   MS43_EMU_CORE=~/src/ms43-emu/packages/core/dist \
 *     node --experimental-strip-types scripts/verify-stubs.ts
 *
 * A local check, not part of `pnpm test`: it needs an ms43-emu checkout. Skips
 * (exit 0) without one.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bundled = resolve(here, '..', 'bundled');
const coreDir = process.env.MS43_EMU_CORE ?? resolve(here, '../../../../../ms43-emu/packages/core/dist');
if (!existsSync(resolve(coreDir, 'index.js'))) {
  console.log(`verify-stubs: no ms43-emu core at ${coreDir} (set MS43_EMU_CORE); skipped`);
  process.exit(0);
}
const emu = await import(pathToFileURL(resolve(coreDir, 'index.js')).href);

// ─── AM29F200BB model (word mode) ────────────────────────────────

const FLASH_BASE = 0x100000;
const FLASH_SIZE = 0x40000;
const SECTORS = [0x00000, 0x04000, 0x06000, 0x08000, 0x10000, 0x20000, 0x30000, 0x40000];

class Am29f200 {
  mem = new Uint8Array(FLASH_SIZE).fill(0xff);
  /** false: the board doesn't pass WE# (writes never reach the chip). */
  writable = true;
  private state = 'read';
  private busy = 0;
  private busyAddr = -1;
  private failed = false;
  private lowByte = 0;
  writes = 0;
  programs = 0;
  erases: number[] = [];

  readByte(off: number): number {
    if (this.state === 'auto') {
      const w = off & ~1;
      const v = w === 0 ? 0x0001 : w === 2 ? 0x2257 : 0;
      return off & 1 ? v >> 8 : v & 0xff;
    }
    if (this.busy > 0 || this.failed) {
      // status read: DQ7 = complement of the data bit 7, DQ5 = 1 on failure
      const data = this.mem[this.busyAddr] ?? 0xff;
      if (!(off & 1)) {
        if (this.busy > 0) this.busy--;
        if (this.busy === 0 && !this.failed) {
          this.state = 'read';
          return this.mem[off]!;
        }
      }
      if (off & 1) return 0x00;
      return ((~data & 0x80) | (this.failed ? 0x20 : 0)) & 0xff;
    }
    return this.mem[off]!;
  }

  writeByte(off: number, v: number): void {
    if (!(off & 1)) {
      this.lowByte = v;
      return;
    }
    this.writes++;
    if (!this.writable) return;
    this.writeWord(off & ~1, this.lowByte | (v << 8));
  }

  private writeWord(off: number, v: number): void {
    const a = (off >> 1) & 0x7ff; // A11+ are don't-care in command cycles
    const cmd = v & 0xff;
    if (cmd === 0xf0 && this.state !== 'prog') {
      this.state = 'read';
      this.failed = false;
      this.busy = 0;
      return;
    }
    switch (this.state) {
      case 'read':
      case 'auto':
        this.state = cmd === 0xaa && a === 0x555 ? 'u1' : 'read';
        return;
      case 'u1':
        this.state = cmd === 0x55 && a === 0x2aa ? 'u2' : 'read';
        return;
      case 'u2':
        if (a === 0x555 && cmd === 0xa0) this.state = 'prog';
        else if (a === 0x555 && cmd === 0x80) this.state = 'e1';
        else if (a === 0x555 && cmd === 0x90) this.state = 'auto';
        else this.state = 'read';
        return;
      case 'prog': {
        this.programs++;
        const old = this.mem[off]! | (this.mem[off + 1]! << 8);
        const next = old & v; // flash can only clear bits
        this.mem[off] = next & 0xff;
        this.mem[off + 1] = next >> 8;
        this.busyAddr = off;
        this.busy = 3; // a few status reads before it completes
        this.failed = next !== v; // asked to set a 0 bit: DQ5 timeout
        if (this.failed) this.mem[off] = next & 0xff;
        this.state = 'busy';
        return;
      }
      case 'e1':
        this.state = cmd === 0xaa && a === 0x555 ? 'e2' : 'read';
        return;
      case 'e2':
        this.state = cmd === 0x55 && a === 0x2aa ? 'e3' : 'read';
        return;
      case 'e3':
        if (cmd === 0x30) {
          const i = SECTORS.findIndex((s, k) => off >= s && off < SECTORS[k + 1]!);
          this.mem.fill(0xff, SECTORS[i]!, SECTORS[i + 1]!);
          this.erases.push(i);
          this.busyAddr = off;
          this.busy = 5;
          this.failed = false;
          this.state = 'busy';
        } else this.state = 'read';
        return;
      default:
        return; // writes while busy are ignored
    }
  }
}

// ─── Harness: a C166 CPU with the flash on the external bus ───────

const RETURN_TO = 0xfd80; // a JMPR-to-self the stub returns into

function machine(flash: Am29f200) {
  const bus = new emu.Bus(new emu.Ms43Image(new Uint8Array(0x80000)));
  for (let i = 0; i < FLASH_SIZE; i++) {
    const off = i;
    bus.extDevices.set(FLASH_BASE + i, { read: () => flash.readByte(off), write: (v: number) => flash.writeByte(off, v) });
  }
  const cpu = new emu.Cpu(bus);
  cpu.reset();
  return { bus, cpu };
}

function load(bus: { write8(a: number, v: number): void }, addr: number, bytes: Uint8Array): void {
  bytes.forEach((b, i) => bus.write8(addr + i, b));
}

function hexBytes(name: string): Uint8Array {
  const out: number[] = [];
  for (const line of readFileSync(resolve(bundled, name), 'utf8').split(/\r?\n/)) {
    if (!line.startsWith(':') || line.slice(7, 9) !== '00') continue;
    const n = parseInt(line.slice(1, 3), 16);
    for (let i = 0; i < n; i++) out.push(parseInt(line.slice(9 + 2 * i, 11 + 2 * i), 16));
  }
  return Uint8Array.from(out);
}

/** C_CALL_FUNCTION: R8..R15 in, CALLS to the stub, R8..R15 out. */
function call(m: ReturnType<typeof machine>, addr: number, regs: number[], maxSteps = 5_000_000): number[] {
  const { bus, cpu } = m;
  bus.write8(RETURN_TO, 0x0d); // JMPR cc_UC, $
  bus.write8(RETURN_TO + 1, 0xff);
  regs.forEach((v, i) => cpu.setGpr(8 + i, v));
  cpu.sp = 0xfbf0; // below STKUN (0xFC00), or RETS takes a stack-underflow trap
  cpu.sp = (cpu.sp - 2) & 0xffff;
  bus.write16(cpu.sp, 0); // CSP
  cpu.sp = (cpu.sp - 2) & 0xffff;
  bus.write16(cpu.sp, RETURN_TO); // IP
  cpu.csp = 0;
  cpu.ip = addr;
  for (let n = 0; n < maxSteps; n++) {
    if (cpu.pc === RETURN_TO) return Array.from({ length: 8 }, (_, i) => cpu.gpr(8 + i));
    cpu.step();
  }
  throw new Error(`stub at 0x${addr.toString(16)} did not return in ${maxSteps} steps (pc 0x${cpu.pc.toString(16)})`);
}

let failures = 0;
function check(what: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}
const h = (n: number) => `0x${n.toString(16)}`;

const PROBE = hexBytes('PROBE_STUB.hex');
const ERASE = hexBytes('ERASE_STUB.hex');
const PROG = hexBytes('C165_PROGRAMMER_STUB.hex');
const STUB = 0xf600, PROG_AT = 0xf700, BUF = 0xf800;
const SEG = FLASH_BASE >>> 16;

// 1. Autoselect: manufacturer and device ID
{
  const f = new Am29f200();
  const m = machine(f);
  load(m.bus, STUB, PROBE);
  const r = call(m, STUB, [0, 0, SEG, SEG, 0, 0, 0, 0]);
  check('PROBE_STUB reads AMD AM29F200BB', r[0] === 0x0001 && r[1] === 0x2257, `mfr ${h(r[0]!)} dev ${h(r[1]!)}`);
  check('PROBE_STUB leaves the chip in read mode', f.readByte(0) === 0xff);
}

// 2. Sector erase: only the addressed sector, every sector size
{
  const f = new Am29f200();
  f.mem.fill(0x00);
  const m = machine(f);
  load(m.bus, STUB, ERASE);
  for (const i of [0, 1, 3, 4, 6]) {
    const start = SECTORS[i]!;
    const r = call(m, STUB, [0, start & 0xffff, SEG + (start >>> 16), SEG + (start >>> 16), 0, 0, 0, 0]);
    const end = SECTORS[i + 1]!;
    const erased = f.mem.subarray(start, end).every((b) => b === 0xff);
    check(`ERASE_STUB sector ${i} (${h(start)}, ${(end - start) / 1024} KB)`, r[7] === 0 && erased && f.erases.at(-1) === i, `R15 ${r[7]}`);
  }
  check('ERASE_STUB leaves the other sectors alone', f.mem.subarray(0x6000, 0x8000).every((b) => b === 0) && f.mem.subarray(0x20000, 0x30000).every((b) => b === 0));
}

// 3. Program: a 256-byte block with erased words, then a whole sector's worth
{
  const f = new Am29f200();
  const m = machine(f);
  load(m.bus, PROG_AT, PROG);
  const data = Uint8Array.from({ length: 256 }, (_, i) => (i * 37 + 11) & 0xff);
  data.fill(0xff, 64, 96); // erased words are skipped
  load(m.bus, BUF, data);
  const dest = 0x12340 & 0xffff, seg = SEG + 1;
  const r = call(m, PROG_AT, [0, data.length, BUF, 0, seg, dest, 0, 0]);
  const got = f.mem.subarray(0x10000 + dest, 0x10000 + dest + data.length);
  check('C165_PROGRAMMER_STUB programs 256 bytes', r[7] === 0 && got.every((b, i) => b === data[i]), `R15 ${r[7]}`);
  check('C165_PROGRAMMER_STUB skips erased words', f.programs === (256 - 32) / 2, `${f.programs} word programs`);
  check('C165_PROGRAMMER_STUB touches nothing else', f.mem.subarray(0, 0x10000 + dest).every((b) => b === 0xff) && f.mem.subarray(0x10000 + dest + 256).every((b) => b === 0xff));
}

// 4. Program over data that isn't erased: the chip reports DQ5, the stub returns 1
{
  const f = new Am29f200();
  f.mem.fill(0x00, 0x200, 0x300);
  const m = machine(f);
  load(m.bus, PROG_AT, PROG);
  load(m.bus, BUF, Uint8Array.from([0x34, 0x12, 0xff, 0x00]));
  const r = call(m, PROG_AT, [0, 4, BUF, 0, SEG, 0x200, 0, 0]);
  check('C165_PROGRAMMER_STUB reports a failed program (DQ5)', r[7] === 1 && r[0] === 0x200, `R15 ${r[7]} R8 ${h(r[0]!)}`);
}

// 5. Writes that never reach the chip (WE# gated on the board): returns, doesn't hang
{
  const f = new Am29f200();
  f.writable = false;
  const m = machine(f);
  load(m.bus, PROG_AT, PROG);
  load(m.bus, BUF, Uint8Array.from([0x34, 0x12, 0x80, 0x00]));
  const r = call(m, PROG_AT, [0, 4, BUF, 0, SEG, 0x100, 0, 0]);
  check('C165_PROGRAMMER_STUB returns when writes are blocked', r[7] !== 0, `R15 ${r[7]}`);
  load(m.bus, STUB, PROBE);
  const id = call(m, STUB, [0, 0, SEG, SEG, 0, 0, 0, 0]);
  check('PROBE_STUB shows blocked writes as a wrong ID', !(id[0] === 1 && id[1] === 0x2257), `mfr ${h(id[0]!)} dev ${h(id[1]!)}`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall stub checks passed');
process.exit(failures ? 1 : 0);
