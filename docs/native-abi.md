# Native VM host ABI (draft v0)

Status: **draft for review**, 2026-12-05. Decided: C in `native/` is the canonical VM core, one source tree, many
targets (POSIX, OS-9, ESP-IDF, WASM, Apple). This doc defines the one host interface all of them implement.
navx session answered 2026-12-05 (see section 10: OS-9 constraints and the compatibility surface), which resolves
the **[navx?]** points below.

Derived from the current headers: `ediabasx/{vm,ediabas,transport,serial}.h` and `inpax/{vm,inpa,ipo}.h`.

## 1. Why the current API can't go to WASM as-is

| Blocking point today | Where | Problem in a browser / WASM |
|---|---|---|
| `transport->send(req, resp)` = one request/response exchange | `transport.h`, called from `opcodes_comm.c` | Web Serial / WebSocket / BLE are async |
| `sgbd_loader`, `table_loader` return `prg` + bytes synchronously | `vm.h` | File System Access, fetch are async |
| `ops->job` (EDIABAS from INPA) returns 0/error synchronously | `inpa.h` | the job *is* the other VM + wire |
| `ops->dialog`, `ipx_host_t.sys` "blocks in the host, which can pump its own events" | `inpa.h`, `vm.h` | a browser cannot block |
| `sleep_ms` | `ipx_host_t`, `ipx_inpa_ops_t` | cannot block |

Good news: the suspension points are **already coarse**. BEST/2 talks through one `send()` per exchange, not per
byte, and the IPO VM is already round-based (`ipx_vm_tick` every ~16 ms). So we need a small, uniform mechanism,
not a rewrite.

## 2. Design rules

1. **Core is pure.** No libc I/O, no `FILE*`, no `malloc` hidden in hot paths, no OS calls, in `src/`. (Today
   `edxn_vm_t.files[]` holds `FILE *`: it moves behind the host, see 4.4.)
2. **The core never blocks.** Anything that needs the outside world returns a **suspension**; the host does the
   work and **resumes**. Blocking targets (POSIX, ESP32, OS-9) just resume immediately in a loop; they lose nothing.
3. **One suspension protocol for both VMs**, so one host adapter and one WASM glue serve both.
4. **Flat C ABI.** Opaque handles, scalar args, `(ptr,len)` buffers owned by the caller for the duration of the
   call. No struct layout is part of the ABI (the VM structs are big and change); access goes through getters.
5. **Strictest-target friendly:** C99 headers, no function pointers *taken in code* on OS-9 (host tables are
   `static const` data, as `ipx_host_t` already is), static RAM bounded and documented. **[navx?]**
6. **Versioned.** `probe_abi_version()` returns `MAJOR<<16 | MINOR`; additive changes bump MINOR.

## 3. The suspension protocol

```c
typedef enum {
  PROBE_DONE = 0,      /* finished; read the result */
  PROBE_ERROR,         /* failed; probe_last_error() */
  PROBE_WAIT_EXCHANGE, /* send req, collect resp (wire) */
  PROBE_WAIT_FILE,     /* need the bytes of a named file (SGBD, table, INI, IPO data) */
  PROBE_WAIT_TIME,     /* sleep / wake-me-at (delay, timeouts) */
  PROBE_WAIT_UI,       /* IPO only: a dialog needs the user's answer */
  PROBE_WAIT_JOB       /* IPO only: an EDIABAS job the host must run (through the other VM) */
} probe_status_t;
```

A VM exposes `step`/`run` that returns a status. On a `WAIT_*` status the VM has stored a **request descriptor**
(read with getters) and is parked at that opcode / system call. The host answers with exactly one `probe_*_reply`
and calls `run` again. The VM never re-executes the opcode: the reply is consumed when it resumes.

Request/reply pairs:

| Status | Request getters | Reply |
|---|---|---|
| `WAIT_EXCHANGE` | `probe_req_kind` (normal, raw, frequent-tx, frequent-rx, stop-frequent), `probe_req_bytes/len`, `probe_req_timeout_ms`, `probe_req_resp_cap` | `probe_reply_exchange(err, resp, len)` |
| `WAIT_FILE` | `probe_req_name` (e.g. `MS420DS0.prg`), `probe_req_file_kind` (sgbd, table, ini, ipo, data) | `probe_reply_file(err, bytes, len)` (VM copies or takes ownership by flag) |
| `WAIT_TIME` | `probe_req_ms` | `probe_reply_time(now_ms)` (host waited, or arms a timer) |
| `WAIT_UI` | the existing `ipx_dialog_t` | `probe_reply_dialog(answer)` |
| `WAIT_JOB` | ecu, job, params, results (strings) | `probe_reply_job(err)`; results then read via the EDIABAS VM |

Synchronous convenience (what POSIX/ESP32/OS-9 use):
`probe_run_blocking(vm, host_ops)` loops `run` and services each `WAIT_*` through today's vtables
(`edxn_transport_t`, loaders, `ipx_inpa_ops_t`). **Existing platform code (`platform/posix`, `platform/os9`) keeps
working unchanged**: the blocking vtables become the "sync host" implementation of the same protocol.

## 4. BEST/2 (`native/ediabas`)

### 4.1 Handle API

```c
typedef struct probe_ediabas probe_ediabas_t;       /* wraps edxn_ediabas_t */
probe_ediabas_t *probe_ediabas_new(void);
void             probe_ediabas_free(probe_ediabas_t *);

/* Interface capabilities the host offers (what the transport vtable fed through `interface_type`,
   `ignition_mv`, optional xraw/xprog/... today). Bitset, so the VM can fail "not supported" without asking. */
void probe_ediabas_set_caps(probe_ediabas_t *, uint32_t caps, uint32_t iface_version);

/* load_sgbd + exec keep today's semantics (INFO/INITIALISIERUNG/IDENT/variant swap, [system, data...] shape). */
probe_status_t probe_ediabas_load_sgbd(probe_ediabas_t *, const char *name);   /* may WAIT_FILE */
probe_status_t probe_ediabas_exec(probe_ediabas_t *, const char *job, const char *args,
                                  const uint8_t *bin, size_t bin_len);       /* may WAIT_EXCHANGE/FILE/TIME */
probe_status_t probe_ediabas_resume(probe_ediabas_t *);                        /* after any reply */
```

### 4.2 Where the suspension goes in the existing code

`opcodes_comm.c` currently calls `vm->transport->send(...)` and uses the result in the same opcode. New shape:
the opcode records the request in `vm->pending` and returns `EDXN_E_WAIT`; the main loop returns
`PROBE_WAIT_EXCHANGE` **without advancing `pc`**. On resume the opcode runs its *second half* using the stored
reply (a per-opcode `resume` hook, only for the ~10 opcodes that touch the wire/loader: xsend, xsendr, xrecv,
xawlen, xstate, xloopt, xraw, tabsetex, GRP variant swap, `fopen`-family).

This keeps all non-I/O opcodes untouched, which is the large majority of the 184.

### 4.3 What stays in TS

The TS `Ediabas` already awaits the transport. It becomes the **host** for the WASM build: it runs the loop in 3
and does the `await` between `run` calls.

### 4.4 `FILE *` and the shared parts

`edxn_file_handle_t.files[]` (BEST/2 file opcodes) uses `FILE *`. Move behind `WAIT_FILE`-style host ops
(`open/read/write/close` by handle) or, on the strictest targets, compile them out with a feature flag.
Everything else (`shm`, `cfg`, tables, results) is in-memory and fine.

## 5. IPO (`native/inpa`)

The IPO VM is already cooperative: `ipx_vm_tick()` per ~16 ms round. Only the system-function boundary is
synchronous. Changes:

- `ipx_host_t.sys` and `ipx_inpa_ops_t.{job,dialog,read_file,sleep_ms}` may return a new `IPX_PENDING`. The VM
  parks the *call* (system function slot + popped args are already materialised in `ipx_arg_t[]`) and the tick
  returns `PROBE_WAIT_*`. The host completes it (`probe_reply_*`) and the next tick finishes the call and writes
  OUT/INOUT arguments (`ipx_out_*`) as today.
- **`WAIT_JOB` is the one that couples the two VMs:** the IPO VM asks for an EDIABAS job; the host runs it on the
  one shared `probe_ediabas_t` lane and returns the result sets through `probe_reply_job`. This is exactly the
  "single INPA host, single EDIABAS instance, single connection" requirement, now expressed in the ABI.
- UI stays a pull model: `ipx_inpa_ui()` returns the screen state, `changed()` is a hint. WASM glue copies the cell
  buffer out (or exposes it as a view into linear memory).

## 6. WASM export surface (sketch)

One module per VM or one combined module (decide by size, **[navx?]** if embedded wants the same split).
Exports are the `probe_*` functions above, plus `probe_alloc/free` for host-owned buffers, and getters instead of
struct access. The JS glue (`@emdzej/probe-ediabas-wasm`) implements `IEdiabas` on top:
`job()` = `exec` then a `while (status !== DONE) { await service(status); status = resume() }` loop. Same
`EdiabasInterface` (TS) already used for the cable is what serves `WAIT_EXCHANGE`, so cable code is shared with
the TS VM during the transition.

Apple: link `native/` as a SwiftPM C target; same `probe_*` API, host written in Swift. WasmKit is an optional
alternative host (sandboxed plugins), not required.

## 7. Conformance (how we keep C and TS honest)

1. **Fixtures are synthetic** (generated PRG/GRP and IPO files; no BMW data in the repo).
2. **Differential runner:** one tool feeds the same fixture + job list to the TS VM and the C VM over a *recorded
   wire* (scripted ECU responses) and diffs: result sets, flags, error codes, and the sequence of
   `WAIT_EXCHANGE` requests. Same idea as `ipxrun` vs `tools/ipxrun.mjs`, generalised.
3. **Local real-file mode** (never in CI, never committed): the same runner against the owner's own SGBD/IPO
   trees, as `inpax-embedded` does for 2,647 IPOs today.
4. Behaviour changes land in C and TS together; CI runs the differential suite.

## 8. Migration order

1. Add `probe_status_t` + request/reply plumbing and the **sync host adapter** over today's vtables. No behaviour
   change; existing ctests and `ipxrun` must stay green.
2. Make the ~10 BEST/2 wire/loader opcodes suspendable; prove with a *scripted async host* in C tests.
   - **2a DONE (wire):** all transport-touching opcodes. Mechanism: *replay*, not per-opcode resume hooks. In async
     mode the VM's transport is a proxy; the first unanswered call parks (`EDXN_WAIT`, `vm->io->pending`), the VM
     restores `pc` and returns; after `probe_ediabas_reply` the same opcode re-executes and the proxy replays the
     answers already received (`edxn_io_t.log`), so multi-call opcodes (xsetpar, xreset) work and the opcode code
     is unchanged except `comm_error` passing the park through. `exec` is a re-entrant state machine
     (`edxn_ediabas_resume`). Sync mode (`vm->io == NULL`) is bit-for-bit the old path.
   - **2b DONE (time, files):** `PROBE_WAIT_TIME` (`wait`/`waitex`), `PROBE_WAIT_FILE` (SGBD load, variant swap,
     `tabsetex` external tables; bytes are copied in by `probe_ediabas_reply_file`, parsed by the replayed loader).
     A host-supplied sync loader is still honoured in async mode. The exec state machine gained swap stages
     (`swap_pending`, `epi_checked`); test_probe covers a .grp: INIT, IDENT wire, variant fetch, user job wire.
   - **2c DONE (fopen family):** the core no longer holds `FILE *`. `fopen` reads the whole file through
     `vm->file_loader` (`edxn_file_loader_fn`, `probe_ediabas_host_t.file_loader`) and `fread/freadln/fseek/
     fseekln/ftell/ftellln/fclose` serve it from memory (read-only, as before). Sync default: a stdio loader;
     async default: `PROBE_WAIT_FILE` with `PROBE_FILE_DATA` (the replayed `fopen` takes the bytes). Built with
     `-DPROBE_NO_FILE_OPS` the opcodes stay decodable but `fopen` always yields handle -1 and no stdio file
     symbols are linked (OS-9/ESP32 builds that have no files). Test: `test_probe.c` `test_file_ops` (sync loader,
     async WAIT_FILE, refused file).
     tabsetex's WAIT path: `test_async_tabsetex` (PROBE_FILE_TABLE request, reply, cache hit on the second call).
   - **Assembler:** `assemble()` in `@emdzej/probe-ediabas-best-parser` (inverse of the disassembler, labels for
     jumps) builds the synthetic code for the differential suite (`packages/ediabas/wasm/test/differential.spec.ts`,
     one case per opcode family). Its first catch: both VMs sign-extended 32-bit values as `v - (1 << 32)` (= v-1
     in JS, undefined in C), so `asr`, `mult` and `fix2dez` were wrong for negative longs; fixed in both
     (`edxn_sext` / `signExtend`) with expected-value cases. Review then found `strcat` wrong in both: it appended raw
     bytes after the NUL; the C# reference (OpStrcat) joins the NUL-terminated texts and re-terminates. Fixed, with
     expected values from the reference (CAT = "abcdef"; `scat` stays a raw-array concat). Known divergence left as
     is: the string budget is 1023 bytes in TS (ARRAY_MAX_SIZE) and 256 in C (EDXN_S_REG_MAXLEN).
   - fopen holds the whole file in RAM, capped at `EDXN_FILE_MAX_BYTES` (default 1 MiB, override with -D). An
     empty file is a valid file in both sync and async mode.
3. IPO: `IPX_PENDING` for `job`/`dialog`/`sleep`. **DONE (core):** a host `sys` (or an inpa op: `job`, `dialog`,
   new `wait_ms`) may return `IPX_PENDING`; the VM parks the popped arguments (`ipx_park_t`, in the VM struct),
   `ipx_vm_tick` returns with `ipx_vm_parked()` set, and the next tick *repeats the same call* so the host answers
   from what it recorded (same replay idea as BEST/2). Only menu items, state machines and the startup function
   may park (`ipx_vm_can_park`); screen functions stay synchronous. `read_file`/`exists` stay synchronous for IPO
   (the host serves them from a prefetched/virtual FS); `WAIT_FILE` for IPO is a later decision if that is not enough.
   Test: `test/test_park.c` (program built in memory).
   **`probe_inpa_*` handle DONE** (`include/probe/inpa.h`, `native/inpa/src/probe_inpa.c`): `probe_inpa_tick` returns
   `PROBE_WAIT_JOB` / `WAIT_UI` / `WAIT_TIME`; the host answers with `probe_inpa_reply_job|dialog|time`. A job is
   run by the host on the ONE `probe_ediabas_t` (load SGBD if needed, exec, service its `WAIT_*`), and the results
   travel back as a blob (`probe/results.h`, written by `probe_ediabas_export_results`), so the two VMs can be
   separate WASM modules. `native/test/test_probe_inpa.c` drives both VMs end to end (script -> job -> wire ->
   results -> script) with programs built in memory. TODO: dialogs/delays through the handle are untested; the IPO
   glue in inpa.c is exercised only via the job path.
4. WASM target + TS glue; differential suite green.
   - **4a DONE (modules):** `native/wasm/build.sh` builds `probe-ediabas.wasm` (~114 KB) and `probe-inpa.wasm`
     (~110 KB) from the one C tree with llvm + wasi-libc (`brew install wasi-libc wasi-runtimes`), `-Os`, one module per
     VM. Exports are the `probe_*` functions by name plus `probe_wasm_{alloc,free,ediabas_new,inpa_new,abi_version}`;
     the IPO module imports six sync host functions (`probe.read_file|exists|now_ms|clock|log|changed`), nothing that
     waits. wasi-libc's WASI imports are satisfied by a stub (Node: `node:wasi`; browser: a small shim).
     `native/wasm/test/smoke.mjs` drives a WAIT_FILE round trip through the real .wasm.
   - **4b DONE (BEST/2 glue):** `@emdzej/probe-ediabas-wasm` (`EdiabasWasm implements IEdiabas`): the host loop serves
     the parked wire ops through the existing `CommunicationInterface`, file fetches and delays. A first
     **differential suite** (`test/differential.spec.ts`) runs the same synthetic SGBD and scripted cable through the TS
     interpreter and the C VM and compares data sets and wire traffic (3 cases, equal).
   - **4c DONE (INPA glue):** `@emdzej/probe-inpa-wasm` (`InpaWasm`): `start/tick/run`, jobs served on any `IEdiabas`
     (the ONE lane; results go back as the blob), dialogs through `onDialog`, delays through the host, sync
     `readFile` over a prefetched VFS, UI as JSON + the raw cell grid (`ui()`, `grid()`, `rowText()`), keys, pager,
     scriptselect tree. Tests drive synthetic IPOs (builder in `test/ipo.ts`) through the real module.
     Lesson: `IPX_PENDING` must not collide with legitimate op returns (dialog's `1`, a job's error code), it is
     now `0x4000`.
   - **4d TODO:** an SGBD assembler to grow the
     differential suite to every opcode family, a browser WASI shim check, `pnpm build` wiring for the .wasm.
5. Retire TS VM as default only after real-file parity.

## 9. Open questions

- **[navx?]** OS-9 limits on a suspendable core (extra state in the VM struct, stack depth, static data budget).
- **[navx?]** Which symbols navx-apps (`edbxd`, `apps/inpax/host.c`, `ipxrun`) call directly; are renames
  acceptable if a `compat` header keeps the old names for one release?
- ~~One WASM module or two?~~ **Decided (owner, 2026-12-05): one module per VM** (`probe-ediabas.wasm`, `probe-inpa.wasm`).
  `WAIT_JOB` therefore crosses the host (JS routes it to the EDIABAS module), which is what the single
  shared lane needs anyway.
- BEST/2 `FILE *` opcodes: host-mediated, or compiled out on small targets?
- Thread/Worker model for the WASM host: one Worker owns both VMs (simplest; matches single connection).

## 10. Constraints and compatibility surface (from navx, 2026-12-05)

**OS-9 build rules (hard):** all state in the VM struct, no stack growth, no recursion, no `alloca`; never take a
function's address in code at runtime (`$gp` thunk problem), function pointers only in **static data tables**
(`ipx_host_t`, the opcode table, `*_fn` data pointers); fixed 64 KB stack (`0x10000`); static data under ~64 KB or
the module needs build.mjs's `largeData` flag; no hardware mul/div in checked code paths (`checkNoMulDiv`,
`padHiLo` for the numeric code in `jsnum.c`); C99. A resumable core fits: `ipx_inpa_tick` already is one and BEST/2
dispatches by opcode table.

**Source-compat surface (must not break; navx-apps compiles our sources by name):**
- Keep include prefixes `include/ediabasx/` and `include/inpax/`, and the `src/` filenames
  (`decode, ediabas, flags, opcodes_{arith,comm,flow,misc,result,string,table}, prg, registers, result, stack,
  table, vm` + `platform/os9/{loaders,serial}.c`; `ipo, vm, sched, builtin, systab, jsnum, inpa` + `test/ipxrun.c`).
  New source files are added to navx-apps's `build.mjs` list **by a patch we send**, never silently.
- Keep names and signatures of `edxn_ediabas_{init,exec,exec_data,free,get_sets,load_sgbd,set_sgbd_loader,
  set_table_loader,set_transport}`, `edxn_prg_{parse,describe}`, `edxn_serial_{create,destroy,transport,release,
  quiet_ms}` (built with `-DEDXN_OS9`) and `ipx_inpa_{new,start,tick,next,key,scroll,ui,vm,user,path,scripts,
  set_visible,error,free}` + `ipx_scripts_free`.
- Consequence for the ABI: the `probe_*` API is **additive**. The existing `edxn_*` / `ipx_*` calls stay as the
  synchronous host (they run the suspension loop internally); `probe_*` is the new layer WASM/Apple use.
