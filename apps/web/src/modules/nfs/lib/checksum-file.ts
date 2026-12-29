/**
 * The Checksum page's work: recognise a .bin (full image, program or calibration) of any DME PROBE knows the
 * checksums of, list them, and make a corrected copy. The loaded bytes are never changed.
 */
import {
  BMS46_PARTIAL_BASE,
  MS4X_CAL_BASE,
  MS4X_EXPECTED_FILE_LENGTH,
  detectMs4xCalibrationFile,
  detectVariant,
  isBms46Image,
  isSwappedBms46Image,
  prepareBms46,
  prepareMs4xChecksums,
  verifyBms46,
  verifyMs4xChecksums,
} from "@emdzej/probe-nfs-flash-data";
import { correctMss5xFile, detectMss5xFile, mss5xFileChecksums, type Mss5xFileInfo } from "@emdzej/probe-nfs-mss5x";

export const CHECKSUM_ECUS = ["MS42", "MS43", "BMS46", "MSS52", "MSS54", "MSS54HP"] as const;
export type ChecksumEcu = (typeof CHECKSUM_ECUS)[number];

export interface ChecksumRow {
  name: string;
  kind: string;
  /** File offsets. */
  ranges: Array<{ start: number; end: number }>;
  stored: number;
  computed: number;
  /** Size of the stored value. */
  bytes: 2 | 4;
  ok: boolean;
}

export interface ChecksumFileReport {
  ecu: string;
  content: "Full image" | "Program" | "Calibration";
  /** Software number, when the file names it. */
  ident: string | null;
  rows: ChecksumRow[];
  allOk: boolean;
  /** Something this file can't tell. */
  note: string | null;
}

export const UNKNOWN_FILE =
  "PROBE doesn't recognise this file. It needs an MS42, MS43, BMS46, MSS52, MSS54 or MSS54HP full image or calibration, as a .bin. If it is one of these, pick the ECU above.";

const finish = (r: Omit<ChecksumFileReport, "allOk">): ChecksumFileReport => ({ ...r, allOk: r.rows.every((x) => x.ok) });

function bms46(bytes: Uint8Array, forced: boolean): ChecksumFileReport {
  const r = verifyBms46(bytes, forced);
  const base = r.layout === "full" ? 0 : BMS46_PARTIAL_BASE;
  return finish({
    ecu: "BMS46",
    content: r.layout === "full" ? "Full image" : "Calibration",
    ident: /^[\x20-\x7e]+$/.test(r.calIdent) ? r.calIdent : null,
    note: null,
    rows: r.results.map((c) => ({
      name: c.name,
      kind: "crc16",
      ranges:
        c.name === "Program"
          ? [{ start: 0x10000, end: 0x14453 }, { start: 0x144d0, end: c.resultOffset - 1 }]
          : [{ start: 0x8040 - base, end: c.resultOffset - 1 }],
      stored: c.stored,
      computed: c.computed,
      bytes: 2,
      ok: c.match,
    })),
  });
}

function ms4x(bytes: Uint8Array, variant?: "MS42" | "MS43"): ChecksumFileReport {
  const r = verifyMs4xChecksums(bytes, { variant });
  const full = bytes.length === MS4X_EXPECTED_FILE_LENGTH;
  const base = full ? 0 : MS4X_CAL_BASE[r.variant];
  return finish({
    ecu: r.variant,
    content: full ? "Full image" : "Calibration",
    ident: null,
    note:
      !full && r.variant === "MS43"
        ? "The MS43 also has an addition checksum over its monitoring values. It can't be checked or corrected from a calibration file: if you changed monitoring values, use a full image."
        : null,
    rows: r.results
      .filter((c) => c.supported)
      .map((c) => ({
        name: c.name,
        kind: c.kind,
        ranges: c.ranges.map((x) => ({ start: x.start - base, end: x.end - base })),
        stored: c.stored,
        computed: c.computed,
        bytes: c.resultBytes,
        ok: c.match,
      })),
  });
}

const PART = { boot: "Boot", program: "Program", data: "Calibration" } as const;

function mss5x(bytes: Uint8Array, mss: Mss5xFileInfo, forced: boolean): ChecksumFileReport {
  // Without a reference an MSS52 and an MSS54 file look alike.
  const unsure = !forced && mss.reference === null && mss.variant !== "MSS54HP";
  return finish({
    ecu: unsure ? "MSS52 / MSS54" : `${mss.variant}${mss.csl ? " CSL" : ""}`,
    content: mss.kind === "full" ? "Full image" : mss.kind === "program" ? "Program" : "Calibration",
    ident: mss.reference,
    note: null,
    rows: mss5xFileChecksums(mss, bytes).map((c) => ({
      name: `${PART[c.part]} (${c.cpu})`,
      kind: "crc16",
      ranges: c.ranges,
      stored: c.stored,
      computed: c.computed,
      bytes: 2,
      ok: c.ok,
    })),
  });
}

/** The ECU a file is recognised as, or null. */
export function detectChecksumEcu(bytes: Uint8Array): ChecksumEcu | null {
  if (isBms46Image(bytes)) return "BMS46";
  return detectMss5xFile(bytes)?.variant ?? detectVariant(bytes) ?? detectMs4xCalibrationFile(bytes);
}

/** The sizes each ECU's files have, for the message when a picked ECU doesn't fit. */
const SIZES: Record<ChecksumEcu, { lengths: number[]; text: string }> = {
  MS42: { lengths: [0x80000, 0x8000], text: "512 KB (full) or 32 KB (calibration)" },
  MS43: { lengths: [0x80000, 0x10000], text: "512 KB (full) or 64 KB (calibration)" },
  BMS46: { lengths: [0x40000, 0x8000], text: "256 KB (full) or 32 KB (calibration)" },
  MSS52: { lengths: [0x80000, 0x60000, 0x8000], text: "512 KB (full), 384 KB (program) or 32 KB (calibration)" },
  MSS54: { lengths: [0x80000, 0x60000, 0x8000], text: "512 KB (full), 384 KB (program) or 32 KB (calibration)" },
  MSS54HP: { lengths: [0x100000, 0x80000, 0x10000, 0x8000], text: "1 MB (full), 512 KB (program), 64 KB or 32 KB (calibration)" },
};

/**
 * Lists the file's checksums. `ecu` is the user's pick; without it the ECU is recognised from the file. Throws with a
 * message for the user when the file isn't one PROBE can check.
 */
export function inspectChecksums(bytes: Uint8Array, ecu?: ChecksumEcu): ChecksumFileReport {
  if ((!ecu || ecu === "BMS46") && isSwappedBms46Image(bytes)) {
    throw new Error("This BMS46 file has its bytes swapped. Swap them back first.");
  }
  const target = ecu ?? detectChecksumEcu(bytes);
  if (!target) throw new Error(UNKNOWN_FILE);
  if (!SIZES[target].lengths.includes(bytes.length)) {
    throw new Error(`${target} files are ${SIZES[target].text}. This one is ${bytes.length.toLocaleString("en")} bytes.`);
  }
  try {
    if (target === "BMS46") return bms46(bytes, !!ecu);
    if (target === "MS42" || target === "MS43") return ms4x(bytes, target);
    return mss5x(bytes, detectMss5xFile(bytes, ecu ? target : undefined)!, !!ecu);
  } catch (err) {
    throw new Error(`This file can't be read as ${target}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A corrected copy. Throws when a checksum would still be wrong. */
export function correctChecksums(bytes: Uint8Array, ecu?: ChecksumEcu): Uint8Array {
  inspectChecksums(bytes, ecu); // refuses what can't be read before anything is changed
  const target = (ecu ?? detectChecksumEcu(bytes))!;
  let out: Uint8Array = bytes.slice();
  if (target === "BMS46") prepareBms46(out, !!ecu);
  else if (target === "MS42" || target === "MS43") prepareMs4xChecksums(out, { variant: target });
  else out = correctMss5xFile(detectMss5xFile(out, ecu ? target : undefined)!, out);
  if (!inspectChecksums(out, ecu).allOk) throw new Error("The checksums are still wrong after correcting them, so nothing was saved.");
  return out;
}

/** `tune.bin` → `tune_corrected.bin`. */
export function correctedName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}_corrected${name.slice(dot)}` : `${name}_corrected.bin`;
}
