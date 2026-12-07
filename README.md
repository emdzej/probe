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

## Support (ALIAS)

The header's **Support** button is ALIAS product `probe` ("Bimmerz PROBE") on help.getalias.support, set up in
[`alias/probe.product.json`](alias/probe.product.json): change it there and apply it with
`aliasctl products apply alias/probe.product.json`. The build reads `VITE_ALIAS_URL` and `VITE_ALIAS_KEY` (in CI the
URL is a repo variable and the key a repo secret; `apps/web/.env.local` locally, git-ignored); without them there's
no Support button. A report carries what it's about, where in PROBE the user was, the connection's state, the data
source's kind (never its name or address), the browser and the version; the recent log (VINs masked) and a picture
only if ticked. Never BMW data: attachments are images only. Answer from the desk, or with
`aliasctl tickets list --product probe`. Privacy text: bimmerz.app/privacy (one page for every tool with support).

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
