/**
 * Differential conformance: the same synthetic SGBD and the same scripted cable go through the TS
 * interpreter (`Ediabas`, the oracle) and through the C VM (`EdiabasWasm`); the data sets and the wire
 * traffic must match. Fixtures are generated here (no BMW data). Grow this with the assembler
 * (docs/native-abi.md section 7) so every opcode family gets a case.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Ediabas } from "@emdzej/probe-ediabas";
import { EdiabasInterface } from "@emdzej/probe-ediabas-interface-base";
import { EdiabasWasm } from "../src/index.js";
import { assemble } from "@emdzej/probe-ediabas-best-parser";
import { buildPrg, eoj, ergb, ergs, xconnect, xsend, type SyntheticJob } from "./prg.js";

const wasmPath = new URL("../../../../native/wasm/dist/probe-ediabas.wasm", import.meta.url);
// Skips when the module is absent (no llvm/wasi); PROBE_REQUIRE_WASM=1 turns that into a failure.
if (!existsSync(wasmPath) && process.env.PROBE_REQUIRE_WASM === "1") throw new Error(`PROBE_REQUIRE_WASM=1 but ${wasmPath.pathname} is missing`);
if (!existsSync(wasmPath)) console.warn(`SKIPPED: ${wasmPath.pathname} not built (run pnpm build with llvm + wasi-libc)`);
const d = existsSync(wasmPath) ? describe : describe.skip;

/** A scripted ECU: answers every request with its reversed bytes plus a marker, and keeps the traffic. */
class ScriptedCable extends EdiabasInterface {
  readonly traffic: string[] = [];
  private last = new Uint8Array();
  async connect() { this.connected = true; }
  async disconnect() { this.connected = false; }
  async send(data: Uint8Array) { this.traffic.push(`tx ${Buffer.from(data).toString("hex")}`); this.last = data; }
  async receive() {
    const out = new Uint8Array([...this.last].reverse().concat([0x7f]));
    this.traffic.push(`rx ${Buffer.from(out).toString("hex")}`);
    return out;
  }
  getPort() { return 0; }
  setPort() {}
  get ignitionVoltage() { return 12000; }
  get batteryVoltage() { return 12500; }
  get loopTest() { return 0; }
  setProgramVoltage() {}
  rawData() { return new Uint8Array(); }
  switchSiRelais() {}
}

type Flat = Record<string, string | number | number[]>;
type Entry = { name: string; value: unknown };
function flatten(sets: (Entry[] | Record<string, Entry>)[]): Flat[] {
  return sets.map((set) => {
    const o: Flat = {};
    for (const e of Array.isArray(set) ? set : Object.values(set)) o[e.name.toUpperCase()] = Array.isArray(e.value) ? [...e.value] : e.value instanceof Uint8Array ? [...e.value] : (e.value as string | number);
    return o;
  });
}
const norm = (s: Flat[]) => s.map((o) => { const r: Flat = {}; for (const k of Object.keys(o).sort()) if (k !== "SAETZE" && k !== "JOBNAME" && k !== "VARIANTE" && k !== "JOB_STATUS") r[k] = o[k]; return r; });

const CASES: { name: string; jobs: SyntheticJob[]; job: string; expect?: Flat }[] = [
  { name: "results only", job: "R", jobs: [{ name: "R", code: [...ergb("A", 1), ...ergb("B", 255), ...ergs("S", "hello"), ...eoj()] }] },
  { name: "wire + results", job: "W", jobs: [{ name: "W", code: [...xconnect(), ...xsend([1, 2, 3]), ...ergb("N", 7), ...eoj()] }] },
  { name: "two sends", job: "W2", jobs: [{ name: "W2", code: [...xconnect(), ...xsend([9]), ...xsend([4, 5]), ...ergs("T", "ok"), ...eoj()] }] },
];

/** Assembled cases (best-parser `assemble`): one per opcode family, so a divergence names the family. */
const ASM: Record<string, string> = {
  arithmetic: `
    move L0,#$10.L
    adds L0,#$5.L
    mult L0,#$3.L
    subb L0,#$7.L
    ergd "SUM",L0
    move L1,#$64.L
    divs L1,#$7.L
    ergd "DIV",L1
    move I0,#$F0F0.I
    and  I0,#$FF00.I
    ergi "AND",I0
    move I1,#$0F.I
    or   I1,#$F0.I
    xor  I1,#$3.I
    ergi "XOR",I1
    move L2,#$1.L
    lsl  L2,#$4.B
    ergd "LSL",L2
    move L3,#-64.L
    asr  L3,#$2.B
    ergd "ASR",L3
    eoj`,
  strings: `
    move S0,"abc"
    strcat S0,"def"
    ergs "CAT",S0
    move S3,"abc"
    scat S3,"def"
    ergs "SCAT",S3
    move S4,"abc"
    strcat S4,"def"
    slen I1,S4
    ergi "SLEN",I1
    slen I0,S0
    ergi "LEN",I0
    move S1,S0[#$2]#$3
    ergs "CUT",S1
    move B0,S0[#$1]
    ergb "CH",B0
    eoj`,
  loop: `
          move B0,#$0.B
          move L1,#$0.L
    again: adds L1,#$2.L
          adds B0,#$1.B
          comp B0,#$5.B
          jnz  again
          ergd "ACC",L1
          ergb "N",B0
          comp B0,#$9.B
          jc   small
          ergs "BRANCH","big"
          eoj
    small: ergs "BRANCH","small"
          eoj`,
  conversions: `
    move L0,#$1234.L
    fix2dez S0,L0
    ergs "DEZ",S0
    fix2hex S1,L0
    ergs "HEX",S1
    move S2,"0042"
    a2fix L1,S2
    ergd "FIX",L1
    eoj`,
  bytes: `
    move S0,{$01.B,$02.B,$03.B}
    ergy "Y",S0
    move B1,S0[#$2]
    ergb "B",B1
    eoj`,
};
/* Expected values from the C# reference (EdOperations.cs): strcat joins the NUL-terminated texts, scat raw arrays. */
const ASM_EXPECT: Record<string, Flat> = { strings: { CAT: "abcdef", SCAT: "abc", SLEN: 7 } };
for (const [name, src] of Object.entries(ASM))
  CASES.push({ name: `asm: ${name}`, job: "J", expect: ASM_EXPECT[name], jobs: [{ name: "J", code: [...assemble(src)] }] });

/* Negative 32-bit values: both VMs used to sign-extend with v - (1 << 32), which is v - 1 (JS shift counts are mod 32;
   in C it is undefined). Expected values are checked, not only agreement. */
CASES.push({
  name: "asm: signed 32-bit",
  job: "J",
  expect: { ASR: 0xfffffff0, MUL: 0xfffffff4, DEZ: "-5", ASR8: 0xf0 },
  jobs: [{ name: "J", code: [...assemble(`
    move L0,#-64.L
    asr  L0,#$2.B
    ergd "ASR",L0
    move L1,#-3.L
    mult L1,#$4.L
    ergd "MUL",L1
    move L2,#-5.L
    fix2dez S0,L2
    ergs "DEZ",S0
    move B0,#$C0.B
    asr  B0,#$2.B
    ergb "ASR8",B0
    eoj`)] }],
});

d("C VM vs TS interpreter", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const prg = buildPrg(c.jobs);

      const tsCable = new ScriptedCable();
      const ts = new Ediabas({ ecuPath: "/nonexistent", interface: tsCable });
      ts.loadSgbdFromBuffer(prg, "ecu.prg");
      const tsSets = flatten(await ts.executeJob(c.job));

      const wCable = new ScriptedCable();
      const eb = await EdiabasWasm.create({ module: readFileSync(wasmPath), iface: wCable, loadFile: async () => prg });
      const wSets = flatten((await eb.job("ecu", c.job)).sets);

      expect(Object.keys(norm(tsSets.slice(1))[0]).length).toBeGreaterThan(0); // not vacuous
      expect(norm(wSets.slice(1))).toEqual(norm(tsSets.slice(1)));
      if (c.expect) expect(norm(tsSets.slice(1))[0]).toMatchObject(c.expect);
      expect(wCable.traffic).toEqual(tsCable.traffic);
      if (!c.name.startsWith("asm:") && c.name !== "results only") expect(tsCable.traffic.length).toBeGreaterThan(0);
    });
  }
});
