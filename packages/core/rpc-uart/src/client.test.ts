/**
 * `connectUart` hands the caller an `RpcClient` only on success, so on failure
 * it is the only thing that can stop that client's reconnect loop.
 */
import { afterEach, expect, it, vi } from "vitest";
import { connectUart } from "./client.js";

class DeadSocket {
  static count = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  constructor() {
    DeadSocket.count++;
    // An unplugged dongle: the handshake fails on the next tick.
    queueMicrotask(() => {
      this.onerror?.();
      this.onclose?.();
    });
  }
  send(): void {}
  close(): void {}
}

afterEach(() => {
  vi.useRealTimers();
});

it("stops reconnecting when the first connect fails", async () => {
  vi.useFakeTimers();
  DeadSocket.count = 0;
  await expect(
    connectUart("ws://dongle/rpc/uart/0", {
      WebSocketImpl: DeadSocket as unknown as typeof WebSocket,
      autoReconnect: true,
      reconnectDelayMs: 100,
    }),
  ).rejects.toThrow();

  await vi.advanceTimersByTimeAsync(5_000);
  expect(DeadSocket.count).toBe(1);
});
