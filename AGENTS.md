# Agent guidelines for PROBE

## Hard rules

- **No BMW data in the repo.** No IPOs, INPA scripts, SGBDs/PRG/GRP, NCS DATEN, firmware or dumps, not even in
  fixtures. Tests build synthetic files; real-file checks run against the user's local copy only.
- **No decompiled BMW code.** `ediabasx/reference/` (decompiled DLLs) stays in the frozen ediabasx repo.
- The old TS repos (ediabasx, inpax, ncsx, nfsx, tunex) are **frozen**. Fix things here, not there.
- **UI comes from the bimmerz kit** (`@emdzej/bimmerz-theme`, `@emdzej/bimmerz-ui`, in the bimmerz-core repo; its
  `DESIGN.md` has the rules, the `bimmerz-ui-design` skill the workflow). Use its components and tokens; a pattern two
  bimmerz apps need goes into the kit first, not into `apps/web/src/shared`.
- **ECU support stays in sync across the Flash sections.** When an ECU is added to Flash (Direct DS2, Bootmode) and its
  checksums are known, the Checksum page gets it in the same change: full image and calibration files, check and
  correct (`apps/web/src/modules/nfs/lib/checksum-file.ts`). Pages that load a file recognise the ECU and always let
  the user override it.
- The C VMs are **not frozen and not in this repo**: ediabasx-embedded and inpax-embedded are their one source,
  checked out as submodules at `native/ediabas` and `native/inpa`. C changes are committed there, then the
  submodule is bumped here.
- Never run `git tag`. Tagging is the owner's action.
- Every README/about screen carries the author credit (see README footer).
- Licence: AGPL-3.0-only plus a commercial licence (dual). `LICENSE` is the verbatim AGPL text; `NOTICE.md` holds the
  copyright and the section 7(b) attribution; `COMMERCIAL.md`, `CONTRIBUTING.md` explain the rest. Never add terms
  that restrict use (no "noncommercial" clauses): the AGPL forbids further restrictions. Every package ships
  `LICENSE` + `NOTICE.md` and `"license": "AGPL-3.0-only"`; after editing either file or adding a package run
  `pnpm license:sync` (`pnpm license:check` verifies). The submodules carry their own copy. The web app must keep
  offering its source (AGPL section 13: the header's GitHub link, on every screen) and showing the attribution.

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
- Groups: `core` (logger/rpc/session/ignore/data-bundle), `ediabas` (BEST/2 VM + interfaces), `inpa` (IPO VM), `ncs`, `nfs`, `tune`.
- File access goes through [csfs](https://github.com/emdzej/csfs) (`@emdzej/csfs-*`, MIT): `csfs-fsa` for local
  folders and OPFS bundles, `csfs-http` for remote trees, always opened with `caseInsensitive` (BMW installs mix
  `EC-APPS`/`ec-apps`). A remote tree needs a `csfs-manifest.json` at its root: `probe data manifest <dir>`. The old
  `@emdzej/probe-vfs` and its per-folder `index.json` listings are gone.
- `apps/web` is the single SPA, `apps/cli` the single `probe` CLI.
- `docs/merge-analysis.md` is the design record. `tools/migration/` is the one-time import script.

## Commands

`pnpm install && pnpm build && pnpm test` (turbo). Build before test: tests depend on built workspace deps.
