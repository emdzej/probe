#!/usr/bin/env node
/**
 * probe — one CLI for the whole suite.
 *
 *   probe ediabas …   BEST/2 / EDIABAS tooling (was `ediabasx`)
 *   probe inpa …      INPA scripts: decompile, run, compile, edit, patch (was `inpax`)
 *   probe ncs …       NCS-Expert patch files (was `ncsx`)
 *   probe nfs …       NFS / WinKFP: SP-Daten, flash, bootmode, directmode (was `nfsx`)
 *   probe data …      prepare a data tree for the web app (`data manifest`)
 *
 * Each group is loaded on demand, so `probe --help` and one group's commands do not pay for the others.
 * The legacy names keep working as aliases (`bin/*`) for one release.
 */
const GROUPS: Record<string, { load: () => Promise<{ program: import("commander").Command }>; about: string }> = {
  ediabas: { load: () => import("./ediabas/program.js"), about: "BEST/2 and EDIABAS tooling (jobs, tables, decompile, serve)" },
  inpa: { load: () => import("./inpa/program.js"), about: "INPA scripts: decompile, run, compile, edit, patch" },
  ncs: { load: () => import("./ncs/program.js"), about: "NCS-Expert patch files (.MAN <-> .ncsxpatch.yaml)" },
  nfs: { load: () => import("./nfs/program.js"), about: "NFS / WinKFP: SP-Daten, IPO dispatch, flash, bootmode" },
  data: { load: () => import("./data/program.js"), about: "Prepare a data tree for the web app (csfs-manifest.json)" },
};

export async function main(argv: string[]): Promise<number> {
  const [group, ...rest] = argv.slice(2);
  if (!group || group === "-h" || group === "--help" || group === "help") {
    process.stdout.write(
      `probe — BMW diagnostics, coding, flashing and tuning\n\nUsage: probe <group> [command] [options]\n\nGroups:\n` +
        Object.entries(GROUPS)
          .map(([k, v]) => `  ${k.padEnd(8)} ${v.about}`)
          .join("\n") +
        `\n\nRun \`probe <group> --help\` for the commands of one group.\n`,
    );
    return group ? 0 : 1;
  }
  const g = GROUPS[group];
  if (!g) {
    process.stderr.write(`probe: unknown group '${group}' (try ediabas, inpa, ncs, nfs, data)\n`);
    return 1;
  }
  const { program } = await g.load();
  await program.parseAsync(["node", `probe ${group}`, ...rest]);
  return 0;
}

main(process.argv).then(
  (code) => {
    if (code) process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  },
);
