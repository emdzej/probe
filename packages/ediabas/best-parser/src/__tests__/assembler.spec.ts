import { describe, expect, it } from "vitest";
import { assemble, AssemblerError } from "../assembler.js";
import { disassemble, formatInstructionSimple } from "../disassembler.js";

const listing = (code: Uint8Array) => disassemble(code).map(formatInstructionSimple);

describe("assemble", () => {
  it("round-trips through the disassembler for every operand form", () => {
    const src = [
      "move S0,\"hello\"",
      "move S1,{$01.B,$02.B,$FF.B}",
      "move B0,#$7F.B",
      "move B1,#'A'",
      "move I0,#$1234.I",
      "move L0,#$12345678.L",
      "move B2,S0[#$1]",
      "move B3,S0[I1]",
      "move B4,S0[I1,#$2]",
      "move S2,S0[#$1]#$3",
      "move S3,S0[#$1]I2",
      "move S4,S0[I1]#$3",
      "move S5,S0[I1]I2",
      "ergb \"N\",B0",
      "clear S0",
      "eoj",
    ];
    expect(listing(assemble(src.join("\n")))).toEqual(src);
  });

  it("matches hand-assembled bytes (native/ediabas/test/test_probe.c)", () => {
    expect([...assemble('xsend S0,{$01.B,$02.B}\neoj')]).toEqual([0x2a, 0x18, 0x1c, 0x02, 0x00, 0x01, 0x02, 0x1d, 0x00]);
    expect([...assemble('fopen L0,{$66.B}\nfseekln L0,#$1.B')]).toEqual([0x60, 0x48, 0x18, 1, 0, 0x66, 0x64, 0x45, 0x18, 1]);
  });

  it("resolves labels relative to the next instruction, forwards and backwards", () => {
    const code = assemble(`
      top:  move B0,#$1.B   ; 4 bytes
            jz   done        ; 6 bytes, target = 16
            jump top         ; 6 bytes, target = 0
      done: eoj
    `);
    const ins = disassemble(code);
    expect(ins.map((i) => i.offset)).toEqual([0, 4, 10, 16]);
    expect(ins[1].operands).toEqual(["__00000010"]);
    expect(ins[2].operands).toEqual(["__00000000"]);
    // a listing re-assembles to the same bytes
    expect([...assemble(listing(code).join("\n"))]).toEqual([...code]);
  });

  it("keeps ; inside strings and supports the xor form", () => {
    expect(listing(assemble('move S0,"a;b" ; note'))).toEqual(['move S0,"a;b"']);
    const plain = assemble("eoj");
    expect([...assemble("eoj", { xor: true })]).toEqual([...plain].map((b) => b ^ 0xf7));
  });

  it("reports the line of an error", () => {
    expect(() => assemble("eoj\nfrobnicate S0")).toThrow(/line 2: unknown mnemonic/);
    expect(() => assemble("move B0,#1")).toThrow(AssemblerError);
    expect(() => assemble("jump nowhere")).toThrow(/unknown label "nowhere"/);
    expect(() => assemble("move Q9,B0")).toThrow(/cannot parse operand/);
    expect(() => assemble("move B0,#$100.B")).toThrow(/does not fit in 8 bits/);
    expect(() => assemble("move I0,#$10000.I")).toThrow(/does not fit in 16 bits/);
    expect(() => assemble("move S0,{$100.B}")).toThrow(/out of range/);
  });
});
