# native

The one canonical C source tree for PROBE's virtual machines.

| Dir | What | Std |
|---|---|---|
| `ediabas/` | BEST/2 interpreter + EDIABAS wrapper (`include/ediabasx`, platforms: posix, os9, esp32) | C11 |
| `inpa/` | IPO (INPA) interpreter, scheduler, INPA/NCSEXPER syscall tables | C99, strictest target limits |

**Single source rule.** Consumers (navx-apps/OS-9, bimmerz-box/ESP-IDF, the WASM build, Apple apps) reference
these directories directly, by path. Do not vendor, fork or copy them. `ediabas/` stays a valid ESP-IDF
component directory (`idf_component.yml`, dual-mode `CMakeLists.txt`).

Build everything on the host:

```bash
cmake -S native -B build/native && cmake --build build/native && ctest --test-dir build/native
```

History: imported 2026-12-05 from `ediabasx-embedded` (live fork, 2026-11-30) and `inpax-embedded`. Those repos are
frozen; fix things here. The TS interpreters under `packages/` are the oracle and must stay in sync.
