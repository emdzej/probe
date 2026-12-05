/**
 * `ncsx` — command-line companion to @emdzej/probe-ncs-web.
 *
 * v1 surface (intentionally small):
 *   ncsx patch from-man    .MAN → .ncsxpatch.yaml
 *   ncsx patch to-man      .ncsxpatch.yaml → one .MAN per module
 *   ncsx patch info        Summary of either file format
 *
 * Future commands live under their own group (`ncsx code …`,
 * `ncsx daten …`). The CLI stays a thin orchestration layer over
 * the ncsx-* packages; no business logic lives here.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { registerPatchCommand } from './patch.js';

const program = new Command();

program
  .name('probe ncs')
  .description(
    `Command-line companion to ncsx-web.\n\nWorks with the same data formats: ${chalk.cyan('.ncsxpatch.yaml')} patch documents and NCSEXPER ${chalk.cyan('.MAN')} files.`,
  )
  .version('0.1.0');

registerPatchCommand(program);

export { program };
