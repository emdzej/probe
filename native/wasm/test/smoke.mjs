// Smoke test of the two WASM modules: load, call the probe_* exports, drive a WAIT_FILE round trip.
// Run: node native/wasm/test/smoke.mjs   (after native/wasm/build.sh)
import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";
import assert from "node:assert/strict";

const dist = new URL("../dist/", import.meta.url);
const ST = { DONE: 0, ERROR: 1, EXCHANGE: 2, FILE: 3, TIME: 4, UI: 5, JOB: 6 };

async function load(name, probeImports = {}) {
  const wasi = new WASI({ version: "preview1" });
  const mod = await WebAssembly.compile(readFileSync(new URL(name, dist)));
  const inst = await WebAssembly.instantiate(mod, { ...wasi.getImportObject(), probe: probeImports });
  return inst.exports;
}
const cstr = (x, s) => {
  const b = new TextEncoder().encode(s + "\0");
  const p = x.probe_wasm_alloc(b.length);
  new Uint8Array(x.memory.buffer, p, b.length).set(b);
  return p;
};
const readCstr = (x, p) => {
  const m = new Uint8Array(x.memory.buffer);
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.subarray(p, e));
};

// ---- BEST/2 module ----
const e = await load("probe-ediabas.wasm");
assert.equal(e.probe_abi_version(), 1);
const eb = e.probe_wasm_ediabas_new(0x3ff);
assert.ok(eb);

const name = cstr(e, "ecu/Ms430Ds0.prg");
assert.equal(e.probe_ediabas_load_sgbd(eb, name), ST.FILE);        // no file system in the module: it asks
const lenp = e.probe_wasm_alloc(4);
const reqp = e.probe_ediabas_req_bytes(eb, lenp);
assert.equal(readCstr(e, reqp), "ecu/Ms430Ds0.prg");
assert.equal(e.probe_ediabas_req_file_kind(eb), 0);

// a minimal legacy PRG (no jobs); the host would fetch the real bytes
const prg = new Uint8Array(64);
prg.set([0x50, 0x52, 0x47, 0, 1, 0, 0, 0, 32, 0, 0, 0, 0, 0, 0, 0, 32, 0, 0, 0, 0, 0, 0, 0, 32]);
const pp = e.probe_wasm_alloc(prg.length);
new Uint8Array(e.memory.buffer, pp, prg.length).set(prg);
e.probe_ediabas_reply_file(eb, 0, pp, prg.length);
assert.equal(e.probe_ediabas_resume(eb), ST.DONE);

// the SGBD loaded: an unknown job is an error with EDXN_ERR_JOB_NOT_FOUND (3)
const job = cstr(e, "NOPE"), args = cstr(e, "");
assert.equal(e.probe_ediabas_exec(eb, job, args, 0, 0), ST.ERROR);
assert.equal(e.probe_ediabas_last_error(eb), 3);

// results blob: u16 set count at least
const need = e.probe_ediabas_export_results(eb, 0, 0);
assert.ok(need >= 2);
e.probe_ediabas_free(eb);

// ---- IPO module ----
const log = [];
const i = await load("probe-inpa.wasm", {
  read_file: () => 0, exists: () => 0, now_ms: () => 0, clock: () => {}, log: (p) => log.push(p), changed: () => {},
});
assert.equal(i.probe_wasm_abi_version(), 1);
const ip = i.probe_wasm_inpa_new(cstr(i, "/inpa"), cstr(i, ""), cstr(i, "STD:OBD"), cstr(i, ""));
assert.ok(ip);
assert.equal(i.probe_inpa_running(ip), 0);
i.probe_inpa_free(ip);

console.log("  PASS: wasm smoke (ediabas + inpa)");
