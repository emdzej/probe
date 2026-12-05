/**
 * JSON-RPC 2.0 client over a single WebSocket.
 *
 * Lifecycle:
 *   const rpc = new RpcClient("ws://172.16.7.1/rpc/uart/0");
 *   await rpc.connect();
 *   const r = await rpc.request<{ ok: boolean }>("uart.open", { baud: 9600 });
 *   const off = rpc.on("uart.rx", (params) => ... );
 *   off();
 *   rpc.close();
 *
 * Concurrency: requests are correlated by `id` and may interleave freely;
 * the server is single-threaded per connection so order is preserved.
 * Pending requests reject with `RpcDisconnectedError` if the socket
 * closes before a reply arrives.
 */

import {
  RpcDisconnectedError,
  RpcError,
  RpcTimeoutError,
} from "./errors.js";
import type {
  JsonRpcId,
  JsonRpcInboundMessage,
  RpcClientOptions,
  RpcStatus,
} from "./types.js";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  method: string;
};

export type NotificationHandler<TParams = unknown> = (params: TParams) => void;
export type StatusListener = (status: RpcStatus) => void;
export type Unsubscribe = () => void;

export class RpcClient {
  readonly url: string;
  readonly options: RpcClientOptions;

  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<JsonRpcId, Pending>();
  private notifyHandlers = new Map<string, Set<NotificationHandler>>();
  private statusListeners = new Set<StatusListener>();
  private _status: RpcStatus = "idle";
  private explicitClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** The in-flight connect, shared by concurrent callers. */
  private connecting: Promise<void> | null = null;

  constructor(url: string, options: RpcClientOptions = {}) {
    this.url = url;
    this.options = options;
  }

  get status(): RpcStatus {
    return this._status;
  }

  /**
   * Open the WebSocket and resolve when the server accepts the upgrade.
   *
   * Calls made while a connect is in flight share it rather than opening a
   * second socket. Calls made while a previous socket is still `closing`
   * replace it: the old socket is disowned, and its late `close` event no
   * longer touches this client.
   */
  connect(): Promise<void> {
    if (this._status === "open") return Promise.resolve();
    if (this.connecting) return this.connecting;

    this.explicitClose = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      // A socket still draining after `close()`. Its requests can never be
      // answered, and once it is disowned its own `onclose` will not reject
      // them — so they are failed here, where the ownership changes.
      this.failAllPending(new RpcDisconnectedError("socket replaced by a new connection"));
      this.ws = null;
    }

    const attempt = new Promise<void>((resolve, reject) => {
      // One settlement per attempt. `onerror` and `onclose` both fire for a
      // failed handshake, and `onclose` fires again much later for a socket
      // that did open; only the first outcome counts.
      let settled = false;
      const settle = (err?: Error): void => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      const WS =
        this.options.WebSocketImpl ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
      if (!WS) {
        settle(new Error("WebSocket implementation not available"));
        return;
      }
      this.setStatus("connecting");
      let ws: WebSocket;
      try {
        ws = new WS(this.url);
      } catch (e) {
        this.setStatus("closed");
        settle(e as Error);
        return;
      }
      this.ws = ws;

      // Every handler checks it still owns the client. Without that, a
      // superseded socket's late `close` nulled the live socket, marked the
      // client `closed` while it was open, rejected the new socket's requests
      // and scheduled a reconnect on top of a working connection.
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.setStatus("open");
        settle();
      };
      ws.onerror = () => {
        if (this.ws !== ws) return;
        settle(new Error("WebSocket connect failed"));
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.setStatus("closed");
        this.failAllPending(new RpcDisconnectedError("socket closed before response"));
        // No-op if the socket had opened. If it had not — including `close()`
        // called mid-handshake, which moves the status to `closing` so the
        // old `onerror` check never matched — this is what stops `connect()`
        // from hanging for ever.
        settle(new RpcDisconnectedError("socket closed before it opened"));
        if (this.options.autoReconnect && !this.explicitClose) {
          const delay = this.options.reconnectDelayMs ?? 1000;
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect().catch(() => { /* will retry again on next close */ });
          }, delay);
        }
      };
      ws.onmessage = (ev: MessageEvent) => {
        if (this.ws !== ws) return;
        this.handleMessage(typeof ev.data === "string" ? ev.data : "");
      };
    });

    // Cleared once settled rather than inside `settle`: the executor can
    // settle synchronously (no WebSocket, constructor throws), before this
    // assignment runs, which would otherwise leave a dead promise cached.
    this.connecting = attempt;
    const clear = (): void => {
      if (this.connecting === attempt) this.connecting = null;
    };
    attempt.then(clear, clear);
    return attempt;
  }

  /** Close the WebSocket. Disables auto-reconnect for the rest of the lifetime. */
  close(): void {
    this.explicitClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this._status === "open" || this._status === "connecting")) {
      this.setStatus("closing");
      this.ws.close();
    }
  }

  /** Issue a JSON-RPC request and resolve with its `result` (or reject with `error`). */
  request<TResult = unknown, TParams = unknown>(
    method: string,
    params?: TParams,
  ): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      if (this._status !== "open" || !this.ws) {
        return reject(new RpcDisconnectedError());
      }
      const id = this.nextId++;
      const timeoutMs = this.options.requestTimeoutMs ?? 30_000;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeoutError(method, timeoutMs));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        method,
      });
      try {
        this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  /** Fire-and-forget notification (no `id`, no response expected). */
  notify<TParams = unknown>(method: string, params?: TParams): void {
    if (this._status !== "open" || !this.ws) {
      throw new RpcDisconnectedError();
    }
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  /** Subscribe to server-sent notifications of a given method name. */
  on<TParams = unknown>(
    method: string,
    handler: NotificationHandler<TParams>,
  ): Unsubscribe {
    let set = this.notifyHandlers.get(method);
    if (!set) {
      set = new Set();
      this.notifyHandlers.set(method, set);
    }
    const h = handler as NotificationHandler;
    const owned = set;
    owned.add(h);
    return () => {
      owned.delete(h);
      // Only drop the map entry if it is still *this* set. Once the last
      // handler leaves, a later `on()` creates a fresh set; calling a stale
      // unsubscribe again used to delete that one, silently cutting off
      // every subscriber registered since.
      if (owned.size === 0 && this.notifyHandlers.get(method) === owned) {
        this.notifyHandlers.delete(method);
      }
    };
  }

  /** Observe connection-state transitions. */
  onStatusChange(handler: StatusListener): Unsubscribe {
    this.statusListeners.add(handler);
    return () => this.statusListeners.delete(handler);
  }

  // ----- internals --------------------------------------------------------

  private setStatus(s: RpcStatus): void {
    if (this._status === s) return;
    this._status = s;
    for (const l of this.statusListeners) {
      try { l(s); } catch { /* ignore listener errors */ }
    }
  }

  private handleMessage(text: string): void {
    if (!text) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    // `null`, `5` or `"x"` are valid JSON but not envelopes, and `"error" in`
    // throws on a primitive — inside a WebSocket event handler, where nothing
    // catches it. Batch arrays are not something this server sends.
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    const msg = parsed as JsonRpcInboundMessage;
    if ("error" in msg && msg.error) {
      const p = this.pending.get(msg.id);
      if (p) {
        if (p.timer) clearTimeout(p.timer);
        this.pending.delete(msg.id);
        p.reject(new RpcError(msg.error.code, msg.error.message, msg.error.data));
      }
      return;
    }
    if ("result" in msg) {
      const p = this.pending.get(msg.id);
      if (p) {
        if (p.timer) clearTimeout(p.timer);
        this.pending.delete(msg.id);
        p.resolve(msg.result);
      }
      return;
    }
    if ("method" in msg) {
      const handlers = this.notifyHandlers.get(msg.method);
      if (handlers) {
        for (const h of handlers) {
          try { h(msg.params); } catch { /* swallow listener errors */ }
        }
      }
    }
  }

  private failAllPending(err: Error): void {
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}
