import { describe, expect, it } from "vitest";
import { memoryDir } from "../../../shared/memory-fs.test-helper";
import { loadTranslations } from "./translations";

// Synthetic dictionaries only: made-up keywords, never a real Translations.csv.
const csv = (date: string, rows: string[]): string => `CONTRIBUTORS,"a,b"\r\nLASTMODIFIED,${date}\r\n\r\n${rows.join("\r\n")}\r\n`;

describe("loadTranslations", () => {
  it("finds the file under the coding tools' folders, case-insensitively", async () => {
    const root = memoryDir({ "bmw software": { "ncs dummy": { "TRANSLATIONS.CSV": csv("20200101", ["foo_aktiv,Foo on"]) } } });
    const t = await loadTranslations(root);
    expect(t?.path).toBe("BMW SOFTWARE/NCS Dummy/Translations.csv");
    expect(t?.file.entries.get("foo_aktiv")).toBe("Foo on");
  });

  it("prefers the newest copy", async () => {
    const root = memoryDir({
      "Translations.csv": csv("20190101", ["k,old"]),
      NCSEXPER: { "Translations.csv": csv("20210101", ["k,new"]) },
    });
    expect((await loadTranslations(root))?.file.entries.get("k")).toBe("new");
  });

  it("decodes Windows-1252 text", async () => {
    // The helper stores strings as latin-1 bytes: "ü" becomes the single byte 0xFC, invalid as UTF-8.
    const root = memoryDir({ "Translations.csv": csv("20200101", ["tür,Door ü"]) });
    expect((await loadTranslations(root))?.file.entries.get("tür")).toBe("Door ü");
  });

  it("is null without a dictionary, and ignores an HTML page served in its place", async () => {
    expect(await loadTranslations(memoryDir({}))).toBeNull();
    expect(await loadTranslations(memoryDir({ "Translations.csv": "<!doctype html><html></html>" }))).toBeNull();
  });
});
