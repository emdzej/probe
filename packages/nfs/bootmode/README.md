# @emdzej/probe-nfs-bootmode

Bootmode (Infineon C16x BSL) flashing for BMW MS42 / MS43 engine ECUs,
Bosch ME 7.2, and the C165 TV tuner module (see [below](#the-c165-tv-tuner-module)):
anything built on the C16x / ST10 family. Bypasses
DS2 entirely: at power-on with the BOOT pin grounded, the C167 mask
ROM enters its silicon Bootstrap Loader; this package uploads
**MiniMon** (Christian Perschl / Infineon AP16064) into the MCU's
internal RAM and then drives the standard MiniMon command set to
read, erase, and program the AMD AM29F400B flash chip.

> ⚠️ **Bench programming only.** The C167 BOOT pin isn't exposed on
> the OBD-II connector; this only works against an ECU pulled from
> the vehicle and wired to a bench harness (12 V, GND, K-line, BOOT
> pin to ground at power-up).

## What's in the package

- **Bundled binaries** (`bundled/`): the MiniMon v2.30 blobs, verbatim, and PROBE's own stubs:
  - `LOADK.hex` — 32-byte primary loader, K-line variant (the BSL hard-caps this size)
  - `MINIMONK.hex` — secondary monitor, K-line variant (~394 bytes)
  - `LOAD.hex` / `MINIMON.hex` — the plain UART pair, for links where the
    MCU doesn't hear its own echo (the C165 split link)
  - PROBE's flash stubs (not MiniMon), built by `scripts/build-stubs.ts`: `PROBE_STUB`
    (autoselect ID), `ERASE_STUB`, `PROGRAMMER_STUB` (MS42/MS43) and
    `C165_PROGRAMMER_STUB` (TV module)
  - `manifest.json` — SHA-256 hashes; verified at runtime before any
    bytes go on the wire (`verifyBundleIntegrity()`)
  - `README.md` — provenance + license details
- **Intel HEX parser** (`parseIntelHex`, `flattenIntelHex`) — type 00 /
  01 / 02 / 03 / 04 / 05 records with checksum verification
- **Serial transport** (`NodeBootmodeTransport`, `MockBootmodeTransport`)
  — 8N1 at chosen baud, byte-by-byte echo verify
- **Handshake** (`performHandshake`) — the auto-baud `0x00` probe,
  BSL identification byte check, two-stage loader upload with
  per-byte echo verification and stage-boundary acknowledge bytes
- **MiniMon client** (`MinimonClient`) — the six primitive commands
  with `A_ACK1` / `A_ACK2` framing:
  - `0x82` `C_WRITE_WORD`, `0xCD` `C_READ_WORD`
  - `0x84` `C_WRITE_BLOCK`, `0x85` `C_READ_BLOCK`
  - `0x9F` `C_CALL_FUNCTION` (8 register words in/out)
  - `0x33` `C_GETCHECKSUM`
- **Flash driver wrapper** (`FlashDriver`) — uploads the AM29F400B
  driver into RAM and exposes `unlock` / `eraseSector` / `eraseRange` /
  `programBlock` / `getState` via `C_CALL_FUNCTION` with the FC
  sub-commands (`0x00` program, `0x01` erase, `0x06` get-state,
  `0x11` unlock)
- **Session orchestrators** — `readFullFlash`, `writeFullFlash`,
  `probeBootmode` for end-to-end flows

## Install

```bash
pnpm add @emdzej/probe-nfs-bootmode
```

The CLI front-end lives in `@emdzej/nfsx-cli` (`nfsx bootmode …`); see
[the nfsx README](../../README.md) and `nfsx bootmode --help`.

## Programmatic usage

```ts
import {
  probeBootmode,
  readFullFlash,
  writeFullFlash,
  verifyBundleIntegrity,
  C167CR_BSL_ID,
} from '@emdzej/probe-nfs-bootmode';

// 1. Optional: verify the bundled MiniMon blobs match their SHA-256.
const integrity = verifyBundleIntegrity();
if (!integrity.allValid) throw new Error('bundled blobs corrupted');

// 2. Probe — handshake + read flash chip ID, then disconnect.
const id = await probeBootmode(
  {
    device: '/dev/cu.usbserial-XXXX',
    baud: 19200,
    defaultTimeoutMs: 2000,
    expectedBslId: C167CR_BSL_ID, // 0xC5 for MS42/MS43
  },
  (p) => console.error(`[${p.stage}] ${p.message}`),
);
console.log(`flash mfr=0x${id.manufacturer.toString(16)} dev=0x${id.device.toString(16)}`);

// 3. Dump 512 KB.
const dump = await readFullFlash({
  device: '/dev/cu.usbserial-XXXX',
  baud: 19200,
  defaultTimeoutMs: 5000,
});
await fs.writeFile('dump.bin', dump);

// 4. Write 512 KB (this is destructive).
const image = await fs.readFile('modified.bin');
const result = await writeFullFlash(image, {
  device: '/dev/cu.usbserial-XXXX',
  baud: 19200,
  defaultTimeoutMs: 5000,
});
console.log(result); // { verified: true }
```

## How it works (the short version)

1. **Power on the bench-wired ECU with BOOT pin grounded** — the C167
   mask ROM enters BSL instead of jumping to flash, listens on ASC0
   for the auto-baud calibration byte.
2. **Host sends `0x00`** — the BSL uses its bit pattern
   (`0 00000000 1`) to measure the bit time and configure its UART
   divider to the host's chosen baud.
3. **BSL replies with the C16x derivative ID byte** — `0xC5` for the
   C167CR in MS42/MS43, `0xAA` for the C167 used in ME 7.x.
4. **Host uploads exactly 32 bytes** (the `LOADK.hex` primary loader)
   byte-by-byte with echo verification — the BSL hard-caps at 32.
5. **BSL jumps to the primary** — primary reads the rest of the
   `MINIMONK.hex` stream, copies it to a larger RAM region, and jumps
   there. Each stage signals completion with a known ACK byte
   (`I_LOADER_STARTED = 0x01`, `I_APPLICATION_STARTED = 0x03`).
6. **MiniMon is now in charge** — the host uploads `A29F400B.hex` into
   RAM via `C_WRITE_BLOCK`, then drives erase/program through
   `C_CALL_FUNCTION` with `FC_UNLOCK` → `FC_ERASE` → `FC_PROG` →
   readback verify via `C_READ_BLOCK`.

Full protocol-level explanation, with the stub disassembly, in
`docs/bootmode.md` of the frozen nfsx repo (the MS42/MS43 path moved here
unchanged).

## The C165 TV tuner module

BMW's analog TV tuner module (Loewe, board 37137.010): a ROMless C165 with a
256 KB AMD AM29F200BB, on the I-Bus. `src/c165.ts`; the CLI is
`probe nfs bootmode tv probe|read|write`, the web app's Flash → Bootmode has a
"TV module (C165)" target. What's different: BSL ID `0xB5`; the module sleeps,
so a wake byte goes first and the boot pad is held through it; its bus
transceiver's bit compare blocks the C165's replies, so the default **split
link** sends on the bus adapter and receives with a TTL adapter on C165 pin 20
(`SplitBootmodeTransport`, with the plain UART MiniMon pair); no bus setup (the
flash shows at 0x040000); stubs in internal RAM. The full write-up:
[`docs/bootmode-c165-tv.md`](../../../docs/bootmode-c165-tv.md).

```ts
import { connectC165, readC165Flash, writeC165Flash, SplitBootmodeTransport } from '@emdzej/probe-nfs-bootmode';
import { NodeBootmodeTransport, createNodeBundleLoader } from '@emdzej/probe-nfs-bootmode/node';

const transport = new SplitBootmodeTransport(
  new NodeBootmodeTransport({ device: '/dev/cu.usbserial-BUS', baud: 9600, defaultTimeoutMs: 3000, hasAdapterEcho: false }),
  new NodeBootmodeTransport({ device: '/dev/cu.usbserial-TTL', baud: 9600, defaultTimeoutMs: 3000, hasAdapterEcho: false }),
);
await transport.open();
const bundle = createNodeBundleLoader();
const mm = await connectC165({ transport, bundle }); // wake, BSL (0xB5), LOAD + MINIMON
const image = await readC165Flash(mm); // 256 KB, every block read twice
// writeC165Flash(mm, bundle, next, { current: image }) writes only the sectors that differ
```

### Checking the stubs

The stubs are hand-assembled. Run them on a real C166 CPU model before they
touch a board:

```sh
node --experimental-strip-types scripts/build-stubs.ts    # rebuild (MS42/MS43 stubs come out byte-identical)
MS43_EMU_CORE=…/ms43-emu/packages/core/dist \
  node --experimental-strip-types scripts/verify-stubs.ts  # ms43-emu's C167 core + an AM29F200BB model
```

## Provenance and licensing

The three bundled `.hex` files are unmodified copies from the MiniMon
v2.30 distribution by Christian Perschl, distributed by Infineon as
freeware. See [`bundled/README.md`](bundled/README.md) for full
provenance, license terms, and integrity details.

References:

- [MiniMon project page](http://www.perschl.at/minimon/)
- [Infineon AP16064 — MiniMon application note](https://www.infineon.com/assets/row/public/documents/10/47/ap1606412-minimon.pdf?fileId=db3a3043133ffd300113444e0b810219)
- [Infineon AP16012 — C16x Bootstrap Loader](https://www.infineon.com/dgdl/ap1601210_Bootstrap_Loader_IDB.pdf?fileId=db3a304318a6cd680118cb945a2140bc)
- [EcuProg7/C167BootTool](https://github.com/EcuProg7/C167BootTool) — independent open-source host implementation (GPL v3)

## Status

- **MS42/MS43:** bench-verified in nfsx (2026-06-01): MiniMon + custom
  stubs wrote and read back a full 512 KB image, compared clean; the JMG
  path matched byte for byte. Not re-run on hardware since the move into
  PROBE (`docs/bench-checklist.md`).
- **C165 TV module:** reading bench-verified (2026-12-08: two reads from
  separate power-ups, byte-identical). Writing is checked on the ms43-emu
  CPU, not yet on a module.

The host-side code aborts on echo mismatch, BSL-ID mismatch, or any
handshake stage failure rather than proceeding into a half-written state;
the C165 write checks the flash ID before erasing anything.
