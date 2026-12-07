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

## License

PROBE is dual-licensed:

- **[GNU AGPL-3.0](LICENSE)**, free. Use, change and share it, commercially too, as long as anyone who gets a modified
  version, or uses it over a network, can get its full source under the AGPL. Keep the attribution in
  [NOTICE.md](NOTICE.md): "Based on PROBE by Michał Jaskólski (https://emdzej.pl)".
- **A commercial licence** for closed-source products and services: see [COMMERCIAL.md](COMMERCIAL.md).

Contributions are accepted under the terms in [CONTRIBUTING.md](CONTRIBUTING.md), which keep the dual licence
possible. The git submodules under `native/` carry the same licence. Third-party files (the MiniMon loaders in
`packages/nfs/bootmode/bundled/`) keep their own terms. `pnpm license:sync` copies `LICENSE` and `NOTICE.md` into
every package.

---

**Designed and built in Poland by [Michał Jaskólski](https://emdzej.pl)**
