# Agent guidelines for PROBE

## Hard rules

- **No BMW data in the repo.** No IPOs, INPA scripts, SGBDs/PRG/GRP, NCS DATEN, firmware or dumps, not even in
  fixtures. Tests build synthetic files; real-file checks run against the user's local copy only.
- **No decompiled BMW code.** `ediabasx/reference/` (decompiled DLLs) stays in the frozen ediabasx repo.
- The old TS repos (ediabasx, inpax, ncsx, nfsx, tunex, bimmerz-core) are **frozen**. Fix things here, not there.
- The C VMs are **not frozen and not in this repo**: ediabasx-embedded and inpax-embedded are their one source,
  checked out as submodules at `native/ediabas` and `native/inpa`. C changes are committed there, then the
  submodule is bumped here.
- Never run `git tag`. Tagging is the owner's action.
- Every README/about screen carries the author credit (see README footer).

## Canonical core

**One C source, in its own repos:** ediabasx-embedded (BEST/2, plus the shared `include/probe/` host ABI) and
inpax-embedded (IPO), submodules at `native/ediabas` and `native/inpa`. No copies, forks or vendored snapshots
anywhere; target differences are build conditionals in those repos. `git submodule update --init` after cloning.

C (`native/ediabas`, `native/inpa`) is the canonical VM. TS interpreters (`packages/ediabas/interpreter`,
`packages/inpa/interpreter`) are kept in sync as the oracle: a behaviour change lands in BOTH, with a test.
`native/inpa` has hard target limits: C99, static data under 64 KB, no function pointers taken in code on OS-9
(dispatch tables in initialised data), no OS calls in `src/`. See `native/inpa/AGENTS.md`.

## Layout

- `packages/<group>/<pkg>` published as `@emdzej/probe-<group>-<pkg>` (core: `probe-<pkg>`; `ediabas/ediabas` is `@emdzej/probe-ediabas`).
- Groups: `core` (logger/ui/theme/vfs/rpc), `ediabas` (BEST/2 VM + interfaces), `inpa` (IPO VM), `ncs`, `nfs`, `tune`.
- `apps/web` is the single SPA, `apps/cli` the single `probe` CLI.
- `docs/merge-analysis.md` is the design record. `tools/migration/` is the one-time import script.

## Commands

`pnpm install && pnpm build && pnpm test` (turbo). Build before test: tests depend on built workspace deps.
