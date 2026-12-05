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
import { buildPrg, eoj, ergb, ergs, xconnect, xsend, type SyntheticJob } from "./prg.js";

const wasmPath = new URL("../../../../native/wasm/dist/probe-ediabas.wasm", import.meta.url);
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

const CASES: { name: string; jobs: SyntheticJob[]; job: string }[] = [
  { name: "results only", job: "R", jobs: [{ name: "R", code: [...ergb("A", 1), ...ergb("B", 255), ...ergs("S", "hello"), ...eoj()] }] },
  { name: "wire + results", job: "W", jobs: [{ name: "W", code: [...xconnect(), ...xsend([1, 2, 3]), ...ergb("N", 7), ...eoj()] }] },
  { name: "two sends", job: "W2", jobs: [{ name: "W2", code: [...xconnect(), ...xsend([9]), ...xsend([4, 5]), ...ergs("T", "ok"), ...eoj()] }] },
];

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
      expect(wCable.traffic).toEqual(tsCable.traffic);
      if (c.name !== "results only") expect(tsCable.traffic.length).toBeGreaterThan(0);
    });
  }
});
