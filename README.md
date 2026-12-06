# PROBE

**One suite for BMW diagnostics, coding, flashing and tuning.** Live at <https://probe.bimmerz.app>.

| Letter | Job | Replaces |
|---|---|---|
| **P** | Programming (flashing) | nfsx |
| **R** | Recoding (coding) | ncsx |
| **O** | Optimization (tuning) | tunex |
| **B** | Bus diagnostics | inpax, ediabasx |
| **E** | Evaluation (testing, emulation) | ms43-emu |

Packages publish under `@emdzej/probe-*`.

## Layout

- `apps/web`: the single SPA (shell + lazy modules INPA / NCS / NFS / TUNE). `pnpm --filter @emdzej/probe-web dev`
- `apps/cli`: the `probe` CLI (`probe ediabas|inpa|ncs|nfs …`; legacy `ediabasx`, `inpax`, `ncsx`, `nfsx` aliases)
- `packages/<group>/*`: libraries (`core`, `ediabas`, `inpa`, `ncs`, `nfs`, `tune`), including `@emdzej/probe-session` (ConnectionBroker)
- `native/`: the C VMs as git submodules (`ediabas` = ediabasx-embedded, `inpa` = inpax-embedded) plus the WASM build,
  see [native/README.md](native/README.md) and [docs/native-abi.md](docs/native-abi.md). Clone with
  `git clone --recurse-submodules`, or run `git submodule update --init`.

`pnpm install && pnpm build && pnpm test`. Design record and progress: [docs/merge-analysis.md](docs/merge-analysis.md).

---

**Designed and built in Poland by [Michał Jaskólski](https://emdzej.pl)**
