# native

Build glue for PROBE's two C virtual machines. The C sources are **not in this repo**: they live in their own
repos and are checked out here as git submodules.

| Dir | Submodule | What | Std |
|---|---|---|---|
| `ediabas/` | [ediabasx-embedded](https://github.com/emdzej/ediabasx-embedded) | BEST/2 interpreter + EDIABAS wrapper, the shared `probe/` host ABI headers (platforms: posix, os9, esp32) | C11 |
| `inpa/` | [inpax-embedded](https://github.com/emdzej/inpax-embedded) | IPO (INPA) interpreter, scheduler, INPA/NCSEXPER syscall tables | C99, strictest target limits |

What stays here: `CMakeLists.txt` (builds both, plus the cross-VM `test/test_probe_inpa.c`), `wasm/` (the WASM
build and its export shims) and `package.json` (the `pnpm build` entry).

**Single source rule.** The C code exists once, in the two embedded repos. Target differences are build
conditionals there (ESP-IDF dual-mode `CMakeLists.txt`, `platform/{posix,os9,esp32}`, `PROBE_NO_FILE_OPS`), not
copies. Make C changes in the embedded repo, commit there, then bump the submodule here.

```bash
git submodule update --init                     # after cloning probe
cmake -S native -B build/native && cmake --build build/native && ctest --test-dir build/native
sh native/wasm/build.sh                         # needs llvm + wasi-libc; pnpm build runs it
```

The TS interpreters under `packages/` are the oracle and must stay in sync (differential tests in
`packages/ediabas/wasm/test`).

---

Designed and built in Poland by [Michał Jaskólski](https://emdzej.pl)
