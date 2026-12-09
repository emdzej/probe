/**
 * MS42/MS43 checksum handling for the Flash write steps (Direct DS2, bootmode) and Tune → Flash.
 *
 * `ms4xChecksumStatus` reports on an image without changing it. `correctChecksumsForWrite` rewrites stale checksums
 * in place, re-verifies them and throws when the image still isn't valid, so the caller can refuse to write.
 */
import {
  detectVariant,
  prepareMs4xChecksums,
  verifyMs4xChecksums,
  MS4X_EXPECTED_FILE_LENGTH,
  type Ms4xChecksumReport,
} from "@emdzej/probe-nfs-flash-data";

/** 64 KB MS43 / 32 KB MS42 calibration-only reads. */
const CAL_ONLY_SIZES = new Set([0x10000, 0x8000]);

export type Ms4xChecksumStatus = { variant: string; report: Ms4xChecksumReport } | { error: string } | null;

/** null when the image isn't an MS42/MS43 image (GS20, TV module, ...): there is nothing to check. */
export function ms4xChecksumStatus(bytes: Uint8Array | null): Ms4xChecksumStatus {
  if (!bytes) return null;
  if (bytes.length === MS4X_EXPECTED_FILE_LENGTH) {
    if (!detectVariant(bytes)) return null;
  } else if (!CAL_ONLY_SIZES.has(bytes.length)) {
    return null;
  }
  try {
    const report = verifyMs4xChecksums(bytes);
    return { variant: report.variant, report };
  } catch (err) {
    if (bytes.length !== MS4X_EXPECTED_FILE_LENGTH) return null;
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const hex = (v: number, bytes: number) => v.toString(16).toUpperCase().padStart(bytes * 2, "0");

/** Rewrites `buf` in place. Returns a one-line summary; throws if the checksums can't be made valid. */
export function correctChecksumsForWrite(buf: Uint8Array): string {
  const r = prepareMs4xChecksums(buf);
  if (!r.rewritten) return `${r.variant} checksums already correct.`;
  const parts = r.changed.map((name) => {
    const b = r.before.results.find((x) => x.name === name)!;
    const a = r.after.results.find((x) => x.name === name)!;
    return `${name} ${hex(b.stored, a.resultBytes)} → ${hex(a.stored, a.resultBytes)}`;
  });
  return `${r.variant} checksums corrected: ${parts.join(", ")}.`;
}
