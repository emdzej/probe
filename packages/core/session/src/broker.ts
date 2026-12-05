import type { EdiabasJobResponse, EdiabasState, IEdiabas } from "@emdzej/probe-ediabas-core";

/** Job classes. Higher runs first; WRITE also takes the write lock (see `beginWrite`). */
export const Priority = { POLL: 0, NORMAL: 1, WRITE: 2 } as const;
export type PriorityLevel = (typeof Priority)[keyof typeof Priority];

export type BrokerState = "idle" | "ready" | "paused" | "leased" | "closed";

/** What the broker needs from a backend (WebSerial, J2534, gateway, emulator ...). */
export interface BrokerBackend {
  /** The one EDIABAS instance (any IEdiabas: JS interpreter, WASM, remote client). May be absent until a cable is connected. */
  ediabas?: IEdiabas | undefined;
  /**
   * Hand the byte pipe to an exclusive client. Called with the lane already drained and paused.
   * `release` must restore whatever the EDIABAS interface needs (baud, framing, ...).
   */
  openRaw?(kind: string, opts?: unknown): Promise<{ transport: unknown; release(): Promise<void> | void }>;
}

export class BrokerError extends Error {
  constructor(
    public readonly code: "write-locked" | "leased" | "closed" | "aborted" | "unsupported",
    message: string,
  ) {
    super(message);
    this.name = "BrokerError";
  }
}

export interface LaneClientOptions {
  /** Who is asking; used for the write lock and diagnostics. */
  owner: string;
  priority?: PriorityLevel;
}

interface Pending {
  owner: string;
  priority: PriorityLevel;
  seq: number;
  run: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

export interface WriteLock {
  readonly owner: string;
  release(): void;
}

export interface RawLease<T = unknown> {
  readonly kind: string;
  readonly transport: T;
  release(): Promise<void>;
}

export type BrokerListener = (state: BrokerState, reason?: string) => void;

/**
 * Serialises every EDIABAS call of every module through one queue.
 *
 * - Priority: WRITE > NORMAL > POLL, FIFO within a class. A running job is never interrupted
 *   (EDIABAS has no preemption), so a write waits for at most one job.
 * - Pause: `pause(reason)` stops dispatch after the current job; `resume()` restarts.
 * - Write lock: while held, only the owner's jobs run and everybody else's POLL/NORMAL jobs queue.
 *   `refuse` mode (the default for POLL) rejects instead of queueing so a live INPA screen does not pile up.
 * - Raw lease: drains the lane, pauses it, gives the transport to one client, resumes on release.
 */
export class ConnectionBroker {
  private queue: Pending[] = [];
  private seq = 0;
  private running = false;
  private paused = new Set<string>();
  private writer: string | undefined;
  private lease_: RawLease | undefined;
  private leasing = false;
  private closed = false;
  private listeners = new Set<BrokerListener>();
  private idleWaiters: Array<() => void> = [];

  constructor(private readonly backend: BrokerBackend) {}

  /** Attach or detach the shared EDIABAS (on connect / disconnect of the cable). */
  setEdiabas(e: IEdiabas | undefined): void {
    this.backend.ediabas = e;
  }

  get state(): BrokerState {
    if (this.closed) return "closed";
    if (this.lease_ || this.leasing) return "leased";
    if (this.paused.size) return "paused";
    return this.running || this.queue.length ? "ready" : "idle";
  }

  on(l: BrokerListener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(reason?: string): void {
    for (const l of this.listeners) l(this.state, reason);
  }

  /** The shared EDIABAS as seen by one module. Cheap; make one per module/owner. */
  ediabas(opts: LaneClientOptions): IEdiabas {
    const prio = opts.priority ?? Priority.NORMAL;
    const get = (): IEdiabas => {
      const e = this.backend.ediabas;
      if (!e) throw new BrokerError("unsupported", "no EDIABAS attached (connect first)");
      return e;
    };
    const lane = <T>(fn: () => Promise<T>, p: PriorityLevel = prio) => this.submit(opts.owner, p, fn);
    return {
      init: () => lane(() => get().init()),
      end: () => lane(() => get().end()),
      job: (ecu, job, params) => lane<EdiabasJobResponse>(() => get().job(ecu, job, params)),
      // Result accessors read the last job's results; they stay synchronous and unqueued.
      resultSets: () => get().resultSets(),
      resultText: (n, s, f) => get().resultText(n, s, f),
      resultInt: (n, s) => get().resultInt(n, s),
      resultReal: (n, s) => get().resultReal(n, s),
      resultBinary: (n, s) => get().resultBinary(n, s),
      resultFormat: (n, s) => get().resultFormat(n, s),
      state: (): EdiabasState => get().state(),
      break: () => get().break(), // bypasses the queue on purpose
      errorCode: () => get().errorCode(),
      errorText: () => get().errorText(),
    };
  }

  private submit<T>(owner: string, priority: PriorityLevel, run: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new BrokerError("closed", "broker closed"));
    if (this.lease_ || this.leasing) return Promise.reject(new BrokerError("leased", "port is leased exclusively"));
    if (this.writer && this.writer !== owner && priority === Priority.POLL) {
      return Promise.reject(new BrokerError("write-locked", `write in progress by ${this.writer}`));
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ owner, priority, seq: this.seq++, run, resolve: resolve as (v: unknown) => void, reject });
      this.pump();
    });
  }

  private pick(): number {
    let best = -1;
    for (let i = 0; i < this.queue.length; i++) {
      const p = this.queue[i]!;
      if (this.writer && p.owner !== this.writer) continue;
      if (best < 0) best = i;
      else {
        const b = this.queue[best]!;
        if (p.priority > b.priority || (p.priority === b.priority && p.seq < b.seq)) best = i;
      }
    }
    return best;
  }

  private pump(): void {
    if (this.running || this.paused.size || this.closed) return;
    const i = this.pick();
    if (i < 0) {
      this.settleIdle();
      return;
    }
    const [job] = this.queue.splice(i, 1);
    this.running = true;
    this.emit();
    job!.run().then(
      (v) => job!.resolve(v),
      (e) => job!.reject(e),
    ).finally(() => {
      this.running = false;
      this.settleIdle();
      this.pump();
      if (!this.running) this.emit();
    });
  }

  private settleIdle(): void {
    if (this.running) return;
    const w = this.idleWaiters;
    this.idleWaiters = [];
    for (const f of w) f();
  }

  /** Resolves once no job is running (queued jobs may remain if paused/locked). */
  private whenQuiet(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  /** Stop dispatching after the current job. Reasons stack; `resume(reason)` removes one. */
  pause(reason: string): void {
    this.paused.add(reason);
    this.emit(reason);
  }

  resume(reason: string): void {
    this.paused.delete(reason);
    this.emit(reason);
    this.pump();
  }

  /**
   * Take the write lock (coding write, flash). Waits for the running job; afterwards only `owner`'s jobs
   * run, POLL jobs of others are refused, queued jobs of others wait for `release()`.
   */
  async beginWrite(owner: string): Promise<WriteLock> {
    if (this.writer && this.writer !== owner) throw new BrokerError("write-locked", `held by ${this.writer}`);
    if (this.lease_ || this.leasing) throw new BrokerError("leased", "port is leased exclusively");
    this.writer = owner;
    // Drop POLL jobs of others that are already queued: a stale poll after a write is worthless.
    this.queue = this.queue.filter((p) => {
      if (p.owner !== owner && p.priority === Priority.POLL) {
        p.reject(new BrokerError("aborted", "dropped by write lock"));
        return false;
      }
      return true;
    });
    await this.whenQuiet();
    this.emit(`write:${owner}`);
    let done = false;
    return {
      owner,
      release: () => {
        if (done) return;
        done = true;
        this.writer = undefined;
        this.emit(`write-end:${owner}`);
        this.pump();
      },
    };
  }

  /** Exclusive raw access (bootmode). Drains the lane, pauses it, resumes when released. */
  async lease<T = unknown>(kind: string, opts?: unknown): Promise<RawLease<T>> {
    if (!this.backend.openRaw) throw new BrokerError("unsupported", "backend has no raw access");
    if (this.closed) throw new BrokerError("closed", "broker closed");
    if (this.lease_ || this.leasing) throw new BrokerError("leased", "already leased");
    if (this.writer) throw new BrokerError("write-locked", `write in progress by ${this.writer}`);
    this.leasing = true;
    // Reject everything queued: clients must not assume their request survives a port reconfiguration.
    for (const p of this.queue.splice(0)) p.reject(new BrokerError("aborted", "raw lease started"));
    this.pause("lease");
    try {
      await this.whenQuiet();
      const raw = await this.backend.openRaw(kind, opts);
      let released = false;
      const lease: RawLease<T> = {
        kind,
        transport: raw.transport as T,
        release: async () => {
          if (released) return;
          released = true;
          try {
            await raw.release();
          } finally {
            this.lease_ = undefined;
            this.resume("lease");
          }
        },
      };
      this.lease_ = lease;
      return lease;
    } catch (e) {
      this.resume("lease");
      throw e;
    } finally {
      this.leasing = false;
      this.emit(`lease:${kind}`);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.queue.splice(0)) p.reject(new BrokerError("closed", "broker closed"));
    await this.whenQuiet();
    if (this.lease_) await this.lease_.release();
    this.emit("close");
  }
}
