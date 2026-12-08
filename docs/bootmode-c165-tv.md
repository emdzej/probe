# Bootmode: the C165 TV tuner module

Reading and writing the flash of BMW's analog TV tuner module (made by Loewe, board **37137.010**) through the
C165's silicon bootstrap loader (BSL), without desoldering anything. Bench only. The code is
`packages/nfs/bootmode/src/c165.ts`, the CLI is `probe nfs bootmode tv`, and in the web app it's
**Flash → Bootmode → TV module (C165)**.

Status (2026-12-08): reading is bench-verified. Two full reads from separate power-ups were byte-identical. The
write path (flash ID, sector erase, programming) runs on the ms43-emu CPU against an AM29F200BB model
(`scripts/verify-stubs.ts`); it has not been run on a module yet.

## The board

| Part | Role |
|---|---|
| Infineon SAF-C165-LM (MQFP-100), 18.432 MHz | the CPU. ROMless: all code runs from the flash |
| AMD AM29F200BB-90 (TSOP-48) | 256 KB, bottom boot, 16-bit: the firmware |
| ELMOS 10020B (SO-14) | the I-Bus transceiver, between the bus pin and C165 pins 20/21 (similar to the ELMOS E910.05) |
| TL7702B-style supervisor | reset |
| A pad outside the CPU shield, next to a ground pad | the boot jumper: to C165 pin 47 (P0L.4) through 8.2 kOhm |

C165 pins (MQFP): 20 = TxD0 (P3.10), 21 = RxD0 (P3.11), 47 = P0L.4, 81 = RSTIN. The C165 has one UART (ASC0),
shared by the I-Bus and the BSL.

## What's different from an MS42/MS43

1. **BSL ID `0xB5`** (C165), not `0xC5`.
2. **The module sleeps.** With 12 V on, it stays silent until it hears the bus. The C165 comes out of reset at the
   first byte (about 700 ms later its firmware announces itself, "device status ready, first since reset", from
   address `0xED`). So P0L.4 is sampled *then*: the boot pad has to be shorted through that first byte, and a
   wake byte goes before the BSL's `0x00`.
3. **The transceiver blocks the C165's replies.** With SEN/STA undriven and BCEN low, the transceiver's bit
   compare is on: when its TxD input and the bus disagree for more than 35-70 us (our bytes: the bus low, the
   C165's TxD high), it turns its transmitter off, and turns it back on only after both have been high for
   0.92-1.8 ms. The BSL answers ~0.1 ms after our stop bit, inside that window, so its ID never reaches the bus.
   Proved on the bench: with a second adapter's RX on pin 20, the `b5` shows there and never on the bus. Normal
   firmware waits for an idle bus before it talks, so the I-Bus works normally.
4. **No bus setup needed.** The reset configuration already maps the flash: SYSCON `0x0E00`, BUSCON0 `0x0680`
   (16-bit non-multiplexed), the other BUSCON/ADDRSEL 0. The flash shows at **0x040000** (and every 0x40000
   above: only A0-A17 reach it). 0x000000 is the boot ROM while the BSL runs.
5. **No XRAM.** Loader and stubs live in internal RAM (0xF600-0xFDFF). MiniMon uses 0xFA00-0xFBE7.

## Wiring

```
              send                                   receive
PC ── I-Bus adapter ── module I-Bus pin       PC ── TTL adapter RX ── C165 pin 20 (TxD0)
                      module GND ─────────────────── TTL adapter GND
12 V bench supply (current-limited) ── module; bus pulled up to 12 V (the adapter usually does it)
boot pad ── ground pad: shorted for the first step only
```

- **The split link** (`--link split`, the default; bench-verified): the bus adapter only sends, and a TTL
  adapter (5 V, or 5 V-tolerant) receives on pin 20. Leave the TTL adapter's TX unconnected: pin 21 is driven by
  the transceiver's push-pull RxD output, and the two would short each other.
- **The single-wire link** (`--link single-wire`; not yet tested): pull the transceiver's SEN/STA (its pin 10;
  on this board it goes only to a C165 pin) to GND through 2.2 kOhm. The datasheet calls this "forced transmit
  status": the transmitter stays on, the C165's bytes reach the bus, and it hears its own echo like a K-line ECU.
  Then one bus adapter does everything, with PROBE's K-line MiniMon. Remove the resistor afterwards.
- 9600 baud: the transceiver is rated to 9600.

## A session

1. Power off. Short the boot pad. Power on. Keep the pad shorted.
2. `probe nfs bootmode tv probe --bus <bus adapter> --rx <TTL adapter> --id`: one `0x00` wakes the module (and
   resets the C165 into the BSL); after 1.5 s the BSL `0x00` gets `b5`; the 32-byte loader runs (`01`), then
   MiniMon (`03`). It prints the bus registers, the first bytes of the flash (`FA 00 00 02`: a C166 `JMPS`) and
   the flash ID (`0x0001/0x2257`, AMD AM29F200BB).
3. Release the pad. It's only sampled at reset; leaving it shorted pulls data line D4 low through 8.2 kOhm,
   which the flash overrides, but there's no reason to keep it.
4. `read -o dump-1.bin`: 256 KB, every 1 KB block read twice and compared, ~9.5 minutes at 9600.
5. Power-cycle with the pad shorted again and take a second read; `cmp` the two. Keep both, in two places.
6. Writing: `write -i new.bin --current dump-1.bin --yes` writes only the sectors that differ. It reads the flash
   ID first and stops before erasing if it's wrong (writes not reaching the chip), erases and programs each
   sector, then reads it back.

If the module answers the wake byte (`0xED` on pin 20, or I-Bus frames), its firmware booted: the pad wasn't
shorted at the first byte. Held by hand, the pad's contact proved unreliable; solder a jumper for the session.

In the web app each step after the first reuses the running MiniMon, so only the first needs the power-up ritual.

## Protocol

Standard C16x BSL and MiniMon, from Infineon's AP16012 (bootstrap loader) and AP16064 (MiniMon):

| Step | Host sends | Module answers |
|---|---|---|
| wake | `00` | nothing (the C165 is starting) |
| BSL | `00` (8N1: the BSL times it and sets its baud) | `B5` |
| loader | 32 bytes (`LOAD.hex`, at 0xFA40) | `01` |
| monitor | 392 bytes (`MINIMON.hex`, at 0xFA60) | `03` |
| commands | `CMD` | `AA`, then payload, data, `EA` |

MiniMon commands: `82` write word, `CD` read word, `84` write block, `85` read block, `9F` call function (R8-R15
in and out), `33` checksum, `93` test. Addresses are 24-bit little-endian.

Over the split link the C165 never hears its own bytes, so it needs the **plain UART** MiniMon pair
(`LOAD.hex` waits on the transmit flag, `9A B6 FE 70`); the K-line pair (`LOADK.hex`, `9A B7 FE 70`) waits to
receive its own echo and would stall. Both pairs are bundled, unmodified, from MiniMon v2.30.

## Memory map during the session

| Address | What |
|---|---|
| 0x000000-0x007FFF | the BSL's boot ROM (not the flash) |
| 0x040000-0x07FFFF | **the flash** (aliased every 0x40000) |
| 0x00F600 | ID stub (`PROBE_STUB`) or erase stub (`ERASE_STUB`), both position-independent |
| 0x00F700 | `C165_PROGRAMMER_STUB` |
| 0x00F800-0x00F9FF | programming data buffer (256 bytes used) |
| 0x00FA00-0x00FBE7 | MiniMon: registers 0xFA00, stack 0xFA20, loader 0xFA40, monitor 0xFA60 |

AM29F200BB sectors (bottom boot): 0 = 0x00000 (16 KB), 1 = 0x04000 (8 KB), 2 = 0x06000 (8 KB),
3 = 0x08000 (32 KB), 4 = 0x10000, 5 = 0x20000, 6 = 0x30000 (64 KB each).

## The stubs

- **`PROBE_STUB`** (shared with MS42/MS43): AMD autoselect (AA/55/90 to 0x5555/0x2AAA, word mode), reads the
  manufacturer and device IDs, resets. Segment in R10 (write) and R11 (read): 0x04 here.
- **`ERASE_STUB`** (shared): six-cycle sector erase, DQ7/DQ5 polling, checks the first word is blank. R9 = sector
  offset in its segment, R10/R11 = the sector's segment.
- **`C165_PROGRAMMER_STUB`** (new, `scripts/build-stubs.ts`): word programming with DQ7/DQ5 data polling and a
  poll limit, the flash segment in R12 (MS42's programmer hard-codes segment 0x10 and waits a fixed 300 us).
  R9 = bytes, R10/R11 = source, R12/R13 = destination. R15 = 0 OK, 1 DQ5 timeout, 2 verify mismatch, 3 poll
  limit; R8 = the failing offset. Skips erased words.

The stubs are hand-assembled. `scripts/verify-stubs.ts` checks them on the C167 core of ms43-emu against an
AM29F200BB model: IDs, every sector size, programming, a failed program, and writes that never reach the chip
(the stubs return instead of hanging, and the ID check then fails, which is what stops a write before erasing).

## Safety

- Read twice, from separate power-ups, and keep both copies before any write.
- A write that fails part-way leaves the module unable to boot, but the BSL is silicon: the same session can
  rewrite it from the backup.
- No firmware, dumps or BMW data in this repo: the module's flash stays on your machine.
