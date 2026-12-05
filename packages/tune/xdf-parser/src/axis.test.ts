import { describe, it, expect } from "vitest";
import { readAxisValues, axisHasEmbeddedValues, formatAxisValue } from "./axis";
import { parseXdf, type XdfAxis, type XdfBaseOffset, type XdfDefaults, type XdfTable } from "./index";

const NO_OFFSET: XdfBaseOffset = { offset: 0, subtract: false };
const DEFAULTS_BE: XdfDefaults = {
  datasizeinbits: 8,
  sigdigits: 2,
  outputtype: 1,
  signed: false,
  lsbfirst: false,
  float: false,
};

function axis(part: Partial<XdfAxis> = {}, embed: Partial<XdfAxis["embed"]> = {}): XdfAxis {
  return {
    id: "x",
    uniqueid: 0,
    indexcount: 4,
    labels: [],
    mathEquation: "X",
    ...part,
    embed: {
      typeflags: 0,
      address: 0,
      hasAddress: true,
      elementsizebits: 8,
      rowcount: 0,
      colcount: 0,
      majorstridebits: 0,
      minorstridebits: 0,
      ...embed,
    },
  };
}

// Mirrors BMS46 "Ignition_Normal": y @0xA5AC (16 × u8, X*40 RPM),
// x @0xA5BC (14 × u8, X*0.715 kg/h). Synthetic buffer with the same
// leading bytes as the stock calibration.
const BMS46_XDF = `<?xml version="1.0"?>
<XDFFORMAT version="1.70">
  <XDFHEADER>
    <BASEOFFSET offset="0" subtract="0" />
    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="0" float="0" />
  </XDFHEADER>
  <XDFTABLE uniqueid="0x1" flags="0x0">
    <title>Ignition_Normal</title>
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0xA5BC" mmedelementsizebits="8" mmedmajorstridebits="0" mmedminorstridebits="0" />
      <units>kg/h</units>
      <indexcount>14</indexcount>
      <decimalpl>2</decimalpl>
      <MATH equation="X*0.715"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0xA5AC" mmedelementsizebits="8" mmedmajorstridebits="0" mmedminorstridebits="0" />
      <units>RPM</units>
      <indexcount>16</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X*40"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0xA5CA" mmedelementsizebits="8" mmedrowcount="16" mmedcolcount="14" mmedmajorstridebits="0" mmedminorstridebits="0" />
      <MATH equation="X*0.75-22.5"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <XDFTABLE uniqueid="0x2" flags="0x0">
    <title>Label only</title>
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedelementsizebits="8" mmedmajorstridebits="-32" mmedminorstridebits="0" />
      <indexcount>2</indexcount>
      <LABEL index="0" value="A" />
      <LABEL index="1" value="B" />
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
</XDFFORMAT>`;

describe("formatAxisValue", () => {
  it("uses decimalpl, default 2", () => {
    expect(formatAxisValue(520, 0)).toBe("520");
    expect(formatAxisValue(17.875, 2)).toBe("17.88");
    expect(formatAxisValue(30.029999999999998, 2)).toBe("30.03");
    expect(formatAxisValue(1.5)).toBe("1.50");
    expect(formatAxisValue(-0.001, 2)).toBe("0.00");
    expect(formatAxisValue(-2.345, 2)).toBe("-2.35");
  });
});

describe("axisHasEmbeddedValues", () => {
  it("is false for label-only axes parsed without mmedaddress", () => {
    const def = parseXdf(BMS46_XDF);
    const labelTable = def.items[1] as XdfTable;
    const x = labelTable.axes[0];
    expect(x.embed.hasAddress).toBe(false);
    expect(axisHasEmbeddedValues(x)).toBe(false);
    expect(readAxisValues(new Uint8Array(16), x, NO_OFFSET, DEFAULTS_BE)).toBeNull();
  });

  it("is true when mmedaddress is present (even 0x0)", () => {
    expect(axisHasEmbeddedValues(axis({}, { address: 0 }))).toBe(true);
    expect(axisHasEmbeddedValues(axis({ indexcount: 0 }))).toBe(false);
  });
});

describe("readAxisValues", () => {
  it("reads BMS46 Ignition_Normal axes (u8, DEFAULTS big-endian)", () => {
    const def = parseXdf(BMS46_XDF);
    const t = def.items[0] as XdfTable;
    const x = t.axes.find((a) => a.id === "x")!;
    const y = t.axes.find((a) => a.id === "y")!;
    expect(x.embed.hasAddress).toBe(true);

    const buf = new Uint8Array(0xa5ca);
    const yRaw = [0x0d, 0x19, 0x20, 0x26, 0x2b, 0x38, 0x4b, 0x5c, 0x5f, 0x65, 0x6a, 0x71, 0x7d, 0x83, 0x8a, 0x96];
    const xRaw = [0x19, 0x2a, 0x32, 0x3a, 0x43, 0x54, 0x64, 0x75, 0x86, 0x8e, 0x96, 0xa7, 0xb8, 0xd0];
    buf.set(yRaw, 0xa5ac);
    buf.set(xRaw, 0xa5bc);

    const yv = readAxisValues(buf, y, def.header.baseOffset, def.header.defaults)!;
    expect(yv).toHaveLength(16);
    expect(yv.slice(0, 4).map((v) => v!.text)).toEqual(["520", "1000", "1280", "1520"]);
    expect(yv[15]!.text).toBe("6000");
    expect(yv[0]!.raw).toBe(0x0d);
    expect(yv[0]!.address).toBe(0xa5ac);

    const xv = readAxisValues(buf, x, def.header.baseOffset, def.header.defaults)!;
    expect(xv).toHaveLength(14);
    expect(xv.slice(0, 3).map((v) => v!.text)).toEqual(["17.88", "30.03", "35.75"]);
    expect(xv[0]!.value).toBeCloseTo(17.875);
  });

  it("honours DEFAULTS endianness for 16-bit elements when typeflags=0", () => {
    const buf = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const a = axis({ indexcount: 2 }, { elementsizebits: 16 });
    const be = readAxisValues(buf, a, NO_OFFSET, DEFAULTS_BE)!;
    expect(be.map((v) => v!.raw)).toEqual([0x0102, 0x0304]);
    const le = readAxisValues(buf, a, NO_OFFSET, { ...DEFAULTS_BE, lsbfirst: true })!;
    expect(le.map((v) => v!.raw)).toEqual([0x0201, 0x0403]);
    expect(be[1]!.address).toBe(2);
  });

  it("typeflags override DEFAULTS (signed LE)", () => {
    const buf = new Uint8Array([0xff, 0xff, 0x10, 0x00]);
    const a = axis({ indexcount: 2, mathEquation: "X/10", decimalpl: 1 }, { typeflags: 0x03, elementsizebits: 16 });
    const v = readAxisValues(buf, a, NO_OFFSET, DEFAULTS_BE)!;
    expect(v.map((e) => e!.raw)).toEqual([-1, 16]);
    expect(v.map((e) => e!.text)).toEqual(["-0.1", "1.6"]);
  });

  it("applies BASEOFFSET", () => {
    const buf = new Uint8Array([0, 0, 7, 9]);
    const a = axis({ indexcount: 2 }, { address: 0 });
    const v = readAxisValues(buf, a, { offset: 2, subtract: false }, DEFAULTS_BE)!;
    expect(v.map((e) => e!.raw)).toEqual([7, 9]);
  });

  it("returns null entries past the end of the buffer", () => {
    const buf = new Uint8Array([5, 6]);
    const v = readAxisValues(buf, axis({ indexcount: 3 }), NO_OFFSET, DEFAULTS_BE)!;
    expect(v.map((e) => e?.raw ?? null)).toEqual([5, 6, null]);
  });

  it("falls back to raw when MATH doesn't compile", () => {
    const v = readAxisValues(new Uint8Array([3]), axis({ indexcount: 1, mathEquation: "X*" }), NO_OFFSET, DEFAULTS_BE)!;
    expect(v[0]!.value).toBe(3);
    expect(v[0]!.text).toBe("3.00");
  });
});
