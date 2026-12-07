import { describe, expect, it } from "vitest";
import { filterScriptMenus, indexScriptMenus } from "./script-index";
import { memoryDir } from "../../../shared/memory-fs.test-helper";

/** Synthetic CFGDAT (no BMW data): two menus, one non-menu file. */
const dir = (files: Record<string, string>) => memoryDir(files);

const cfgdat = dir({
  "ALPHA.ENG": "[ROOT]\nDESCRIPTION=Alpha series\n[ROOT_ENGINE]\nDESCRIPTION=Motor\nENTRY=AL_DME,Engine electronics,\n",
  "Beta.eng": "[ROOT]\nDESCRIPTION=Beta series\n[ROOT_BODY]\nDESCRIPTION=Sitzverstellung\nENTRY=BE_SITZ,Seat module,\n",
  "INPA.INI": "[x]\ny=1\n",
  "GAMMA.GER": "[ROOT]\nDESCRIPTION=Gamma (deutsch)\n",
  "GAMMA.GER.ENG": "[ROOT]\nDESCRIPTION=Gamma copy\n",
  "ALPHA.ENG.ENG": "[ROOT]\nDESCRIPTION=Alpha duplicate\n",
});

describe("script menu index", () => {
  it("lists every .ENG with its ROOT description and base name", async () => {
    const menus = await indexScriptMenus(cfgdat);
    expect(menus.map((m) => [m.title, m.name, m.file])).toEqual([
      ["Alpha series", "ALPHA", "ALPHA.ENG"],
      ["Beta series", "Beta", "Beta.eng"],
    ]);
  });

  it("matches DESCRIPTION and ENTRY fields, case-insensitively", async () => {
    const menus = await indexScriptMenus(cfgdat);
    const names = (q: string) => filterScriptMenus(menus, q).map((m) => m.menu.name);
    expect(names("")).toEqual(["ALPHA", "Beta"]);
    expect(names("motor")).toEqual(["ALPHA"]); // section DESCRIPTION
    expect(names("SEAT")).toEqual(["Beta"]); // ENTRY label
    expect(names("al_dme")).toEqual(["ALPHA"]); // ENTRY IPO name
    expect(names("sitzverstellung")).toEqual(["Beta"]);
    expect(names("nothing")).toEqual([]);
  });

  it("reports the matched groups, but not a root-only match", async () => {
    const menus = await indexScriptMenus(cfgdat);
    const groups = (q: string) => filterScriptMenus(menus, q).map((m) => [m.menu.name, m.groups]);
    expect(groups("engine electronics")).toEqual([["ALPHA", ["Motor"]]]); // entry → its group
    expect(groups("motor")).toEqual([["ALPHA", ["Motor"]]]); // group description itself
    expect(groups("alpha series")).toEqual([["ALPHA", []]]); // only ROOT matched
    expect(groups("")).toEqual([
      ["ALPHA", []],
      ["Beta", []],
    ]);
  });
});
