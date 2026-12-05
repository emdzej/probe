import { beforeEach, describe, expect, it } from "vitest";
import { clearRemoteInstallUrl, loadRemoteInstallUrl, saveRemoteInstallUrl } from "./install-registry";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe("install registry remote URL", () => {
  it("falls back to a legacy per-app key and prefers the shared one", () => {
    store.set("ncsx.web.install.remoteUrl", "http://legacy/data");
    expect(loadRemoteInstallUrl()).toBe("http://legacy/data");
    saveRemoteInstallUrl("http://new/data");
    expect(loadRemoteInstallUrl()).toBe("http://new/data");
  });
  it("clear removes shared and legacy keys", () => {
    store.set("inpax.web.install.remoteUrl", "x");
    saveRemoteInstallUrl("y");
    clearRemoteInstallUrl();
    expect(loadRemoteInstallUrl()).toBeNull();
  });
});
