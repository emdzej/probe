import { EdiabasError, EdiabasErrorCodes } from "@emdzej/probe-ediabas-core";
import type {
  EdiabasJobResponse,
  EdiabasResultSet,
  EdiabasResultType,
  EdiabasState,
  IEdiabas,
} from "@emdzej/probe-ediabas-core";
import type { CommunicationInterface } from "@emdzej/probe-ediabas-interpreter";
import { parseResults } from "./results.js";
import { Runtime, wasiImports } from "./runtime.js";

/** Mirrors native/ediabas/include/probe/status.h. */
export const Status = { DONE: 0, ERROR: 1, WAIT_EXCHANGE: 2, WAIT_FILE: 3, WAIT_TIME: 4, WAIT_UI: 5, WAIT_JOB: 6 } as const;
export const Op = {
  CONNECT: 1, DISCONNECT: 2, SET_PARAM: 3, SET_ANSWER_LEN: 4, SEND: 5, SEND_FREQ: 6, RECV_FREQ: 7,
  STOP_FREQ: 8, BOOT: 9, RESET: 10, GET_PORT: 11, GET_PARAM: 12, IGNITION_MV: 13, BATTERY_MV: 14,
  LOOP_TEST: 15, SET_PROG_V: 16, RAW: 17, SET_PORT: 18, SI_RELAIS: 19, WAIT_MS: 20, LOAD_FILE: 21,
} as const;
export type FileKind = "sgbd" | "table" | "ini" | "ipo" | "data";
const FILE_KINDS: FileKind[] = ["sgbd", "table", "ini", "ipo", "data"];

/** probe/ediabas.h PROBE_CAP_* */
const Cap = {
  ANSWER_LEN: 1 << 0, STATE: 1 << 1, KEY_BYTES: 1 << 2, GET_PORT: 1 << 3, LOOP_TEST: 1 << 4,
  PROG_V: 1 << 5, RAW: 1 << 6, SET_PORT: 1 << 7, SI_RELAIS: 1 << 8, RESET: 1 << 9,
};

type Exports = {
  memory: WebAssembly.Memory;
  probe_wasm_alloc(n: number): number;
  probe_wasm_free(p: number): void;
  probe_wasm_ediabas_new(caps: number): number;
  probe_ediabas_free(h: number): void;
  probe_ediabas_load_sgbd(h: number, name: number): number;
  probe_ediabas_exec(h: number, job: number, args: number, bin: number, binLen: number): number;
  probe_ediabas_resume(h: number): number;
  probe_ediabas_set_iface(h: number, type: number, version: number): void;
  probe_ediabas_set_key_bytes(h: number, p: number, n: number): void;
  probe_ediabas_set_state(h: number, p: number, n: number): void;
  probe_ediabas_req_op(h: number): number;
  probe_ediabas_req_arg0(h: number): number;
  probe_ediabas_req_arg1(h: number): number;
  probe_ediabas_req_bytes(h: number, lenPtr: number): number;
  probe_ediabas_req_resp_cap(h: number): number;
  probe_ediabas_req_ms(h: number): number;
  probe_ediabas_req_file_kind(h: number): number;
  probe_ediabas_reply(h: number, err: number, value: number, resp: number, len: number): void;
  probe_ediabas_reply_file(h: number, err: number, data: number, len: number): void;
  probe_ediabas_export_results(h: number, buf: number, cap: number): number;
  probe_ediabas_last_error(h: number): number;
};

export interface EdiabasWasmOptions {
  /** probe-ediabas.wasm: compiled module or its bytes. */
  module: WebAssembly.Module | BufferSource;
  /** The one cable. Its capabilities decide which optional wire ops the VM may use. */
  iface: CommunicationInterface;
  /** Fetches SGBD / table files by the name the VM asks for (e.g. `ms430ds0.prg`). */
  loadFile(name: string, kind: FileKind): Promise<Uint8Array>;
  /** Sleep for `wait`/`waitex`; defaults to setTimeout. */
  sleep?(ms: number): Promise<void>;
}

/**
 * The canonical C BEST/2 VM behind `IEdiabas`. The module never blocks: every wire exchange, file
 * fetch or delay is a request it parks on, and this class is the host that serves it (the same cable
 * code `Ediabas` uses), then resumes. One instance = one VM = one lane: callers that share a cable
 * serialise through it (see docs/merge-analysis.md, ConnectionBroker).
 */
export class EdiabasWasm implements IEdiabas {
  private readonly rt: Runtime<Exports>;
  private readonly h: number;
  private loaded: string | undefined;
  private sets: EdiabasResultSet[] = [];
  private lastErr = 0;
  private pars: number[] = [];

  private constructor(private readonly o: EdiabasWasmOptions, rt: Runtime<Exports>) {
    this.rt = rt;
    this.h = rt.x.probe_wasm_ediabas_new(EdiabasWasm.caps(o.iface));
    if (!this.h) throw new Error("probe_ediabas_new failed");
  }

  static async create(o: EdiabasWasmOptions): Promise<EdiabasWasm> {
    // eslint-disable-next-line prefer-const -- assigned after instantiation, read by the import closures
    let memory: WebAssembly.Memory | undefined;
    const imports = wasiImports(() => memory!);
    const mod = o.module instanceof WebAssembly.Module ? o.module : await WebAssembly.compile(o.module);
    const inst = await WebAssembly.instantiate(mod, imports);
    memory = inst.exports.memory as WebAssembly.Memory;
    return new EdiabasWasm(o, new Runtime(inst.exports as unknown as Exports));
  }

  private static caps(i: CommunicationInterface): number {
    let c = Cap.GET_PORT | Cap.LOOP_TEST | Cap.PROG_V | Cap.RAW | Cap.SET_PORT | Cap.SI_RELAIS;
    if (i.setAnswerLengths || i.setAnswerLength || "commAnswerLen" in i) c |= Cap.ANSWER_LEN;
    if (i.state || i.getState) c |= Cap.STATE;
    if (i.keyBytes || i.getKeyBytes) c |= Cap.KEY_BYTES;
    if (i.reset) c |= Cap.RESET;
    return c;
  }

  // ---- IEdiabas ----

  async init(): Promise<void> {}
  async end(): Promise<void> {
    this.rt.x.probe_ediabas_free(this.h);
  }

  async job(
    ecu: string,
    jobName: string,
    params?: string | Uint8Array | (string | Uint8Array)[],
  ): Promise<EdiabasJobResponse> {
    const { str, bin } = splitParams(params);
    if (this.loaded !== ecu) {
      const name = this.rt.cstr(ecu);
      try {
        await this.drive(this.rt.x.probe_ediabas_load_sgbd(this.h, name));
      } finally {
        this.rt.free(name);
      }
      this.loaded = ecu;
    }
    await this.refreshIface();
    const j = this.rt.cstr(jobName), a = this.rt.cstr(str);
    const b = bin.length ? this.rt.put(bin) : 0;
    try {
      await this.drive(this.rt.x.probe_ediabas_exec(this.h, j, a, b, bin.length));
    } finally {
      this.rt.free(j);
      this.rt.free(a);
      this.rt.free(b);
    }
    this.sets = this.exportSets();
    return { sets: this.sets };
  }

  resultSets(): number {
    return Math.max(0, this.sets.length - 1);
  }
  resultText(name: string, set: number): string {
    const e = this.entry(name, set);
    return e === undefined ? "" : String(e.value);
  }
  resultInt(name: string, set: number): number {
    const e = this.entry(name, set);
    return e === undefined ? 0 : Math.trunc(Number(e.value));
  }
  resultReal(name: string, set: number): number {
    const e = this.entry(name, set);
    return e === undefined ? 0 : Number(e.value);
  }
  resultBinary(name: string, set: number): number[] {
    const e = this.entry(name, set);
    return e !== undefined && Array.isArray(e.value) ? e.value : [];
  }
  resultFormat(name: string, set: number): EdiabasResultType | undefined {
    return this.entry(name, set)?.type;
  }
  state(): EdiabasState {
    return this.lastErr ? "error" : "ready";
  }
  async break(): Promise<void> {}
  errorCode(): number {
    return this.lastErr;
  }
  errorText(): string {
    return this.lastErr ? `BEST/2 VM error ${this.lastErr}` : "";
  }

  // ---- internals ----

  private entry(name: string, set: number) {
    return this.sets[set]?.[name.toUpperCase()];
  }

  private exportSets(): EdiabasResultSet[] {
    const need = this.rt.x.probe_ediabas_export_results(this.h, 0, 0);
    const p = this.rt.alloc(need);
    try {
      this.rt.x.probe_ediabas_export_results(this.h, p, need);
      return parseResults(this.rt.copy(p, need));
    } finally {
      this.rt.free(p);
    }
  }

  /** Facts the VM reads without a round trip (xtype, xvers, xkeyb, xstate). */
  private async refreshIface(): Promise<void> {
    const i = this.o.iface;
    const type = i.getInterfaceType?.() ?? i.interfaceType ?? i.type ?? "";
    const ver = i.getInterfaceVersion?.() ?? i.interfaceVersion ?? i.version ?? 0;
    const t = this.rt.cstr(type);
    this.rt.x.probe_ediabas_set_iface(this.h, t, ver);
    this.rt.free(t);
    const key = i.getKeyBytes ? await i.getKeyBytes() : i.keyBytes;
    if (key) this.setBytes(key, this.rt.x.probe_ediabas_set_key_bytes);
    const st = i.getState ? i.getState() : i.state;
    if (st) this.setBytes(st, this.rt.x.probe_ediabas_set_state);
  }
  private setBytes(b: Uint8Array, f: (h: number, p: number, n: number) => void): void {
    const p = this.rt.put(b);
    f(this.h, p, b.length);
    this.rt.free(p);
  }

  /** The host loop: serve each request the VM parks on, then resume, until it is done. */
  private async drive(status: number): Promise<void> {
    const x = this.rt.x;
    while (status !== Status.DONE) {
      if (status === Status.ERROR) {
        this.lastErr = x.probe_ediabas_last_error(this.h);
        throw new EdiabasError(EdiabasErrorCodes.UNKNOWN, `BEST/2 VM error ${this.lastErr}`);
      }
      if (status === Status.WAIT_EXCHANGE) await this.serveWire();
      else if (status === Status.WAIT_FILE) await this.serveFile();
      else if (status === Status.WAIT_TIME) {
        await (this.o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(x.probe_ediabas_req_ms(this.h));
        x.probe_ediabas_reply(this.h, 0, 0, 0, 0);
      } else throw new Error(`unexpected status ${status}`);
      status = x.probe_ediabas_resume(this.h);
    }
    this.lastErr = 0;
  }

  private async serveFile(): Promise<void> {
    const x = this.rt.x;
    const [namePtr] = [x.probe_ediabas_req_bytes(this.h, 0)];
    const name = this.rt.readCstr(namePtr);
    const kind = FILE_KINDS[x.probe_ediabas_req_file_kind(this.h)] ?? "data";
    try {
      const data = await this.o.loadFile(name, kind);
      const p = this.rt.put(data);
      x.probe_ediabas_reply_file(this.h, 0, p, data.length);
      this.rt.free(p);
    } catch {
      x.probe_ediabas_reply_file(this.h, 1, 0, 0);
    }
  }

  private async serveWire(): Promise<void> {
    const x = this.rt.x;
    const op = x.probe_ediabas_req_op(this.h);
    const a0 = x.probe_ediabas_req_arg0(this.h), a1 = x.probe_ediabas_req_arg1(this.h);
    const [bp, len] = this.rt.withU32((lp) => x.probe_ediabas_req_bytes(this.h, lp));
    const req = this.rt.copy(bp, len);
    const cap = x.probe_ediabas_req_resp_cap(this.h);
    let value = 0;
    let resp: Uint8Array | undefined;
    try {
      ({ value, resp } = await this.wire(op, a0, a1, req, cap));
    } catch {
      x.probe_ediabas_reply(this.h, 1, 0, 0, 0);
      return;
    }
    const p = resp && resp.length ? this.rt.put(resp.subarray(0, cap)) : 0;
    x.probe_ediabas_reply(this.h, 0, value >>> 0, p, p ? Math.min(resp!.length, cap) : 0);
    this.rt.free(p);
  }

  /** One wire op on the shared cable; throws when the interface cannot (the VM turns it into a trap/error). */
  private async wire(op: number, a0: number, a1: number, req: Uint8Array, _cap: number) {
    const i = this.o.iface;
    let value = 0;
    let resp: Uint8Array | undefined;
    switch (op) {
      case Op.CONNECT: await i.connect(); break;
      case Op.DISCONNECT: await i.disconnect(); break;
      case Op.SET_PARAM:
        this.pars[a0] = a1 >>> 0;
        if (i.setParameter) await i.setParameter(a0, a1 >>> 0);
        else if (i.setCommParameter) await i.setCommParameter(this.pars.slice());
        else throw new Error("set parameters not supported");
        break;
      case Op.SET_ANSWER_LEN: {
        const l: number[] = [];
        for (let k = 0; k + 1 < req.length; k += 2) l.push(req[k] | (req[k + 1] << 8));
        if (i.setAnswerLengths) await i.setAnswerLengths(l);
        else if (i.setAnswerLength && l.length) await i.setAnswerLength(l[0]);
        break;
      }
      case Op.SEND:
        if (i.transmitData) resp = await i.transmitData(req);
        else { await i.send(req); resp = await i.receive(); }
        break;
      case Op.RAW: resp = await i.rawData(req); break;
      case Op.SEND_FREQ: await i.transmitFrequent(req); break;
      case Op.RECV_FREQ: resp = await i.receiveFrequent(); break;
      case Op.STOP_FREQ: await i.stopFrequent(); break;
      case Op.BOOT: await i.boot?.(); break;
      case Op.RESET: await i.reset?.(); break;
      case Op.GET_PORT: case Op.GET_PARAM: value = await i.getPort(a0); break;
      case Op.IGNITION_MV: value = await i.ignitionVoltage; break;
      case Op.BATTERY_MV: value = await i.batteryVoltage; break;
      case Op.LOOP_TEST: value = await i.loopTest; break;
      case Op.SET_PROG_V: await i.setProgramVoltage(a0); break;
      case Op.SET_PORT: await i.setPort(a0, a1); break;
      case Op.SI_RELAIS: await i.switchSiRelais(a0); break;
      default: throw new Error(`unknown wire op ${op}`);
    }
    return { value, resp };
  }
}

function splitParams(p: string | Uint8Array | (string | Uint8Array)[] | undefined): { str: string; bin: Uint8Array } {
  if (p === undefined) return { str: "", bin: new Uint8Array() };
  if (typeof p === "string") return { str: p, bin: new Uint8Array() };
  if (p instanceof Uint8Array) return { str: "", bin: p };
  const strs = p.filter((e): e is string => typeof e === "string");
  const bins = p.filter((e): e is Uint8Array => e instanceof Uint8Array);
  const total = bins.reduce((n, b) => n + b.length, 0);
  const bin = new Uint8Array(total);
  let at = 0;
  for (const b of bins) { bin.set(b, at); at += b.length; }
  return { str: strs.join(";"), bin };
}
