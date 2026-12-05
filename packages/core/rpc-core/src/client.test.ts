/**
 * Connection lifecycle.
 *
 * The bugs here all lived in the gap between `ws.close()` and its `close`
 * event, which a real socket fills with a network round trip. The fake below
 * makes that gap explicit: `close()` only starts draining, and the event fires
 * when the test says so — which is what lets a test put a second `connect()`
 * inside it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RpcClient } from "./client.js";
import { RpcDisconnectedError } from "./errors.js";

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: string[] = [];
  closeRequested = false;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }
  /** Starts draining; the `close` event waits for `finishClose()`. */
  close(): void {
    this.closeRequested = true;
  }

  // ---- driven by the test ----
  open(): void {
    this.onopen?.();
  }
  failHandshake(): void {
    this.onerror?.();
    this.onclose?.();
  }
  finishClose(): void {
    this.onclose?.();
  }
  receive(data: unknown): void {
    this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) });
  }
  /** The id of the last request this socket sent. */
  lastId(): number {
    return (JSON.parse(this.sent.at(-1)!) as { id: number }).id;
  }
}

const WebSocketImpl = FakeSocket as unknown as typeof WebSocket;
const sockets = (): FakeSocket[] => FakeSocket.instances;

beforeEach(() => {
  FakeSocket.instances = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("connect", () => {
  it("shares one socket between concurrent callers", async () => {
    const rpc = new RpcClient("ws://x", { WebSocketImpl });
    const a = rpc.connect();
    const b = rpc.connect();
    expect(sockets()).toHaveLength(1);
    sockets()[0]!.open();
    await Promise.all([a, b]);
    expect(rpc.status).toBe("open");
  });

  it("ignores a superseded socket's late close", async () => {
    // The regression. `close()` then `connect()` opened a second socket while
    // the first was still draining; the first one's close then nulled the live
    // socket, reported `closed` while it was open, rejected its requests and
    // scheduled a reconnect on top of a working connection.
    vi.useFakeTimers();
    const rpc = new RpcClient("ws://x", { WebSocketImpl, autoReconnect: true });
    const first = rpc.connect();
    sockets()[0]!.open();
    await first;

    rpc.close();
    const second = rpc.connect();
    expect(sockets()).toHaveLength(2);
    sockets()[1]!.open();
    await second;

    const reply = rpc.request("ping");
    sockets()[0]!.finishClose(); // the old socket finally finishes draining

    expect(rpc.status).toBe("open");
    sockets()[1]!.receive({ jsonrpc: "2.0", id: sockets()[1]!.lastId(), result: "pong" });
    await expect(reply).resolves.toBe("pong");

    vi.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(2); // no reconnect was scheduled
  });

  it("fails the old socket's requests when a new connection replaces it", async () => {
    // Once disowned, the old socket's `onclose` no longer rejects anything, so
    // these would otherwise wait out the full request timeout.
    const rpc = new RpcClient("ws://x", { WebSocketImpl });
    const first = rpc.connect();
    sockets()[0]!.open();
    await first;
    const stranded = rpc.request("slow");

    rpc.close();
    void rpc.connect();

    await expect(stranded).rejects.toBeInstanceOf(RpcDisconnectedError);
  });

  it("rejects instead of hanging when closed during the handshake", async () => {
    // `close()` moved the status to `closing`, so the old `onerror` check for
    // `connecting` never matched and nothing else rejected.
    const rpc = new RpcClient("ws://x", { WebSocketImpl });
    const pending = rpc.connect();
    rpc.close();
    sockets()[0]!.finishClose();

    await expect(pending).rejects.toBeInstanceOf(RpcDisconnectedError);
    expect(rpc.status).toBe("closed");
  });

  it("rejects a failed handshake once, and can be retried", async () => {
    const rpc = new RpcClient("ws://x", { WebSocketImpl });
    const failed = rpc.connect();
    sockets()[0]!.failHandshake();
    await expect(failed).rejects.toThrow("WebSocket connect failed");

    const retried = rpc.connect();
    expect(sockets()).toHaveLength(2);
    sockets()[1]!.open();
    await expect(retried).resolves.toBeUndefined();
  });

  it("does not cache a connect that settled synchronously", async () => {
    // A constructor that throws settles the attempt inside the executor,
    // before it is stored as the in-flight connect. The next call on the
    // *same* client must start afresh, not receive that dead promise.
    let throwNext = true;
    class Flaky extends FakeSocket {
      constructor(url: string) {
        if (throwNext) {
          throwNext = false;
          throw new Error("bad url");
        }
        super(url);
      }
    }
    const rpc = new RpcClient("ws://x", { WebSocketImpl: Flaky as unknown as typeof WebSocket });
    await expect(rpc.connect()).rejects.toThrow("bad url");

    const ok = rpc.connect();
    expect(sockets()).toHaveLength(1);
    sockets()[0]!.open();
    await expect(ok).resolves.toBeUndefined();
  });

  it("still reconnects after a real drop", async () => {
    vi.useFakeTimers();
    const rpc = new RpcClient("ws://x", {
      WebSocketImpl,
      autoReconnect: true,
      reconnectDelayMs: 500,
    });
    const first = rpc.connect();
    sockets()[0]!.open();
    await first;

    sockets()[0]!.finishClose(); // the server went away
    expect(rpc.status).toBe("closed");
    vi.advanceTimersByTime(500);
    expect(sockets()).toHaveLength(2);
    sockets()[1]!.open();
    expect(rpc.status).toBe("open");
  });

  it("does not reconnect after an explicit close", async () => {
    vi.useFakeTimers();
    const rpc = new RpcClient("ws://x", { WebSocketImpl, autoReconnect: true });
    const first = rpc.connect();
    sockets()[0]!.open();
    await first;
    rpc.close();
    sockets()[0]!.finishClose();
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(1);
  });
});

describe("notifications", () => {
  it("calling a stale unsubscribe again does not remove later subscribers", async () => {
    const rpc = new RpcClient("ws://x", { WebSocketImpl });
    const done = rpc.connect();
    sockets()[0]!.open();
    await done;

    const offA = rpc.on("can.rx", () => {});
    offA();
    const b = vi.fn();
    rpc.on("can.rx", b);
    offA(); // the double call that used to delete B's set

    sockets()[0]!.receive({ jsonrpc: "2.0", method: "can.rx", params: 1 });
    expect(b).toHaveBeenCalledWith(1);
  });
});

describe("inbound messages", () => {
  it("ignores JSON that is not an envelope, and keeps working", async () => {
    const rpc = new RpcClient("ws://x", { WebSocketImpl });
    const done = rpc.connect();
    sockets()[0]!.open();
    await done;
    const reply = rpc.request("ping");

    for (const junk of ["null", "5", '"x"', "[]", "not json"]) {
      expect(() => sockets()[0]!.receive(junk)).not.toThrow();
    }
    sockets()[0]!.receive({ jsonrpc: "2.0", id: sockets()[0]!.lastId(), result: "pong" });
    await expect(reply).resolves.toBe("pong");
  });
});
