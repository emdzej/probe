import { describe, expect, it } from "vitest";
import { watermarkFor } from "./watermark";

const key = (...t: string[]) => watermarkFor(...t)?.replace(/^.*\/|\.webp.*$/g, "") ?? null;

describe("watermarkFor", () => {
  it.each([
    [["E46", "Select E46 V1.30"], "e46"],
    [["F010", "Auswahl F10 V0.16"], "f10"],
    [["F00XX", " F01 (F02)"], "f01"],
    [["F2X", "Auswahl F2X"], "f20"],
    [["F030", "Auswahl F3X"], "f30"],
    [["F0XX", "Auswahl FXX V0.16"], "f30"],
    [["E87 - Kopia", "E87 V0.97"], "e87"],
    [["E89", "FAL - E89"], "e89"],
    [["RR1"], "rr1"],
    [["GETRIEBE", "Transmission V1.04"], "gearbox"],
    [["MOTOR", "Engines V1.22"], "engine"],
    [["engine", "Motoren V0.01"], "engine"],
    [["Antrieb", " Engines V0.01"], "engine"],
    [["ENTW", "Motorrad Entwicklung V1.02"], "moto"],
    [["K1X"], "moto"],
    [["KH2"], "moto"],
    [["BMW_ALT", "Old Models"], "e30"],
  ])("%j → %s", (texts, want) => {
    expect(key(...(texts as string[]))).toBe(want);
  });

  it("returns null when nothing fits", () => {
    expect(key("SONDER", "Special tests Fxx Exx")).toBeNull();
    expect(key("ASE")).toBeNull();
  });
});
