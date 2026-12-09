// Shared pre-flash checksum step for `nfs directmode write` and `nfs bootmode write`.
//
// Recomputes MS42/MS43 checksums in place and re-verifies them. Returns
// false (and prints why) when the flash must be aborted: the image is not
// an MS42/MS43 BIN, or a checksum is still invalid after the rewrite.

import chalk from 'chalk';
import { prepareMs4xChecksums } from '@emdzej/probe-nfs-flash-data';

const hex = (v: number, bytes: number) => v.toString(16).toUpperCase().padStart(bytes * 2, '0');

export function recalcChecksumsBeforeFlash(image: Uint8Array, json: boolean): boolean {
  let r;
  try {
    r = prepareMs4xChecksums(image);
  } catch (err) {
    process.stderr.write(
      chalk.red(`error: --calculate-checksum: ${(err as Error).message}. Nothing was flashed.\n`),
    );
    return false;
  }
  if (json) return true;
  process.stderr.write(chalk.dim(`checksums (${r.variant}):\n`));
  for (const a of r.after.results) {
    if (!a.supported) continue;
    const b = r.before.results.find((x) => x.name === a.name);
    const was = b ? hex(b.stored, a.resultBytes) : '?';
    const now = hex(a.stored, a.resultBytes);
    const line =
      was === now
        ? `  ${a.name.padEnd(18)} ${chalk.green('ok')}        ${now}`
        : `  ${a.name.padEnd(18)} ${chalk.yellow('rewritten')} ${was} → ${now}`;
    process.stderr.write(chalk.dim(line) + '\n');
  }
  process.stderr.write(
    chalk.dim(r.rewritten ? '  → corrected, all checksums valid\n' : '  → already valid, image unchanged\n'),
  );
  return true;
}
