import { describe, expect, it, vi } from "vitest";
import type { IEdiabas } from "@emdzej/probe-ediabas-core";
import type { WebSerialPortLike } from "@emdzej/probe-ediabas-interface-serial";
import {
  attachLane,
  broker,
  currentLane,
  isLineLeased,
  onActivity,
  onLeaseChange,
  rawLineProblem,
  revokeLease,
  type KLine,
} from "./broker";

/** A fake header cable: suspend detaches the lane like the real session's disconnect. */
function fakeCable(opts: { port?: WebSerialPortLike; label?: string } = {}) {
  const port = opts.port;
  const hook = {
    owner: "probe",
    label: opts.label ?? "USB 0403:6001",
    port,
    suspend: vi.fn(async () => attachLane(undefined)),
    resume: vi.fn(async () => {}),
  };
  attachLane({} as IEdiabas, hook);
  return hook;
}

function rawUser(by = "Direct DS2") {
  const close = vi.fn();
  const raw = {
    by,
    open: vi.fn(async (_line: KLine) => ({ transport: "t", close })),
    revoke: vi.fn(async () => {}),
    busy: () => false,
  };
  return { raw, close };
}

describe("K-line lease", () => {
  it("lends the header's port, pauses EDIABAS, and resumes it on release", async () => {
    const port = {} as WebSerialPortLike;
    const cable = fakeCable({ port });
    const seen: Array<string | undefined> = [];
    const off = onLeaseChange((by) => seen.push(by));
    const { raw, close } = rawUser();
    raw.revoke = vi.fn(async () => {
      await lease.release();
    });

    const lease = await broker.lease("directmode", raw);
    expect(cable.suspend).toHaveBeenCalledOnce();
    expect(raw.open).toHaveBeenCalledWith({ kind: "webserial", port });
    expect(isLineLeased()).toBe(true);

    await lease.release();
    expect(close).toHaveBeenCalledOnce();
    expect(cable.resume).toHaveBeenCalledOnce();
    expect(isLineLeased()).toBe(false);
    expect(seen).toEqual([undefined, "Direct DS2", undefined]);
    off();
  });

  it("header Disconnect revokes the lease without reconnecting EDIABAS", async () => {
    const cable = fakeCable({ port: {} as WebSerialPortLike });
    const { raw, close } = rawUser("Bootmode");
    const lease = await broker.lease("bootmode", raw);
    raw.revoke.mockImplementation(async () => lease.release());

    expect(await revokeLease()).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(cable.resume).not.toHaveBeenCalled();
    expect(isLineLeased()).toBe(false);
    expect(await revokeLease()).toBe(false);
  });

  it("refuses when the header connection has no raw K-line, or none is open", async () => {
    const cable = fakeCable({ label: "Server · ws://localhost:6802" });
    expect(rawLineProblem()).toMatch(/Server · ws:\/\/localhost:6802, which has no raw K-line/);
    await expect(broker.lease("directmode", rawUser().raw)).rejects.toThrow(/no raw K-line/);
    expect(cable.suspend).not.toHaveBeenCalled();
    expect(isLineLeased()).toBe(false);

    attachLane(undefined);
    await expect(broker.lease("directmode", rawUser().raw)).rejects.toThrow(/Connect to the vehicle first/);
  });

  it("resumes EDIABAS when opening the raw transport fails", async () => {
    const cable = fakeCable({ port: {} as WebSerialPortLike });
    const { raw } = rawUser();
    raw.open.mockRejectedValueOnce(new Error("port busy"));
    await expect(broker.lease("directmode", raw)).rejects.toThrow("port busy");
    expect(cable.resume).toHaveBeenCalledOnce();
    expect(isLineLeased()).toBe(false);
  });
});

describe("EDIABAS activity", () => {
  it("reports the running job through the lane's EDIABAS and clears it when done", async () => {
    let finish!: () => void;
    const real = {
      secret: 42,
      job(this: { secret: number }, _ecu: string, _job: string) {
        expect(this.secret).toBe(42); // runs on the real instance
        return new Promise<void>((r) => (finish = r));
      },
    };
    attachLane(real as unknown as IEdiabas, { owner: "probe", label: "USB", suspend: async () => {} });
    const seen: Array<string | undefined> = [];
    const off = onActivity((a) => seen.push(a.ediabasJob));

    const running = currentLane()!.ediabas.job("D_MOTOR", "STATUS_LESEN");
    expect(seen.at(-1)).toBe("STATUS_LESEN on D_MOTOR");
    finish();
    await running;
    expect(seen.at(-1)).toBeUndefined();
    off();
    attachLane(undefined);
  });
});
