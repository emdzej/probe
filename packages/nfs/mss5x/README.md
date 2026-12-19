# @emdzej/probe-nfs-mss5x

Direct DS2 reading, programming and checksums for the BMW M engines' DMEs: **MSS52** (S62: E39 M5, E52 Z8),
**MSS54** and **MSS54HP** (S54: E46 M3 including the CSL, E36/7 M Roadster/Coupé).

- **Layout**: the two processors (master and slave), DS2 block addresses, writable windows and BMW's write order.
- **Protocol** (`Mss5xLink`): ident, the `0D` system table, ZIF / data / hardware references, seed/key, erase,
  write, end, baud switch, checksum status. The telegrams match BMW's flash SGBDs (`12MSS54.PRG`, and
  `10MSS54.prg` for the MSS52) byte for byte.
- **Flash flow** (`writeMss5x`): BMW's WinKFP order (end check and one erase at the slave's first block, writes,
  end), for BMW `.0PA` / `.0DA` files, block backups and whole-flash images.
- **Reading**: program or data blocks of both processors, and an experimental whole-flash read.
- **Checksums**: the data CRC (CRC-16/ARC at data 0x3FFC, the source of BMW's OBD CVN) and the program checksum
  from each processor's boot flash table.
- **`MockMss5x`**: a simulated DME for tests and demos. All its data is made up.

The web app shows it on the Direct DS2 page, which detects these DMEs on its own.

## Status

Checked against BMW's own SGBDs (run in PROBE's EDIABAS against the mock) and BMW's program and data files, but
**not yet on a real DME**. Programming can make the engine fail to start until it is reprogrammed: back up first
and keep the battery on a charger.

Tests that use BMW files run only against a local copy, never from the repository:

```sh
MSS5X_DATA_DIR=<WinKFP data folder with MSS54/ and MDS52/> \
MSS5X_SGBD_DIR=<EDIABAS Ecu folder> pnpm test
```

## Credits

Protocol and checksum details were cross-checked against
[karter16's MSS54 DS2 Tool](https://github.com/karter16/MSS54-DS2-Tool-Public) (nam3forum).

## Licence

[GNU AGPL-3.0](LICENSE), with the attribution terms in [NOTICE.md](NOTICE.md). A commercial licence is available for
use the AGPL does not suit (closed source, hosted without publishing source): see
[COMMERCIAL.md](https://github.com/emdzej/probe/blob/main/COMMERCIAL.md).

**Designed and built in Poland by [Michał Jaskólski](https://emdzej.pl)**
