# @emdzej/probe-ediabas-interface-base

Abstract EDIABAS communication interface for the [EdiabasX](https://github.com/emdzej/ediabasx) BEST2 interpreter, plus an in-memory simulation interface useful for tests and offline development.

## Install

```bash
pnpm add @emdzej/probe-ediabas-interface-base
```

## What it exports

- `EdiabasInterface` — abstract base class. Concrete interfaces (`@emdzej/probe-ediabas-interface-serial`, `@emdzej/probe-ediabas-interface-enet`, the JSON-RPC gateway client) extend this. EDIABAS framing on top of a raw wire transport — `xsend` / `xrecv` / `xsetpar` / etc. talk to one of these.
- `SimulationInterface` — in-memory interface. Register canned responses keyed by the request bytes; `send()` replays them on the matching request. Lets you run BEST2 jobs without hardware.
- `EdiabasTimeoutError` — thrown by `receive(timeoutMs)` when no data arrives in time.

## Usage

```ts
import { SimulationInterface } from "@emdzej/probe-ediabas-interface-base";
import { Ediabas } from "@emdzej/probe-ediabas";

const sim = new SimulationInterface();
// Map request bytes → canned response (BMW DS2 telegram including header
// and checksum, just like the wire format).
sim.setResponse([0x12, 0x04, 0x00], [0x12, 0x2e, 0xa0, /* …fault data… */]);

const ediabas = new Ediabas({ ecuPath: "./ecu", interface: sim });
await ediabas.loadSgbd("MS430DS0.prg");
const sets = await ediabas.executeJob("FS_LESEN");
```

## License

[GNU AGPL-3.0](LICENSE), with the attribution terms in [NOTICE.md](NOTICE.md). A commercial licence is available for use the AGPL does not suit (closed source, hosted without publishing source): see [COMMERCIAL.md](https://github.com/emdzej/probe/blob/main/COMMERCIAL.md).
