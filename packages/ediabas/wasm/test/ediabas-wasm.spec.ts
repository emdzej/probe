import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EdiabasWasm } from "../src/index.js";
import type { CommunicationInterface } from "@emdzej/probe-ediabas-interpreter";
import { buildPrg, eoj, ergb, ergs, xsend } from "./prg.js";

const wasmPath = new URL("../../../../native/wasm/dist/probe-ediabas.wasm", import.meta.url);
// The module is built from native/ (native/wasm/build.sh, needs llvm + wasi-libc); skip when absent.
// Skips when the module is absent (no llvm/wasi); PROBE_REQUIRE_WASM=1 turns that into a failure.
if (!existsSync(wasmPath) && process.env.PROBE_REQUIRE_WASM === "1") throw new Error(`PROBE_REQUIRE_WASM=1 but ${wasmPath.pathname} is missing`);
if (!existsSync(wasmPath)) console.warn(`SKIPPED: ${wasmPath.pathname} not built (run pnpm build with llvm + wasi-libc)`);
const d = existsSync(wasmPath) ? describe : describe.skip;

function fakeCable(sent: Uint8Array[] = []) {
  return {
    connect: async () => {},
    disconnect: async () => {},
    send: async () => {},
    receive: async () => new Uint8Array(),
    transmitFrequent: async () => {},
    receiveFrequent: async () => new Uint8Array(),
    stopFrequent: async () => {},
    isConnected: () => true,
    getPort: () => 0,
    setPort: () => {},
    ignitionVoltage: 12000,
    batteryVoltage: 12500,
    loopTest: 0,
    setProgramVoltage: () => {},
    rawData: async () => new Uint8Array(),
    switchSiRelais: () => {},
    transmitData: async (req: Uint8Array) => {
      sent.push(req);
      return new Uint8Array([0xaa, 0xbb]);
    },
  } as unknown as CommunicationInterface;
}

d("EdiabasWasm (the C BEST/2 VM behind IEdiabas)", () => {
  const prg = buildPrg([
    { name: "XS", code: [...xsend([1, 2]), ...ergb("NUM", 42), ...ergs("TXT", "hi"), ...eoj()] },
  ]);

  it("runs a job: the wire goes through the cable, the results come back as sets", async () => {
    const sent: Uint8Array[] = [];
    const files: string[] = [];
    const eb = await EdiabasWasm.create({
      module: readFileSync(wasmPath),
      iface: fakeCable(sent),
      loadFile: async (name) => {
        files.push(name);
        return prg;
      },
    });
    const r = await eb.job("ecu", "XS");
    expect(files).toEqual(["ecu"]);
    expect(sent).toHaveLength(1);
    expect([...sent[0]]).toEqual([1, 2]);
    expect(eb.resultSets()).toBe(1);
    expect(eb.resultInt("NUM", 1)).toBe(42);
    expect(eb.resultText("txt", 1)).toBe("hi");
    expect(r.sets[0].VARIANTE.value).toBe("ECU");

    // a second job on the same SGBD does not reload the file
    await eb.job("ecu", "XS");
    expect(files).toEqual(["ecu"]);
    expect(sent).toHaveLength(2);
  });

  it("reports a missing job as an error", async () => {
    const eb = await EdiabasWasm.create({ module: readFileSync(wasmPath), iface: fakeCable(), loadFile: async () => prg });
    await expect(eb.job("ecu", "NOPE")).rejects.toThrow(/BEST\/2 VM error/);
    expect(eb.errorCode()).not.toBe(0);
  });

  it("an interface failure aborts the job (no trap mask set)", async () => {
    const cable = fakeCable();
    (cable as unknown as { transmitData: () => Promise<never> }).transmitData = async () => {
      throw new Error("cable unplugged");
    };
    const eb = await EdiabasWasm.create({ module: readFileSync(wasmPath), iface: cable, loadFile: async () => prg });
    await expect(eb.job("ecu", "XS")).rejects.toThrow();
  });
});
