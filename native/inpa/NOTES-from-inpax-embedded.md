# Agent guidelines for inpax-embedded

A C port of inpax (INPA script runtime) for small targets: first the
MK4 nav unit (OS-9000/MIPS, through navx-apps), the way
ediabasx-embedded ports ediabasx. Private.

## Hard rules

- **No BMW data in the repo.** No IPOs, INPA scripts, SGBDs or dumps,
  not even in fixtures. Tests build synthetic files; real-file checks run
  against the user's local copy only (`tools/ipodump.mjs` vs
  `build/ipodump`, both dump the same canonical text).
- **Follow inpax.** The TS (`../inpax`) is the reference; when the C
  disagrees, find out which is right before changing either, and say
  how it was verified (docs/).
- Isomorphic core: no OS calls in `src/`; the host fills callbacks.
  `platform/os9` is the unit's side.
- Target limits (navx-cc): C99, static data under 64 KB, no function
  pointers taken in code on OS-9 (tables in initialised data).

## Layout

- `include/inpax/ipo.h`, `src/ipo.c` — the IPO parser (v1.x normalised
  to v5.x, like inpax's `ipo-parser.ts`).
- `docs/system-functions.md` — the INPA and NCSEXPER CABI tables.

## Commits

One concern per commit. Don't run destructive git ops without asking.
