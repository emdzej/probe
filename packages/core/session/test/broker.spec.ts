import { describe, expect, it } from "vitest";
import type { IEdiabas } from "@emdzej/probe-ediabas-core";
import { BrokerError, ConnectionBroker, Priority } from "../src/index.js";

function fake(log: string[], delay = 5) {
  let busy = 0;
  let maxBusy = 0;
  const e = {
    async job(ecu: string, job: string) {
      busy++;
      maxBusy = Math.max(maxBusy, busy);
      log.push(`${ecu}.${job}`);
      await new Promise((r) => setTimeout(r, delay));
      busy--;
      return { sets: [] };
    },
    async init() {},
    async end() {},
    state: () => "ready",
    break: async () => {},
  } as unknown as IEdiabas;
  return { e, max: () => maxBusy };
}

describe("ConnectionBroker", () => {
  it("serialises jobs and orders by priority then FIFO", async () => {
    const log: string[] = [];
    const f = fake(log);
    const b = new ConnectionBroker({ ediabas: f.e });
    const poll = b.ediabas({ owner: "inpa", priority: Priority.POLL });
    const norm = b.ediabas({ owner: "ncs" });
    const wr = b.ediabas({ owner: "nfs", priority: Priority.WRITE });
    const ps = [poll.job("A", "p1"), poll.job("A", "p2"), norm.job("B", "n1"), wr.job("C", "w1")];
    await Promise.all(ps);
    expect(log).toEqual(["A.p1", "C.w1", "B.n1", "A.p2"]);
    expect(f.max()).toBe(1);
  });

  it("write lock refuses foreign polls and holds foreign normal jobs", async () => {
    const log: string[] = [];
    const b = new ConnectionBroker({ ediabas: fake(log).e });
    const poll = b.ediabas({ owner: "inpa", priority: Priority.POLL });
    const norm = b.ediabas({ owner: "inpa" });
    const lock = await b.beginWrite("ncs");
    await expect(poll.job("A", "x")).rejects.toMatchObject({ code: "write-locked" });
    const held = norm.job("A", "y");
    await b.ediabas({ owner: "ncs" }).job("E", "wr");
    expect(log).toEqual(["E.wr"]);
    lock.release();
    await held;
    expect(log).toEqual(["E.wr", "A.y"]);
    await expect(b.beginWrite("a").then(() => b.beginWrite("b"))).rejects.toBeInstanceOf(BrokerError);
  });

  it("pause stops dispatch until resume", async () => {
    const log: string[] = [];
    const b = new ConnectionBroker({ ediabas: fake(log).e });
    const c = b.ediabas({ owner: "x" });
    b.pause("ui");
    const p = c.job("A", "j");
    await new Promise((r) => setTimeout(r, 15));
    expect(log).toEqual([]);
    expect(b.state).toBe("paused");
    b.resume("ui");
    await p;
    expect(log).toEqual(["A.j"]);
  });

  it("raw lease drains the running job, rejects queued ones, restores the lane", async () => {
    const log: string[] = [];
    const events: string[] = [];
    const b = new ConnectionBroker({
      ediabas: fake(log, 20).e,
      openRaw: async (kind) => {
        events.push(`open:${kind}`);
        return { transport: { id: 1 }, release: () => void events.push("close") };
      },
    });
    const c = b.ediabas({ owner: "x" });
    const running = c.job("A", "run");
    const queued = c.job("A", "queued");
    queued.catch(() => {});
    const lease = await b.lease<{ id: number }>("bootmode");
    await running;
    expect(lease.transport.id).toBe(1);
    expect(b.state).toBe("leased");
    await expect(queued).rejects.toMatchObject({ code: "aborted" });
    await expect(c.job("A", "during")).rejects.toMatchObject({ code: "leased" });
    await expect(b.lease("again")).rejects.toMatchObject({ code: "leased" });
    await lease.release();
    expect(events).toEqual(["open:bootmode", "close"]);
    await c.job("A", "after");
    expect(log).toEqual(["A.run", "A.after"]);
  });

  it("lease needs raw support and no active write", async () => {
    const b = new ConnectionBroker({ ediabas: fake([]).e });
    await expect(b.lease("x")).rejects.toMatchObject({ code: "unsupported" });
    const b2 = new ConnectionBroker({ ediabas: fake([]).e, openRaw: async () => ({ transport: 0, release() {} }) });
    const w = await b2.beginWrite("nfs");
    await expect(b2.lease("x")).rejects.toMatchObject({ code: "write-locked" });
    w.release();
    await (await b2.lease("x")).release();
  });
});
