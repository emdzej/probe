# Bundled MiniMon binaries

This directory contains Intel-HEX blobs from the **MiniMon v2.30**
distribution by Christian Perschl, distributed by Infineon as freeware.
They are used as-is, byte-for-byte from the original installer.

## Files

| File | Role | Size |
|---|---|---|
| `LOADK.hex` | Primary loader, K-line variant — exactly 32 bytes after HEX decoding. Uploaded into top-of-RAM by the C167 silicon BSL and then executed. | 90 bytes HEX / 32 bytes binary |
| `MINIMONK.hex` | Secondary monitor (Minimon kernel), K-line variant. Staged into RAM by the primary loader. Implements the `0x82/0xCD/0x84/0x85/0x9F/0x33` command set. | 970 bytes HEX / ~394 bytes binary |
| `LOAD.hex` | Primary loader, plain UART variant — 32 bytes. Waits for the transmit flag, not its own echo: for links where the MCU doesn't hear itself (the C165 TV module's split link). | 32 bytes binary |
| `MINIMON.hex` | Secondary monitor, plain UART variant. Same command set as `MINIMONK.hex`. | 392 bytes binary |

## Provenance

- Original distribution: <http://www.perschl.at/minimon/>
- SourceForge mirror: <https://sourceforge.net/projects/minimon/>
- Infineon application note: AP16064 *MiniMon* (V1.2, Sept 2007)
- Distribution archive: `minimon_v230.zip` → extracted via `cabextract`
  from `Minimo[1-3].CAB` (InstallShield)

## Integrity

SHA-256 hashes are recorded in `manifest.json` and verified at runtime by
`@emdzej/probe-nfs-bootmode`'s `verifyBundleIntegrity()`. Any modification to
these files will fail the integrity check before they are sent to an ECU.

## License

Freeware. The MiniMon distribution is permitted for non-commercial
redistribution per Christian Perschl's licensing on perschl.at and
Infineon's freeware terms. The binaries here are unmodified copies and are
not covered by the PROBE licence. The host-side TypeScript that loads, sends,
and orchestrates them is part of PROBE and licensed under the package
[LICENSE](../LICENSE).

## Why HEX not binary?

The Intel HEX format is:

- Human-reviewable in diff (text)
- Self-checksummed per record (the BSL/Minimon protocol relies on every
  byte going through cleanly, and HEX gives an easy way to detect
  corruption at distribution time)
- Trivially convertible to bytes by `parseIntelHex()` in the package

## Custom stubs (not MiniMon)

`PROBE_STUB`, `ERASE_STUB`, `PROGRAMMER_STUB` and `C165_PROGRAMMER_STUB` are
PROBE's own, hand-assembled in `../scripts/build-stubs.ts` (the annotated
source) and checked on a C166 CPU model by `../scripts/verify-stubs.ts`. They
are covered by the PROBE licence.
