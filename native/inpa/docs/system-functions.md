# System functions

`CALL 0x81 sys N` hands slot N to the host. The slot numbers mean
different things in the two runtimes that run IPOs:

| Runtime | Table | Slots | Seen in |
|---|---|---|---|
| INPA (v5.x IPOs) | INPA's own | 159, 0x00… | inpax `core/src/types/system-functions.ts` (`SystemFunctionMap`) |
| NCSEXPERT (v1.x CABI IPOs) | NCSEXPER CABI | 99, 0x00–0x62 | ncsx `inpax-cabi-provider/src/ncsexper-syscalls.ts` (`NCSEXPER_CABI_SLOTS`, from ncsserv.exe, checked 68/68 against bytecode) |

They share some functions (settimer, testtimer, exit, the conversions,
strcat/strlen/midstr, simnum/simdigital, apiJob/apiResult*), but under
different ids. The rest of the CABI table is CDH* (NCS coding: FSW/PSW,
CBD data, BinBuf, StrArray, errors) and has no INPA counterpart.

How the TS does it (verified by reading the code, 2026-11-28):
- inpax `interpreter.ts` `callSystemFunction`: host overrides
  (`VMConfig.systemFunctions`) first, then the interpreter's internal set
  (state machines, timers, conversions, …), then the dispatcher
  (UI/EDIABAS/PEM/DTM/SPS providers). Arguments are popped by the
  signature string, last parameter first; `out`/`inout` are refs written
  back after the call; `popFrame()` rebalances the stack afterwards.
- ncsx `apps/web/src/lib/cabi-syscall-overrides.ts` builds all 99 slots
  as overrides from the slot table: EDIABAS slots go to `CabiProvider`,
  utilities write sane out values, observability slots pop and no-op,
  ids above 0x62 throw.
- `CALLE` (0x0D) is the DLL import path (`runtime.nativeImports`), by name.

## C design (built: `include/inpax/vm.h`, `src/systab.c`, `src/builtin.c`)

- `tools/gen-systab.mjs` writes both tables from the TS sources (inpax's
  `systemFunctions`, ncsx's `NCSEXPER_CABI_SLOTS`): name, then one byte
  per parameter (direction << 4 | type). It also writes slot enums
  (`IPX_SYS_*`, `IPX_CABI_*`) for the host's switch.
- The VM pops the arguments by those parameters, last first, the way the
  dispatcher's `collectArguments` does: ins converted as
  popString/popInt/popReal/popBool, outs as refs. Then it runs the
  function and drops the frame.
- **Built-ins** (`builtin.c`, the TS's internal functions) are matched to
  slots by name, so CABI's strcat, timers and conversions are the same C
  under their own ids. CDHDelay is delay. One exception: CABI's midstr
  counts from 1, as ncsx implements it. Everything else goes to
  `host->sys(vm, slot, args, n)`. The host answers with
  `ipx_out_num/ipx_out_str`, typed by the parameter.
- The table is picked per file: v1.x uses CABI, everything else INPA. The
  host can override that.
- No async: a function that waits blocks in the host (docs/vm.md).
- `CALLE` goes to `host->native(vm, name, sig, args, n)`, the way the TS
  reads the frame. With no host, the call is dropped.

## What backs the CABI table

The 99 slots are thin; the work is `CabiProvider` (ncsx, 1.6k lines)
plus the `CdhContext` it reads — FA, ZCS/CVT, CBD data, which ncsx's
coder/cabd/daten packages build. Porting the table is small; running
NCS coding on the unit needs that NCS side ported too. First milestone:
the table with EDIABAS, string, timer, BinBuf and StrArray slots working,
the CDH data slots no-op, so CABI IPOs run their read paths.

## togglelist

`togglelist(MultipleSelectFlag, ArgNumFlag, out ApiToggleString)` picks
from the screen's toggles: its empty LINEs (size 0), with the name in
arg1 and the mask in arg2 ("0xNN;0xNN;…"). The host's dialog answers the
1-based picks ("1 3"). With ArgNumFlag true those are the answer. With
false, the runtime ORs the picks' masks byte by byte into "0xNN;…", as
inpax's `toggle-list.ts` does: the string goes to STEUERN_LEUCHTE as it
is. Single select keeps the first pick. Checked with `inpascreen -t` on a
script of our own (masks of 3 and 4 bytes, both flags).
