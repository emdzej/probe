/** WASI preview1 imports for the probe modules: they use libc's malloc/snprintf, never the OS. Anything
 * that would touch a file system, the clock beyond `clock_time_get`, or the process answers ENOSYS. */
const ENOSYS = 52;

export function wasiImports(getMemory: () => WebAssembly.Memory): WebAssembly.Imports {
  const nosys = () => ENOSYS;
  return {
    wasi_snapshot_preview1: {
      environ_sizes_get: (countPtr: number, sizePtr: number) => {
        const v = new DataView(getMemory().buffer);
        v.setUint32(countPtr, 0, true);
        v.setUint32(sizePtr, 0, true);
        return 0;
      },
      environ_get: () => 0,
      clock_time_get: (_id: number, _precision: bigint, outPtr: number) => {
        new DataView(getMemory().buffer).setBigUint64(outPtr, BigInt(Date.now()) * 1_000_000n, true);
        return 0;
      },
      fd_write: (_fd: number, iovs: number, n: number, outPtr: number) => {
        const v = new DataView(getMemory().buffer);
        let total = 0;
        for (let i = 0; i < n; i++) total += v.getUint32(iovs + i * 8 + 4, true);
        v.setUint32(outPtr, total, true); // swallowed: stdout/stderr of the VM go nowhere
        return 0;
      },
      fd_close: () => 0,
      fd_seek: nosys,
      fd_read: nosys,
      fd_fdstat_get: nosys,
      fd_fdstat_set_flags: nosys,
      fd_prestat_get: () => 8, // EBADF: no preopened directories
      fd_prestat_dir_name: nosys,
      path_open: nosys,
      poll_oneoff: nosys,
      proc_exit: (code: number) => {
        throw new Error(`probe module called exit(${code})`);
      },
    },
  };
}

/** Typed access to a probe module's exports and memory (views are re-taken on every call: memory can grow). */
export class Runtime<E extends Record<string, unknown>> {
  constructor(
    readonly x: E & { memory: WebAssembly.Memory; probe_wasm_alloc(n: number): number; probe_wasm_free(p: number): void },
  ) {}

  u8(): Uint8Array {
    return new Uint8Array(this.x.memory.buffer);
  }
  alloc(n: number): number {
    const p = this.x.probe_wasm_alloc(Math.max(1, n));
    if (!p) throw new Error("probe module out of memory");
    return p;
  }
  free(p: number): void {
    if (p) this.x.probe_wasm_free(p);
  }
  /** Copies bytes into module memory; the caller frees. */
  put(bytes: Uint8Array): number {
    const p = this.alloc(bytes.length);
    this.u8().set(bytes, p);
    return p;
  }
  cstr(s: string): number {
    return this.put(new TextEncoder().encode(s + "\0"));
  }
  readCstr(p: number): string {
    const m = this.u8();
    let e = p;
    while (m[e]) e++;
    return new TextDecoder().decode(m.subarray(p, e));
  }
  copy(p: number, n: number): Uint8Array {
    return this.u8().slice(p, p + n);
  }
  /** Runs `f` with a scratch (ptr) holding a uint32; returns [result, value]. */
  withU32<T>(f: (ptr: number) => T): [T, number] {
    const p = this.alloc(4);
    try {
      const r = f(p);
      return [r, new DataView(this.x.memory.buffer).getUint32(p, true)];
    } finally {
      this.free(p);
    }
  }
}
