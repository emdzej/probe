// Axis breakpoint values read from the firmware.
//
// An X/Y XDFAXIS whose EMBEDDEDDATA carries an `mmedaddress` stores its
// breakpoints in the binary: `indexcount` contiguous elements of
// `mmedelementsizebits`, starting at the address. Each raw element goes
// through the axis <MATH> and is displayed with the axis <decimalpl>.
// Type flags (sign / endianness / float) follow the same rules as z-data,
// including the <DEFAULTS> fallback when `mmedtypeflags` is zero.
//
// Label-only axes (no `mmedaddress`, typically `mmedmajorstridebits="-32"`)
// are not read — `axisHasEmbeddedValues` returns false for them.

import { resolveEmbedded, readScalar } from "./embedded";
import { compileMath } from "./math";
import type { XdfAxis, XdfBaseOffset, XdfDefaults } from "./index";

export interface AxisValue {
  /** Raw integer/float as stored in the firmware. */
  raw: number;
  /** Engineering value after the axis MATH (raw when MATH fails to compile). */
  value: number;
  /** `value` formatted with the axis `decimalpl` (default 2). */
  text: string;
  /** Absolute byte index of the element in the firmware buffer. */
  address: number;
  /** Element width in bytes. */
  sizeBytes: number;
}

/** True when the axis declares an `mmedaddress` and has elements to read. */
export function axisHasEmbeddedValues(axis: XdfAxis): boolean {
  return axis.embed.hasAddress !== false && axis.indexcount > 0 && axis.embed.elementsizebits > 0;
}

/**
 * Format an axis value with TunerPro's `%.*lf` convention. `decimalpl`
 * defaults to 2 when the axis omits it. Rounds half away from zero on
 * the decimal representation so e.g. 25*0.715 = 17.875 → "17.88".
 */
export function formatAxisValue(value: number, decimalpl = 2): string {
  if (!Number.isFinite(value)) return String(value);
  const d = Math.max(0, Math.min(20, Math.trunc(decimalpl)));
  const factor = 10 ** d;
  const rounded = Math.sign(value) * Math.round(Math.abs(value) * factor + 1e-9) / factor;
  const text = rounded.toFixed(d);
  // Avoid "-0" / "-0.00" for tiny negatives that round to zero.
  return Number(text) === 0 ? (0).toFixed(d) : text;
}

/**
 * Read an axis's breakpoint values from `buffer`.
 *
 * Returns null when the axis has no embedded address (label-only axis).
 * Otherwise returns an array of length `indexcount`; entries whose bytes
 * fall outside the buffer are null.
 *
 * Elements are contiguous: the step between elements is the element size,
 * unless `mmedmajorstridebits` is positive, in which case it is used as
 * the step (negative/zero strides are treated as "no explicit stride").
 */
export function readAxisValues(
  buffer: Uint8Array,
  axis: XdfAxis,
  base: XdfBaseOffset,
  defaults: XdfDefaults,
): (AxisValue | null)[] | null {
  if (!axisHasEmbeddedValues(axis)) return null;
  const spec = resolveEmbedded(axis.embed, base, defaults);
  const sizeBytes = Math.max(1, Math.ceil(spec.sizeBits / 8));
  const stepBits = axis.embed.majorstridebits > 0 ? axis.embed.majorstridebits : spec.sizeBits;
  if (stepBits % 8 !== 0) return Array.from({ length: axis.indexcount }, () => null);
  const stepBytes = stepBits / 8;

  let toEng: ((x: number) => number) | null = null;
  try {
    toEng = compileMath(axis.mathEquation);
  } catch {
    toEng = null;
  }
  const decimalpl = axis.decimalpl ?? 2;

  const out: (AxisValue | null)[] = [];
  for (let i = 0; i < axis.indexcount; i++) {
    const address = spec.address + i * stepBytes;
    const raw = readScalar(buffer, { ...spec, address });
    if (raw === null) {
      out.push(null);
      continue;
    }
    let value = raw;
    if (toEng) {
      try {
        value = toEng(raw);
      } catch {
        value = raw;
      }
    }
    out.push({ raw, value, text: formatAxisValue(value, decimalpl), address, sizeBytes });
  }
  return out;
}
