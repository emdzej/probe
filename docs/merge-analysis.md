# PROBE merge analysis

Date: 2026-12-05. Scope: how to merge inpax, ncsx, nfsx, tunex (and possibly ms43-emu) into one suite with
**one connection, one EDIABAS instance, one INPA VM**, and whether the VMs should be WebAssembly.

## 0. Decisions (2026-12-05, owner)

- **Single SPA** (`apps/web`) and **single CLI** (`apps/cli`, binary `probe`).
- **No git history import.** The old repos are frozen; code is **copied here and adjusted**.
- **Foundation libs are pulled in** (bimmerz-core, ediabasx, inpax), not kept as external deps. From ediabasx
  only the VM and library packages come over, **not its web app or CLI**.
- Packages publish as `@emdzej/probe-*`. `@emdzej/j2534-*` and `@emdzej/swsrs-client` stay external (own repos).
- **C is the canonical VM core** (BEST/2 and IPO), because embedded targets (ESP32 dongle, OS-9 nav unit, iOS/Mac)
  are planned. The TS interpreters stay maintained as the oracle and fallback; every behaviour change lands in
  both, enforced by differential tests. Browser/Node use the C core as WASM once it reaches parity.
- C cores are made **resumable** (`step()` returns NEED_TX / NEED_RX / NEED_TIME / DONE) so WASM needs no
  Asyncify/JSPI. Apple platforms link the C core natively; WasmKit stays an optional host (sandboxed plugins).
- C sources: **not copied.** `native/ediabas` is a git submodule of `ediabasx-embedded` (the live fork, 2026-11-30;
  **not** `ediabasx/native`, stale since 2026-06-05) and `native/inpa` a submodule of `inpax-embedded`. Those two
  repos are the one source of the C VMs (decided 2026-12-06; the first import had copied them into probe, and
  probe's changes were moved back: ediabasx-embedded b24aa08, inpax-embedded 46749f6).
- `ediabasx/reference/` (decompiled BMW DLLs) is **not** copied: it is BMW code and stays in the frozen repo.

## 0.1 Progress

- [x] Repo created, pnpm + turbo workspace (`packages/<group>/<pkg>`, groups: core, ediabas, inpa, ncs, nfs, tune).
- [x] 71 library packages imported and renamed by `tools/migration/import-packages.mjs` (kept for provenance).
- [x] `pnpm install`, `turbo build` (71/71) and `turbo test` (104/104 tasks, ~2100 tests) are green.
- [x] C cores imported: `native/ediabas` (3/3 ctest pass), `native/inpa` (builds; its checks are local-file tools).
- [x] Host ABI header (resumable step API, `native/ediabas/include/probe/*` + `native/inpa/include/probe/inpa.h`), WASM targets, differential suite (see `docs/native-abi.md`).
- [x] `apps/web`: shell with lazy module mounts (`src/modules/{inpa,ncs,nfs,tune}`, imported by `tools/migration/import-web.mjs`;
      per-module accent via `.mod-<id>` CSS vars). `apps/cli`: one `probe` binary with `ediabas|inpa|ncs|nfs` groups
      (`tools/migration/import-cli.mjs`), legacy names kept as `bin/*` aliases. Build, typecheck and tests green.
- [x] Headless Chrome smoke: all four modules mount from the production build.
- [x] `InstallRegistry` (`apps/web/src/shared/install-registry.ts`): one IndexedDB record + remote URL for all modules;
      first read migrates a handle from the legacy per-app databases. INPA/NCS/NFS `install-storage.ts` re-export it.
- [x] nfsx bootmode runs on the broker: `connectBootmode()` takes `broker.lease("bootmode")` (shared/broker.ts), which drains
      the lane and closes the NFS EDIABAS cable before opening the port; `disconnectBootmode()` releases the lease.
      Hardware regression check on MS42 is still the owner's (bench-only).
- [x] INPA, NCS and NFS cable sessions all `attachLane()` their IEdiabas to the one broker (detach on disconnect).
- [x] Owner decisions (2026-12-05): ONE data-folder picker for the whole solution; shell-level connection panel; the emulator
      stays OUT of probe (plan step 4 dropped).
- [x] One data-folder picker: `pickInstallFolder()` (shared registry) is the only `showDirectoryPicker` for the BMW install;
      the shell header has the control ("Data: <name>" / "Allow" / "Choose data folder") and remounts the module; the module
      pickers and settings call the same function. The shell also shows the shared lane state.
- [x] Shared connection + settings: one persisted config (`shared/config.ts`, key `probe.web.config.v1`, migrates the old per-app
      keys) used by every module, one embedded-build helper (`shared/embedded.ts`), one cable. The shell header shows the cable
      ("● label"), has Connect cable / Disconnect, the data-folder control and lane state. Whichever module opens the cable
      registers it on the broker (`attachLane`); the other modules follow it (`followLane`) and use it through the shared lane,
      so their own status buttons mirror the same connection. Connect itself still runs the module's own connect code
      (`registerConnector`), because SGBD resolution depends on that module's install.
- [x] NCS and NFS cable sessions were byte-for-byte the same code: now one `createEdiabasSession(owner, app)` in
      `apps/web/src/shared/ediabas-session.svelte.ts`; one `shared/logger-wiring.ts` applied at shell boot (it was missing there).
- [x] INPA's connection now runs on the same shared session (`createEdiabasSession("inpa", …)`); `connection.svelte.ts` is a thin
      adapter that keeps INPA's phase/message model and mirrors the shared status. Only the three per-module connect *buttons*
      remain (they show the shared cable). All of this is unverified against a cable: that is the bench session below.

## 1. What exists today

All apps are pnpm + turbo + Svelte 5 + Vite monorepos under `@emdzej/*`, already layered on the same stack:

```
bimmerz-core   logger, theme, ui, vfs, rpc-core/uart/can
ediabasx       BEST/2 VM (interpreter ~16k LOC), PRG/GRP parser, interfaces (serial, J2534, ENET, gateway), client/server
inpax          IPO parser + VM (interpreter ~5.6k LOC), providers (ui/ediabas/...), compiler, decompiler, web + CLI
ncsx           NCS Expert: ~17 domain packages (daten, chassis, coder, ...) + inpax-cabi-provider; web ~12k LOC
nfsx           flash: 4 paths (IPO-driven, directmode DS2, bootmode C167 BSL, MS45); runtime on inpax VM; web ~7.5k LOC
tunex          XDF parser + web hex/XDF editor; no ediabasx/inpax deps (only bimmerz-theme)
ms43-emu       C167 emulator, WebSocket signal hub, DS2 server. Separate stack (`@ms43-emu/*`)
```

Already shared (good): ncsx runs CABD scripts on the **inpax VM** via `ncsx-inpax-cabi-provider`; nfsx runs NFS IPOs on
the inpax VM; all three drive ECUs through `IEdiabas` from ediabasx.

## 2. The real duplication (what a merge removes)

Each web app re-implements the same app shell and connection layer:

| Concern | inpax | ncsx | nfsx | ediabasx-web |
|---|---|---|---|---|
| Connection lifecycle (`connect()`, idempotence guard, status pill) | `connection.svelte.ts` 366 | `ediabas-session.svelte.ts` 353 | `ediabas-session.svelte.ts` 286 | `runtime.svelte.ts` 504 |
| Interface wiring (WebSerial / J2534 / gateway / Connect relay) | yes | yes (copy) | yes (copy) | yes |
| SGBD resolver for the browser | in web-provider | `sgbd-resolver.ts` | `sgbd-resolver.ts` | yes |
| Install picker + persisted FSA handle | `install-storage.ts` | `install-storage.ts` | `install-storage.ts`, `install-discovery.ts` | n/a |
| `bundled-install.ts`, `config.ts`, `logger-wiring.ts`, PWA/workbox | yes | yes | yes | |

The ncsx and nfsx session files are near-verbatim copies (same header comments, same `WebNavigatorSerial` shim,
same reentrancy guard fix applied in each separately). Per-app `$state` singletons mean **each app is its own
page with its own port grant and its own `Ediabas`**, so two apps cannot be used together, which is the
motivating problem.

## 3. Target architecture

### 3.1 One origin, one runtime owner

Everything lives at `probe.bimmerz.app` as modules of a single SPA (routes: Diagnose, Code, Flash, Tune, Lab).
Separate subdomains cannot share a Web Serial grant or a live `Ediabas`, so single-origin is a precondition for
"single connection". Legacy `ncsx.` / `nfsx.` / `tunex.` hosts redirect into the matching route.

### 3.2 Layering

```
apps/web            shell: routing, install picker, connection pill, theme       (one copy)
modules/diagnose    inpax UI (canvas screens, editor)
modules/code        ncsx UI + domain packages
modules/flash       nfsx UI + flash packages
modules/tune        tunex UI + xdf-parser
modules/lab         emulator UI (optional)
-----------------------------------------------------------------------------
packages/session    ConnectionBroker + ProbeSession (NEW, the core of the merge)
packages/ediabas    ediabasx (interpreter, interfaces, client)       <- imported, not rewritten
packages/inpa       inpax (parser, VM, providers)                    <- imported, not rewritten
packages/vfs, ui, theme, logger                                      <- from bimmerz-core
```

### 3.3 Single connection: `ConnectionBroker`

The apps need two different kinds of access to the same cable, and that distinction drives the design:

| Access | Who | Semantics |
|---|---|---|
| **Shared EDIABAS lane** | inpax scripts, ncsx coding, nfsx IPO-driven and directmode (via SGBD), MS45 | many clients, **serialised** through one queue (`EmbeddedEdiabas` already has a single-lane queue) |
| **Exclusive raw lease** | nfsx bootmode (C167 BSL, 8N1 at custom baud with echo verify), possibly directmode raw DS2 | one client, the EDIABAS lane is **suspended** and the port is reconfigured, then restored on release |

So: `broker.ediabas()` returns the one shared `IEdiabas`; `broker.lease('raw-serial', opts)` pauses the lane,
hands out the transport, and resumes on `release()`. Today `nfsx/bootmode-session` opens its own port; that moves
behind the lease. The existing `WebBootmodeTransport` and `rpc-uart-transport` already abstract the byte pipe, so
this is mostly relocation.

Other broker duties: one `connect()` with the reentrancy guard written once; one status model; backend choice
(WebSerial, J2534, gateway, Bimmerz Connect relay, **emulator**) selected once; ignition/battery voltage, port
state shared.

### 3.4 Single EDIABAS instance

`EmbeddedEdiabas` is already designed as a single shared instance with a job queue and lazy `loadSgbd` that skips a
reload when the ECU is unchanged. Caveats for sharing it across modules:

- Interleaved clients thrash loaded-SGBD / INITIALISIERUNG state (each switch re-probes the ECU). The queue must be
  **per-ECU-aware** or callers should batch per ECU. Needs measurement: INPA live screens poll continuously and
  would starve coding reads.
- Need **priorities / pause**: a live INPA polling loop must yield to a flash or coding write. Suggest a
  `lane.pause(reason)` plus write-class jobs that preempt polling.
- Safety: flash writes should hold an exclusive lock that blocks every other client (and refuses INPA activations).

### 3.5 Single INPA VM

Today each consumer builds its own VM per script (`inpax` per-IPO runtime; `ncsx` CABD provider; `nfsx` NFS
runtime). "One inpax instance" is best read as **one VM host service** (parser cache, provider graph, scheduler)
that can run several IPO *programs* as isolated contexts, not one global VM with shared registers:

- ncsx CABD and nfsx IPOs are short, run-to-completion, headless (null UI providers) jobs.
- inpax user screens are long-lived, interactive, canvas-bound.

So the host exposes `host.run(ipo, {providers, ediabas: lane})`; only the **provider set** differs (UI, CABI, NFS
syscalls). The three existing syscall tables (INPA, NCSEXPER CABI, NFS) become provider plug-ins on one VM.
`inpax-interfaces` already defines this seam (`IEdiabasProvider`, ui/print/INP1 providers).

### 3.6 Data install

Three apps each ask for a BMW install folder (`EDIABAS/`, `NCSEXPER/`, `EC-APPS`, SP-DATEN) and persist an FSA
handle separately. One `InstallRegistry` over `bimmerz-vfs` should hold the handle once; modules query by role
(`sgbd`, `ipo`, `daten`, `spdaten`, `xdf`).

## 4. Repo shape

`probe` becomes a single pnpm + turbo workspace; **source is imported with history**, not copy-pasted:

- `git subtree`/`git filter-repo` each of inpax, ncsx, nfsx, tunex into `modules/*` / `packages/*` preserving
  history (CHANGELOGs and tag history stay in the old repos, archived as read-only).
- Phase 1 keeps `@emdzej/ediabasx-*`, `@emdzej/inpax-*`, `@emdzej/bimmerz-*` as **external npm dependencies** and
  only builds `@emdzej/probe-*` (session, shell, modules). Lowest risk, because the foundation libs are published
  and versioned and used by xbusx/dashx/etc.
- Phase 2 (optional) pulls ediabasx and inpax in too, if the version-lockstep friction is real.
- Scope of new packages: `@emdzej/probe-*`. Existing domain packages (`ncsx-daten`, `nfsx-flash`, ...) can keep
  their names to avoid churn, or be renamed with a deprecation shim, which is a later decision.

Open question for the owner: do the CLIs (`inpax`, `ncsx`, `nfsx`, `ediabasx`) fold into one `probe` CLI or stay?
Recommendation: one `probe` CLI with subcommands, old binaries kept as thin aliases for one release.

## 5. WebAssembly for the VMs?

There are **three** VMs and they behave very differently:

| VM | Where it runs | Bound by | WASM benefit |
|---|---|---|---|
| BEST/2 (ediabasx) | `Ediabas` interpreter | **I/O**: K-line at 9600-115200 baud, 10 ms-scale ECU turnarounds | none for speed |
| IPO (inpax) | scripts, CABD, NFS | **I/O + UI** | none for speed |
| C166/C167 (ms43-emu) | firmware at 5-10 MIPS | **CPU** | **real** (Rust/C to WASM, per `DESIGN.md`) |

Observations:

- A TS interpreter spends nearly all wall time awaiting the cable. Moving BEST/2 or IPO to WASM does not make a
  scan faster.
- WASM does buy **single-source reuse**: `ediabasx/native` (C11) and `inpax-embedded` (C99) already exist for ESP32 and
  the OS-9 nav unit. A WASM build of those would make the browser, the dongle and the nav unit run one core.
  However: `native` is "feature-parity for opcode dispatch + variant switching" only, `inpax-embedded` is private,
  early, and constrained to a 64 KB static-data target. The TS versions are the maintained reference and pass the
  large spec suites. Switching would trade a working reference for a port that still has to catch up.
- The hard integration cost is **async I/O across the WASM boundary**: BEST/2 opcodes block on the transport.
  That needs Asyncify (code size and speed tax) or JSPI, or restructuring the C VM into a resumable state machine
  that yields on each wire operation. TS gets this free with `await`.
- Debuggability and the existing patch/trace tooling (`ncsx-trace`, decompilers, spec suites) are all TS.

**Recommendation**

1. **Do not move BEST/2 or IPO VMs to WASM now.** Keep TS as the reference. No speed win, high async cost.
2. **Do isolate them in a Web Worker** that owns the port, the `Ediabas`, and the INPA host. This is the real
   architectural win: the UI thread never blocks, and single-connection ownership is structural (one worker).
   Verify before committing: Web Serial availability inside dedicated workers (and that **SharedWorker** does not
   expose it), plus File System Access handles being postable to the worker.
3. **Do use WASM for the C166 emulator** if profiling says the TS interpreter cannot reach real time (the design
   already plans this).
4. **Keep the VM boundary narrow** (job in, results out; transport callbacks) so a WASM build of `ediabasx/native`
   or `inpax-embedded` can be swapped in later behind the same `IEdiabas` / provider interfaces, if the single-core
   goal for embedded targets becomes worth the Asyncify/JSPI cost.

## 6. Emulator (E)

ms43-emu serves DS2 over a WebSocket signal hub and a virtual K-line. As a **connection backend** in the broker
(`backend: 'emulator'`), every module (diagnose, code, flash, tune) can be exercised against it with no hardware,
including the "flash via DS2 and re-read" loop the design wants. Recommend integrating it as a backend plus a Lab
module, not merging its core, because its stack (`@ms43-emu/*`) and ROM-handling rules (no firmware bundled) differ.

## 7. Risks

- **Write safety under sharing.** One lane means a coding write or flash can collide with a live INPA poll. Needs
  explicit locks and a modal "operation in progress" state.
- **Bundle size.** Merging four SPAs; code-split per module, keep PWA caching per module.
- **Release coupling.** ncsx 0.9 / nfsx 0.5 / inpax 0.13 / tunex 0.3 versions collapse to one; changelog and
  trusted-publishing setup (`setup-trusted-publishing.sh` in ncsx) need redoing under one scope.
- **Memory rule.** BMW data stays out of the repo; tests use synthetic fixtures (matches `inpax-embedded` rules).
- **Hardware coverage.** Bootmode is bench-verified on MS42 only; the raw lease must not regress it.

## 8. Proposed first steps

1. Spike A: Web Serial + FSA handles inside a dedicated Worker, plus an `Ediabas` running there (answers 5.2).
2. Extract `ConnectionBroker` from the ncsx/nfsx/inpax session copies, with the lane queue, pause/priority and the
   exclusive raw lease; port nfsx bootmode onto it first (hardest case).
3. Build the shell with routes and `InstallRegistry`; mount inpax as the first module.
4. Mount ncsx, then nfsx, then tunex; add the emulator backend last.
5. Decide CLI consolidation and the history-preserving import mechanism.
