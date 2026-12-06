import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EdiabasJobResponse, IEdiabas } from "@emdzej/probe-ediabas-core";
import { InpaWasm, type Dialog } from "../src/index.js";
import { buildIpo, Op, Scope, Sys, Type, type Insn } from "./ipo.js";

const wasmPath = new URL("../../../../native/wasm/dist/probe-inpa.wasm", import.meta.url);
// Skips when the module is absent (no llvm/wasi); PROBE_REQUIRE_WASM=1 turns that into a failure.
if (!existsSync(wasmPath) && process.env.PROBE_REQUIRE_WASM === "1") throw new Error(`PROBE_REQUIRE_WASM=1 but ${wasmPath.pathname} is missing`);
if (!existsSync(wasmPath)) console.warn(`SKIPPED: ${wasmPath.pathname} not built (run pnpm build with llvm + wasi-libc)`);
const d = existsSync(wasmPath) ? describe : describe.skip;

/** A lane that answers every job from a table, and records what it was asked. */
function fakeLane(calls: string[]): IEdiabas {
  return {
    job: async (ecu: string, job: string, params?: unknown): Promise<EdiabasJobResponse> => {
      calls.push(`${ecu}/${job}/${String(params ?? "")}`);
      if (job === "FAIL") throw new Error("no interface");
      return {
        sets: [
          { JOB_STATUS: { name: "JOB_STATUS", type: "text", value: "OKAY" } },
          { TXT: { name: "TXT", type: "text", value: "hello" }, NUM: { name: "NUM", type: "integer", value: 42 } },
        ],
      };
    },
  } as unknown as IEdiabas;
}

const C = (i: number): Insn => [Op.LOAD, Scope.CONST, i];
const CALL = (slot: number): Insn => [Op.CALL, 0, slot];
const FRAME: Insn = [Op.FRAME, 0, 0];

// startup: INPAapiJob("ECU", <job>, "", ""); INPAapiResultText(&g0, "TXT", 1, ""); settitle(g0)
const jobScript = (job: string) =>
  buildIpo({
    globals: [Type.STRING],
    constants: ["ECU", job, "", "TXT"],
    functions: [
      {
        id: 0, name: "__inpa_startup__",
        code: [
          FRAME, C(0), C(1), C(2), C(2), CALL(Sys.INPAapiJob),
          FRAME, [Op.PUSHREF, Scope.GLOBAL, 0], C(3), [Op.PUSHIMM, 0x51, 1], C(2), CALL(Sys.INPAapiResultText),
          FRAME, [Op.LOAD, Scope.GLOBAL, 0], CALL(Sys.settitle),
          [Op.RET, 0, 0],
        ],
      },
    ],
  });

d("InpaWasm (the C IPO VM)", () => {
  const make = (lane: IEdiabas, extra: Partial<Parameters<typeof InpaWasm.create>[0]> = {}) =>
    InpaWasm.create({ module: readFileSync(wasmPath), lane, readFile: () => undefined, ...extra });

  it("runs a script whose INPAapiJob goes to the shared lane and reads the results back", async () => {
    const calls: string[] = [];
    const inpa = await make(fakeLane(calls));
    await inpa.start(jobScript("JOB"));
    expect(calls).toEqual(["ECU/JOB/"]);
    expect(inpa.ui().title).toBe("hello");
    expect(inpa.running).toBe(true);
    inpa.dispose();
  });

  it("a failing job reaches the script as an error, not a hang", async () => {
    const calls: string[] = [];
    const inpa = await make(fakeLane(calls));
    await inpa.start(jobScript("FAIL"));
    expect(calls).toEqual(["ECU/FAIL/"]);
    expect(inpa.ui().title).not.toBe("hello"); // no results: the script's text stays empty
    expect(inpa.running).toBe(true);
    inpa.dispose();
  });

  it("a dialog is asked of the host and its answer reaches the script", async () => {
    const asked: Dialog[] = [];
    const ipo = buildIpo({
      globals: [Type.REAL],
      constants: ["Title", "Question?"],
      functions: [
        {
          id: 0, name: "__inpa_startup__",
          code: [
            FRAME, [Op.PUSHREF, Scope.GLOBAL, 0], C(0), C(1), [Op.PUSHIMM, 0x51, 0], [Op.PUSHIMM, 0x51, 100], CALL(Sys.inputnum),
            FRAME, [Op.LOAD, Scope.GLOBAL, 0], CALL(Sys.settitle),
            [Op.RET, 0, 0],
          ],
        },
      ],
    });
    const inpa = await make(fakeLane([]), {
      onDialog: async (dlg) => {
        asked.push(dlg);
        return { ok: true, n1: 57 };
      },
    });
    await inpa.start(ipo);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ type: 2, title: "Title", text: "Question?", min1: 0, max1: 100 });
    expect(inpa.ui().title).toBe("57");
    inpa.dispose();
  });

  it("delay() sleeps in the host, not in the VM", async () => {
    const slept: number[] = [];
    const ipo = buildIpo({
      functions: [{ id: 0, name: "__inpa_startup__", code: [FRAME, [Op.PUSHIMM, 0x51, 250], CALL(Sys.delay), [Op.RET, 0, 0]] }],
    });
    const inpa = await make(fakeLane([]), { sleep: async (ms) => void slept.push(ms) });
    await inpa.start(ipo);
    expect(slept).toEqual([250]);
    inpa.dispose();
  });

  it("exposes the screen grid and menu state", async () => {
    const inpa = await make(fakeLane([]));
    await inpa.start(buildIpo({ functions: [{ id: 0, name: "__inpa_startup__", code: [[Op.RET, 0, 0]] }] }));
    const g = inpa.grid();
    expect(g.rows).toBe(64);
    expect(g.cols).toBe(80);
    expect(g.cells.length).toBe(64 * 80 * g.cellSize);
    expect(inpa.ui().title).toBe("INPA");
    inpa.dispose();
  });
});
