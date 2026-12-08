/**
 * `probe nfs bootmode tv …` — the C165 TV tuner module (C165 + AM29F200BB, board 37137.010).
 *
 *   probe   — wake, BSL handshake, MiniMon; show the bus setup and the flash start (read-only).
 *             With --id, also read the flash chip ID (command cycles only, no data written).
 *   read    — read the 256 KB flash, every block twice, to a file.
 *   write   — erase, program and verify sectors from a 256 KB image. Needs --yes.
 *
 * Link (see packages/nfs/bootmode/src/c165.ts and docs/bootmode-c165-tv.md):
 *   split (default): --bus = the I-Bus adapter (sends), --rx = a TTL adapter's RX on C165 pin 20.
 *   single-wire:     --bus only, with the transceiver's SEN/STA pulled low (not yet bench-tested).
 * Every run needs a fresh power-up with the boot pad shorted through the wake byte.
 */
import chalk from 'chalk';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectC165,
  identifyC165Flash,
  readC165BusState,
  readC165Flash,
  writeC165Flash,
  planC165Write,
  SplitBootmodeTransport,
  AM29F200BB_SECTORS,
  C165_BSL_ID,
  TV_FLASH_SIZE,
  type BootmodeProgress,
  type BootmodeTransport,
  type C165Link,
} from '@emdzej/probe-nfs-bootmode';
import { NodeBootmodeTransport, createNodeBundleLoader } from '@emdzej/probe-nfs-bootmode/node';

export interface TvBaseOptions {
  bus: string;
  rx?: string;
  link: C165Link;
  baud: number;
  wake: number;
  bslId: number;
  json: boolean;
}

const hex = (n: number, w = 4) => `0x${n.toString(16).padStart(w, '0')}`;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function progress(json: boolean): (p: BootmodeProgress) => void {
  if (json) return () => {};
  let last = '';
  return (p) => {
    if (p.stage !== last) {
      process.stderr.write(chalk.dim(`[${p.stage}] ${p.message}\n`));
      last = p.stage;
    } else if (p.fraction !== undefined) {
      process.stderr.write(chalk.dim(`  ${Math.round(p.fraction * 100)}% — ${p.message}\r`));
      if (p.fraction >= 1) process.stderr.write('\n');
    }
  };
}

async function open(opts: TvBaseOptions): Promise<{ transport: BootmodeTransport; close: () => Promise<void> }> {
  let transport: BootmodeTransport;
  if (opts.link === 'split') {
    if (!opts.rx) throw new Error('the split link needs --rx (a TTL adapter with its RX on C165 pin 20)');
    transport = new SplitBootmodeTransport(
      new NodeBootmodeTransport({ device: opts.bus, baud: opts.baud, defaultTimeoutMs: 3000, hasAdapterEcho: false }),
      new NodeBootmodeTransport({ device: opts.rx, baud: opts.baud, defaultTimeoutMs: 3000, hasAdapterEcho: false }),
    );
  } else {
    transport = new NodeBootmodeTransport({ device: opts.bus, baud: opts.baud, defaultTimeoutMs: 3000, hasAdapterEcho: true, echoTimeoutMs: 600 });
  }
  await transport.open();
  return { transport, close: () => transport.close() };
}

async function session(opts: TvBaseOptions, onProgress: (p: BootmodeProgress) => void) {
  const link = await open(opts);
  const bundle = createNodeBundleLoader();
  try {
    const mm = await connectC165(
      { transport: link.transport, bundle, link: opts.link, wakeMs: opts.wake, expectedBslId: opts.bslId },
      onProgress,
    );
    return { mm, bundle, close: link.close };
  } catch (e) {
    await link.close().catch(() => {});
    throw e;
  }
}

function fail(err: unknown): number {
  process.stderr.write(chalk.red(`error: ${(err as Error).message}\n`));
  return 1;
}

export async function runTvProbe(opts: TvBaseOptions & { id: boolean }): Promise<number> {
  let s: Awaited<ReturnType<typeof session>> | undefined;
  try {
    s = await session(opts, progress(opts.json));
    const state = await readC165BusState(s.mm);
    const id = opts.id ? await identifyC165Flash(s.mm, s.bundle) : undefined;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ...state, head: [...state.head], id }) + '\n');
    } else {
      process.stdout.write(chalk.green('OK ') + 'C165 BSL + MiniMon running\n');
      process.stdout.write(`  SYSCON ${hex(state.syscon)}  BUSCON0 ${hex(state.buscon0)}  RP0H ${hex(state.rp0h)}\n`);
      process.stdout.write(`  flash @0x040000: ${[...state.head].map((b) => b.toString(16).padStart(2, '0')).join(' ')}` +
        (state.head[0] === 0xfa ? chalk.dim('  (JMPS: a C166 reset vector)') : chalk.yellow('  (not a JMPS: check the bus)')) + '\n');
      if (id) {
        process.stdout.write(`  flash ID: mfr ${hex(id.manufacturer)} dev ${hex(id.device)} ` +
          (id.isAm29f200bb ? chalk.green('AMD AM29F200BB') : chalk.red('not AM29F200BB: writes may not reach the chip')) + '\n');
      }
    }
    return 0;
  } catch (e) {
    return fail(e);
  } finally {
    await s?.close().catch(() => {});
  }
}

export async function runTvRead(opts: TvBaseOptions & { output: string }): Promise<number> {
  let s: Awaited<ReturnType<typeof session>> | undefined;
  try {
    s = await session(opts, progress(opts.json));
    const image = await readC165Flash(s.mm, {}, progress(opts.json));
    writeFileSync(resolve(opts.output), image);
    const digest = sha256(image);
    if (opts.json) process.stdout.write(JSON.stringify({ written: opts.output, bytes: image.length, sha256: digest }) + '\n');
    else process.stdout.write(chalk.green('OK ') + `wrote ${image.length} bytes to ${opts.output}\n   sha256 ${digest}\n`);
    return 0;
  } catch (e) {
    return fail(e);
  } finally {
    await s?.close().catch(() => {});
  }
}

export async function runTvWrite(
  opts: TvBaseOptions & { input: string; current?: string; sectors?: number[]; yes: boolean; skipVerify: boolean },
): Promise<number> {
  let image: Uint8Array;
  let current: Uint8Array | undefined;
  try {
    image = new Uint8Array(readFileSync(resolve(opts.input)));
    if (opts.current) current = new Uint8Array(readFileSync(resolve(opts.current)));
    if (image.length !== TV_FLASH_SIZE) throw new Error(`${opts.input} is ${image.length} bytes; a TV module image is ${TV_FLASH_SIZE}`);
  } catch (e) {
    process.stderr.write(chalk.red(`error: ${(e as Error).message}\n`));
    return 2;
  }
  const plan = planC165Write(image, { sectors: opts.sectors, current });
  if (plan.length === 0) {
    process.stdout.write(chalk.green('OK ') + `nothing to write: ${opts.input} matches ${opts.current}\n`);
    return 0;
  }
  const what = plan.map((i) => `${i} (${AM29F200BB_SECTORS[i]!.size / 1024} KB)`).join(', ');
  if (!opts.yes) {
    process.stderr.write(
      chalk.yellow(`This erases and rewrites sector${plan.length === 1 ? '' : 's'} ${what} of the TV module's flash.\n`) +
        'Have two identical reads of the current flash saved, then run again with --yes.\n',
    );
    return 2;
  }
  let s: Awaited<ReturnType<typeof session>> | undefined;
  try {
    s = await session(opts, progress(opts.json));
    const res = await writeC165Flash(s.mm, s.bundle, image, { sectors: plan, skipVerify: opts.skipVerify }, progress(opts.json));
    if (opts.json) process.stdout.write(JSON.stringify(res) + '\n');
    else {
      const v = res.verified ? chalk.green('verified') : chalk.yellow('not verified');
      process.stdout.write(chalk.green('OK ') + `wrote sectors ${res.sectors.join(', ') || '(none)'}: ${v}\n`);
    }
    return 0;
  } catch (e) {
    return fail(e);
  } finally {
    await s?.close().catch(() => {});
  }
}

export const DEFAULT_TV_BSL_ID = C165_BSL_ID;
