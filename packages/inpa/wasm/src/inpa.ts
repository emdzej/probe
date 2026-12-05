import type { IEdiabas } from "@emdzej/probe-ediabas-core";
import { Runtime, Status, wasiImports } from "@emdzej/probe-ediabas-wasm";
import { encodeResults } from "./blob.js";

/** Mirrors native/inpa/include/inpax/inpa.h IPX_D_*. */
export const DialogType = { MESSAGE: 0, TEXT: 1, NUM: 2, HEX: 3, DIGITAL: 4, TOGGLE: 5, SCRIPT: 6, VIEW: 7 } as const;

export interface UiItem { item: number; enabled: number; text: string }
export interface UiAnalog { row: number; col: number; value: number | null; min: number | null; max: number | null;
  minValid: number | null; maxValid: number | null; format: string; mode: number; multi: number }
export interface UiDigital { row: number; col: number; value: number; on: string; off: string }
export interface UiBox { num: number; row: number; col: number; height: number; width: number; fg: number; bg: number;
  title: string; lines: { row: number; col: number; fg: number; bg: number; text: string }[] }
export interface UiState {
  title: string; menuTitle: string; screen: number; cyclic: number; menu: number; version: number;
  firstVisible: number; visibleCount: number; totalLines: number; lineBase: number; inputState: number;
  items: UiItem[]; analog: UiAnalog[]; digital: UiDigital[]; boxes: UiBox[];
}
/** The character grid, row-major: per cell `ch, fg, bg, style` bytes and a u16 write id. */
export interface UiGrid { rows: number; cols: number; cellSize: number; cells: Uint8Array }

export interface Dialog {
  type: number; two: boolean; whole: boolean; secondNum: boolean; multi: boolean;
  title: string; text: string; label1: string; label2: string;
  min1: number | null; max1: number | null; min2: number | null; max2: number | null;
  hmin1: string; hmax1: string; hmin2: string; hmax2: string; file: string;
  toggles: string[]; view: string;
}
export interface DialogAnswer { ok: boolean; s1?: string; s2?: string; n1?: number; n2?: number; b?: boolean }

export interface InpaWasmOptions {
  /** probe-inpa.wasm: compiled module or its bytes. */
  module: WebAssembly.Module | BufferSource;
  /** The ONE EDIABAS lane: every INPAapiJob of every script runs here (single instance, single connection). */
  lane: IEdiabas;
  /**
   * Synchronous file access in INPA's terms (CFGDAT, INI, data files). The web host prefetches the
   * trees it needs into memory; return undefined for "no such file".
   */
  readFile(path: string): Uint8Array | undefined;
  /** apiGetConfig values and INPA's root for path resolution. */
  config?: { root?: string; ecuPath?: string; interface?: string; iniPath?: string };
  /** Asked for every dialog the script opens; resolves with the user's answer (ok false = cancelled). */
  onDialog?(d: Dialog): Promise<DialogAnswer>;
  onChanged?(): void;
  onLog?(msg: string): void;
  sleep?(ms: number): Promise<void>;
}

type Exports = {
  memory: WebAssembly.Memory;
  probe_wasm_alloc(n: number): number;
  probe_wasm_free(p: number): void;
  probe_wasm_inpa_new(root: number, ecu: number, iface: number, ini: number): number;
  probe_inpa_free(h: number): void;
  probe_inpa_start(h: number, ipo: number, len: number): number;
  probe_inpa_tick(h: number): number;
  probe_inpa_running(h: number): number;
  probe_inpa_job_ecu(h: number): number;
  probe_inpa_job_name(h: number): number;
  probe_inpa_job_params(h: number): number;
  probe_inpa_reply_job(h: number, err: number, text: number, results: number, len: number): void;
  probe_inpa_req_ms(h: number): number;
  probe_inpa_reply_time(h: number): void;
  probe_inpa_core(h: number): number;
  ipx_inpa_key(core: number, item: number): void;
  ipx_inpa_error(core: number): number;
  ipx_inpa_next(core: number): number;
  ipx_inpa_set_visible(core: number, lines: number): void;
  ipx_inpa_scroll(core: number, delta: number): void;
  probe_wasm_ui_rows(): number;
  probe_wasm_ui_cols(): number;
  probe_wasm_ui_cell_size(): number;
  probe_wasm_ui_cells(h: number): number;
  probe_wasm_ui_json(h: number): number;
  probe_wasm_dialog_json(h: number): number;
  probe_wasm_dialog_answer(h: number, ok: number, s1: number, s2: number, n1: number, n2: number, b: number): void;
  probe_wasm_scripts_json(h: number, file: number): number;
  probe_inpa_reply_dialog: unknown;
};

/**
 * The canonical C IPO VM as an INPA runtime. The module never blocks: a job, a dialog or a delay parks
 * the script, `tick()` serves it (a job on `lane`, a dialog through `onDialog`) and the script resumes.
 */
export class InpaWasm {
  private readonly rt: Runtime<Exports>;
  private h = 0;
  private stopped = false;
  private readonly clockFn = (ptr: number) => {
    const d = new Date();
    const v = new DataView(this.rt.x.memory.buffer);
    [d.getDate(), d.getMonth() + 1, d.getFullYear(), d.getHours(), d.getMinutes(), d.getSeconds()].forEach((n, i) =>
      v.setInt32(ptr + i * 4, n, true),
    );
  };

  private constructor(private readonly o: InpaWasmOptions, rt: Runtime<Exports>) {
    this.rt = rt;
  }

  static async create(o: InpaWasmOptions): Promise<InpaWasm> {
    // eslint-disable-next-line prefer-const -- assigned after instantiation
    let self: InpaWasm | undefined;
    // eslint-disable-next-line prefer-const -- assigned after instantiation
    let memory: WebAssembly.Memory | undefined;
    // eslint-disable-next-line prefer-const -- assigned after instantiation
    let rtRef: Runtime<Exports> | undefined;
    const imports: WebAssembly.Imports = {
      ...wasiImports(() => memory!),
      probe: {
        read_file: (pathPtr: number, lenPtr: number) => {
          const data = o.readFile(rtRef!.readCstr(pathPtr));
          if (!data) return 0;
          const p = rtRef!.put(data);
          new DataView(memory!.buffer).setUint32(lenPtr, data.length, true);
          return p;
        },
        exists: (pathPtr: number) => (o.readFile(rtRef!.readCstr(pathPtr)) ? 1 : 0),
        now_ms: () => Math.floor(performance.now()) >>> 0,
        clock: (ptr: number) => self!.clockFn(ptr),
        log: (ptr: number) => o.onLog?.(rtRef!.readCstr(ptr)),
        changed: () => o.onChanged?.(),
      },
    };
    const mod = o.module instanceof WebAssembly.Module ? o.module : await WebAssembly.compile(o.module);
    const inst = await WebAssembly.instantiate(mod, imports);
    memory = inst.exports.memory as WebAssembly.Memory;
    const rt = new Runtime(inst.exports as unknown as Exports);
    rtRef = rt;
    self = new InpaWasm(o, rt);
    const c = o.config ?? {};
    const ptrs = [c.root ?? "", c.ecuPath ?? "", c.interface ?? "", c.iniPath ?? ""].map((s) => rt.cstr(s));
    self.h = rt.x.probe_wasm_inpa_new(ptrs[0], ptrs[1], ptrs[2], ptrs[3]);
    ptrs.forEach((p) => rt.free(p));
    if (!self.h) throw new Error("probe_inpa_new failed");
    return self;
  }

  /** Loads a script and runs its startup (which may already ask for a job or a dialog). */
  async start(ipo: Uint8Array): Promise<void> {
    this.stopped = false;
    const p = this.rt.put(ipo);
    let st: number;
    try {
      st = this.rt.x.probe_inpa_start(this.h, p, ipo.length);
    } finally {
      this.rt.free(p);
    }
    if (st === Status.ERROR) throw new Error(this.error() || "script failed to start");
    await this.serve(st);
  }

  /** One scheduler round (call every ~16 ms); serves everything the script parks on. */
  async tick(): Promise<boolean> {
    await this.serve(this.rt.x.probe_inpa_tick(this.h));
    return this.running;
  }

  /** Ticks until the script stops or `stop()` is called. */
  async run(frameMs = 16): Promise<void> {
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    while (!this.stopped && (await this.tick())) await sleep(frameMs);
  }
  stop(): void {
    this.stopped = true;
  }

  get running(): boolean {
    return this.rt.x.probe_inpa_running(this.h) !== 0;
  }
  key(item: number): void {
    this.rt.x.ipx_inpa_key(this.core, item);
  }
  setVisible(lines: number): void {
    this.rt.x.ipx_inpa_set_visible(this.core, lines);
  }
  scroll(delta: number): void {
    this.rt.x.ipx_inpa_scroll(this.core, delta);
  }
  error(): string {
    return this.rt.readCstr(this.rt.x.ipx_inpa_error(this.core));
  }
  /** After scriptselect: the IPO the script picked (""), to be loaded next. */
  next(): string {
    return this.rt.readCstr(this.rt.x.ipx_inpa_next(this.core));
  }

  ui(): UiState {
    return this.json<UiState>(this.rt.x.probe_wasm_ui_json(this.h));
  }
  /** A copy of the cell grid (the VM's buffer moves on the next tick). */
  grid(): UiGrid {
    const x = this.rt.x;
    const rows = x.probe_wasm_ui_rows(), cols = x.probe_wasm_ui_cols(), cellSize = x.probe_wasm_ui_cell_size();
    return { rows, cols, cellSize, cells: this.rt.copy(x.probe_wasm_ui_cells(this.h), rows * cols * cellSize) };
  }
  /** The text of grid row `r`, trimmed. */
  rowText(r: number, g: UiGrid = this.grid()): string {
    let s = "";
    for (let c = 0; c < g.cols; c++) s += String.fromCharCode(g.cells[(r * g.cols + c) * g.cellSize] || 32);
    return s.trimEnd();
  }
  /** scriptselect's list of a `.ini` the host can read. */
  scripts(file: string): unknown {
    const p = this.rt.cstr(file);
    try {
      return this.json(this.rt.x.probe_wasm_scripts_json(this.h, p));
    } finally {
      this.rt.free(p);
    }
  }

  dispose(): void {
    if (this.h) this.rt.x.probe_inpa_free(this.h);
    this.h = 0;
  }

  // ---- internals ----

  private get core(): number {
    return this.rt.x.probe_inpa_core(this.h);
  }

  private json<T>(ptr: number): T {
    try {
      return JSON.parse(this.rt.readCstr(ptr)) as T;
    } finally {
      this.rt.free(ptr);
    }
  }

  /** Serves the script's parked requests until it is running freely again. */
  private async serve(status: number): Promise<void> {
    const x = this.rt.x;
    while (status !== Status.DONE) {
      if (status === Status.ERROR) throw new Error(this.error() || "INPA VM error");
      if (status === Status.WAIT_JOB) await this.serveJob();
      else if (status === Status.WAIT_UI) await this.serveDialog();
      else if (status === Status.WAIT_TIME) {
        await (this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(x.probe_inpa_req_ms(this.h));
        x.probe_inpa_reply_time(this.h);
      } else throw new Error(`unexpected status ${status}`);
      status = x.probe_inpa_tick(this.h); // the next tick repeats the parked call, now answered
    }
  }

  private async serveJob(): Promise<void> {
    const x = this.rt.x;
    const ecu = this.rt.readCstr(x.probe_inpa_job_ecu(this.h));
    const job = this.rt.readCstr(x.probe_inpa_job_name(this.h));
    const para = this.rt.readCstr(x.probe_inpa_job_params(this.h));
    try {
      const r = await this.o.lane.job(ecu, job, para);
      const blob = encodeResults(r.sets);
      const p = this.rt.put(blob);
      const t = this.rt.cstr("");
      x.probe_inpa_reply_job(this.h, 0, t, p, blob.length);
      this.rt.free(p);
      this.rt.free(t);
    } catch (e) {
      const t = this.rt.cstr(e instanceof Error ? e.message : String(e));
      x.probe_inpa_reply_job(this.h, 1, t, 0, 0);
      this.rt.free(t);
    }
  }

  private async serveDialog(): Promise<void> {
    const x = this.rt.x;
    const d = this.json<Dialog>(x.probe_wasm_dialog_json(this.h));
    let a: DialogAnswer = { ok: false };
    try {
      if (this.o.onDialog) a = await this.o.onDialog(d);
    } catch {
      a = { ok: false };
    }
    const s1 = this.rt.cstr(a.s1 ?? ""), s2 = this.rt.cstr(a.s2 ?? "");
    x.probe_wasm_dialog_answer(this.h, a.ok ? 1 : 0, s1, s2, a.n1 ?? 0, a.n2 ?? 0, a.b ? 1 : 0);
    this.rt.free(s1);
    this.rt.free(s2);
  }
}
