# @emdzej/probe-ediabas-protocol-kwp

KWP2000 / KWP1281 service identifiers and negative-response codes, for [EdiabasX](https://github.com/emdzej/ediabasx).

The actual KWP framing / session handling lives in [`@emdzej/probe-ediabas-interface-serial`](../interface-serial) — this package is mostly constants you can use when crafting or decoding raw KWP telegrams.

## Install

```bash
pnpm add @emdzej/probe-ediabas-protocol-kwp
```

## Usage

```ts
import { KwpServiceIds, KwpNegativeResponses } from "@emdzej/probe-ediabas-protocol-kwp";

const request = new Uint8Array([
  KwpServiceIds.ReadDataById,  // 0x22
  0xf1, 0x90,                  // DID: VIN
]);

// Response negative? Look up the NRC name.
if (response[0] === KwpServiceIds.NegativeResponse) {
  const name = Object.entries(KwpNegativeResponses)
    .find(([, code]) => code === response[2])?.[0];
  console.error(`KWP NRC: ${name}`);
}
```

## License

[GNU AGPL-3.0](LICENSE), with the attribution terms in [NOTICE.md](NOTICE.md). A commercial licence is available for use the AGPL does not suit (closed source, hosted without publishing source): see [COMMERCIAL.md](https://github.com/emdzej/probe/blob/main/COMMERCIAL.md).
