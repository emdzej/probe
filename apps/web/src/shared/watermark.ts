/**
 * Best-guess outline drawing for a tile (Diagnose script menu, Code chassis), from its file name and title.
 * Drawings live in src/assets/blueprints/<key>.webp (white lines on black; themed with a CSS mask, see TileWatermark).
 * URLs are resolved lazily by Vite: a drawing is only fetched when a tile using it is rendered.
 */
const urls = import.meta.glob<string>("../assets/blueprints/*.webp", { eager: true, query: "?url", import: "default" });
const byKey = new Map(Object.entries(urls).map(([path, url]) => [path.replace(/^.*\/|\.webp$/g, ""), url]));

/** Chassis families whose drawing stands in for siblings, and placeholder codes from the script menus. */
const ALIAS: Record<string, string> = {
  f02: "f01", f04: "f01", f11: "f10", f18: "f10", f21: "f20", f22: "f20", f23: "f20", f31: "f30", f32: "f30",
  f33: "f30", f34: "f30", f36: "f30", f26: "f25", e66: "e65", e91: "e90", e92: "e90", e93: "e90", e81: "e87",
  e82: "e87", e88: "e87", e61: "e60", e63: "e60", e64: "e60", r52: "r50", r53: "r50", r55: "r56", r57: "r56",
  f2x: "f20", f3x: "f30", fxx: "f30", f0xx: "f30", f00xx: "f01",
};

const KEYWORDS: Array<[RegExp, string]> = [
  [/getriebe|transmission|gearbox/i, "gearbox"],
  [/motoren|\bmotor\b|engines?\b|antrieb/i, "engine"],
  [/motorrad|motorcycle|\bk\d[\dx]\b|\bkh\d\b|\bk\d{2}\b/i, "moto"],
  [/old models|bmw_alt/i, "e30"],
];

/** `F010` → `f10`, `E46` → `e46`, `F3X` → `f3x`; null when the text holds no chassis-like code. */
function codes(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b([EFGRK])0?(\d{2}|\dX|XX|0XX)\b|\b(RR\d)\b/gi)) {
    out.push(m[3] ? m[3].toLowerCase() : `${m[1]}${m[2]}`.toLowerCase());
  }
  // `F00XX` keeps its leading zeros in the alias table.
  for (const m of text.matchAll(/\bF00XX\b/gi)) out.unshift(m[0].toLowerCase());
  return out;
}

function resolve(key: string): string | null {
  return byKey.get(key) ?? byKey.get(ALIAS[key] ?? "") ?? null;
}

/** Drawing URL for a tile, or null when nothing fits (no watermark). */
export function watermarkFor(...texts: string[]): string | null {
  // Mixed-chassis menus ("Special tests Fxx Exx") get no drawing rather than a misleading one.
  if (texts.some((t) => /\bsonder\b|special tests/i.test(t))) return null;
  for (const t of texts) for (const c of codes(t)) {
    const url = resolve(c);
    if (url) return url;
  }
  for (const t of texts) for (const [re, key] of KEYWORDS) if (re.test(t)) return resolve(key);
  return null;
}
