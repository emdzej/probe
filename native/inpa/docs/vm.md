# The VM

A port of inpax's `packages/interpreter` (interpreter.ts, stack.ts,
execution-context.ts, screen-executor.ts, statemachine-executor.ts,
main-scheduler.ts, runtime/internal-functions.ts).

## How it's checked

`build/ipxrun` and `tools/ipxrun.mjs` run an IPO with the same tracing
host: every host system function, CALLE and UI call becomes one line. The
clock moves 16 ms per round, the date is fixed, and nothing answers. The
TS side switches the schedulers' timers off and runs a round in
`ipx_vm_tick`'s order. `-k round:item` presses a menu key.

Verified (2026-11-28):
- `startus.ipo` gives identical traces for 8 rounds, with and without
  F1, F10, Shift+F1 and F1 then Shift+F10.
- Every v4.4 and v5.x IPO in the user's local INPA (2,647 files, 5
  rounds each) gives identical traces. The exceptions are 122 files where
  the TS throws in CALLE (below). Scripts that wait forever for an input
  answer the tracing host never gives hang in both runtimes alike.
- v1.x (NCSEXPERT, the CABI table) isn't compared yet: the TS reference
  there is ncsx's override set, which needs its CDH context.

## Values

Each value has its INPA type and a JS kind (null, bool, number, string),
because the TS's arithmetic and comparisons are JavaScript's: `+` joins
when either side is a string, `===` is false between a bool and a number,
`/` gives fractions for ints, and so on. Numbers are doubles, as in JS.
Strings are reference-counted.

## Scheduling

The TS gives the screen, the state machine and the main scheduler a timer
each. Here the host calls `ipx_vm_tick` about every 16 ms, and one round
does, in order:
1. the pending `setmenu` bodies (setTimeout 0 in the TS)
2. the queued menu key
3. a state-machine tick
4. a screen tick

System functions that wait for the user block inside the host, which can
pump its own events meanwhile, like INPA's modal dialogs. Nothing in the
VM is async.

## Where the C differs on purpose

- **INOUT arguments** are read through the ref, as `getByRef` does. The
  TS dispatcher uses `getVariable(scope, index)`, which adds the frame
  offset to an index that already includes it. That affects 6 functions.
- **settimer without a screen** keeps timers 0–7. The TS's Map takes any
  number; the scripts we've read use 0–7.
- **scriptselect, deselect, start and stop** go to the host. The TS runs
  them internally (a UI script switch and its ControlSession), and those
  need the UI anyway.
- **CALLE with fewer arguments on the frame than its signature lists**
  (often the `%X` return slot) reads the missing ones as null. The TS
  throws "Stack index out of bounds" and the script stops, as in the
  `fileexist` helper many scripts share (116 files).
- **A REAL result as text** (INPAapiResultText with no format) has 15
  significant digits, trailing zeros dropped: 4245.9. The TS's String()
  shows the double's noise, 4245.900000000001. Verified on the bench
  MS43's FS_LESEN operating hours (MS430.IPO's quick read).
- **EDIABAS result formats** in INPAapiResultText, `[-][width][.precision]`
  and a type (C B I W L D R T, e.g. "-4.1R"), are applied. The TS knows
  only printf's and prints the value as String(): 4245.900000000001 where
  INPA shows 4245.9. Verified on the bench MS43 (MS430.IPO's quick read,
  F_BSZ_AKT).
- **Scope 0x43**, a state of a state machine (setstate's argument), is a
  handle like screens, menus and machines (0x40–0x42). The TS throws
  "Unsupported scope: 0x43" and the machine stops, as in S_STARTZ.IPO's
  START_KLIMALAUF.
- **Freeing:** a screen or context that is dropped while it's still
  running, such as a `setscreen` from inside a line, is freed on the next
  tick.
