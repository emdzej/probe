import { describe, expect, it } from "vitest";
import { discoverInstall } from "./install-discovery";
import { memoryDir, type Tree } from "../../../shared/memory-fs.test-helper";

const dir = (_name: string, tree: Tree) => memoryDir(tree);

const drop = (): Tree => ({ data: { GDATEN: { "hwnr.da2": "x" } }, kmmData: {}, sgdat: {} });

describe("discoverInstall", () => {
  it("finds drops at the top level and under EC-APPS/NFS/DATA, sorted, first one in use", async () => {
    const root = dir("root", {
      EDIABAS: { Ecu: {} },
      Z_drop: drop(),
      A_drop: drop(),
      notadrop: { data: { gdaten: {} } },
      "EC-APPS": { NFS: { DATA: { GDATEN: { "HWNR.DA2": "x" }, E39: drop() } } },
    });
    const i = await discoverInstall(root);
    expect(i.spDatenDrops.map((d) => d.path)).toEqual(["A_drop", "EC-APPS/NFS/DATA/E39", "Z_drop"]);
    expect(i.spDaten?.name).toBe("A_drop");
    expect(i.ediabasEcu?.name).toBe("Ecu");
  });

  it("accepts the data root itself as a drop and reports none when absent", async () => {
    expect((await discoverInstall(dir("root", drop()))).spDatenDrops.map((d) => d.path)).toEqual(["(data root)"]);
    const empty = await discoverInstall(dir("root", { "EC-APPS": { NFS: { DATA: {} } } }));
    expect(empty.spDatenDrops).toEqual([]);
    expect(empty.spDaten).toBeNull();
  });
});
