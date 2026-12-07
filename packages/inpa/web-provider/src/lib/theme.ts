/**
 * Renderer themes — palette, font, cell metrics.
 *
 * Palette per the authoritative INPA convention (BMW utility headers,
 * matches `docs/reference/ui-system.md#color-values`):
 *
 *   0  C_WHITE       8  C_YELLOW
 *   1  C_BLACK       9  C_BROWN       (dark yellow)
 *   2  C_GREY       10  C_GREEN
 *   3  C_DARK_GREY  11  C_DARK_GREEN
 *   4  C_RED        12  C_CYAN
 *   5  C_DARK_RED   13  C_TEAL
 *   6  C_MAGENTA    14  C_BLUE
 *   7  C_PURPLE     15  C_DARK_BLUE
 *
 * Two themes ship: `classicInpaTheme` reproduces the Win95-era INPA
 * workshop look (white field, black text); `darkInpaTheme` inverts
 * the structural axis (0 / 1 / 2 / 3 — field/text/greys) while
 * lifting the semantic accents (red / yellow / green / blue) into a
 * range that stays readable on a dark slate background. Tailwind's
 * 400–600 ramp so canvas glyphs visually agree with surrounding
 * app chrome.
 *
 * Tradeoff: scripts that explicitly call `setcolor(C_WHITE, C_BLACK)`
 * to draw a "highlighted note" effect render as dark-on-light in the
 * dark theme — visually opposite to their intent. Rare in practice;
 * most scripts use the default pair `(C_BLACK, C_WHITE)` which flips
 * correctly.
 */

export interface InpaTheme {
  /** 16 entries — index = INPA fg/bg code (0..15). */
  palette: string[];
  font: {
    family: string;
    size: number; // px
  };
  /** Background fill behind the whole canvas (covers gaps where no cell exists). */
  background: string;
  /** Pixel padding inside cells when painting glyphs. */
  cellPadding: { x: number; y: number };
  /**
   * Analog-gauge colour roles. The gauge overlays a *needle* (solid
   * fill from min to current value) on top of red/green/red *zone*
   * backdrops. Needle contrast is judged against the *zone* colour,
   * not the canvas background — so these can't track `palette[1]`
   * blindly, because flipping the structural axis (light↔dark) would
   * also invert the needle and wash it out on the lifted-for-dark
   * accent zones. Each theme picks a pair that keeps the needle
   * legible against its own zone colours.
   */
  /**
   * Analog-gauge colours. The bar is a rounded track with the valid range as a band, a light fill up to the value
   * and a needle at the value; out-of-range values turn the needle and the value red.
   */
  gauge: {
    /** Track (empty bar). */
    track: string;
    /** Valid-range band on the track. */
    valid: string;
    /** Out-of-range needle and value. */
    invalid: string;
    /** Fill from the minimum to the value. */
    fill: string;
    /** Needle at the value (in range). */
    needle: string;
    /** Ring drawn around the needle so it reads on any band. */
    halo: string;
    /** Numeric value next to the bar. */
    outline: string;
  };
  /** Digital LED colours (on / off). */
  led: { on: string; off: string; ring: string };
}

/** Bundled with the app (`@fontsource-variable/jetbrains-mono`); its 0.6 width/height matches the cell grid. */
const SCREEN_FONT = '"JetBrains Mono Variable", "JetBrains Mono", "SF Mono", "Menlo", "Consolas", monospace';

/**
 * Light theme: INPA's white field and black text, with the palette's hues kept (scripts give them meaning) but
 * pulled to readable tones: pure #00ff00 / #ffff00 / #00ffff are unreadable as text on white.
 */
export const classicInpaTheme: InpaTheme = {
  palette: [
    "#ffffff", // 0  C_WHITE
    "#0f172a", // 1  C_BLACK
    "#cbd5e1", // 2  C_GREY
    "#64748b", // 3  C_DARK_GREY
    "#dc2626", // 4  C_RED
    "#991b1b", // 5  C_DARK_RED
    "#c026d3", // 6  C_MAGENTA
    "#7e22ce", // 7  C_PURPLE
    "#facc15", // 8  C_YELLOW
    "#a16207", // 9  C_BROWN
    "#16a34a", // 10 C_GREEN
    "#166534", // 11 C_DARK_GREEN
    "#06b6d4", // 12 C_CYAN
    "#0f766e", // 13 C_TEAL
    "#2563eb", // 14 C_BLUE
    "#1e3a8a", // 15 C_DARK_BLUE
  ],
  font: { family: SCREEN_FONT, size: 14 },
  // INPA's default canvas is white: scripts paint with `setcolor(C_BLACK, C_WHITE)` and rely on the white field.
  // Cells with `bg=0` (C_WHITE) are skipped in the paint loop and let this background bleed through.
  background: "#ffffff",
  cellPadding: { x: 0, y: 0 },
  gauge: {
    track: "#eef1f6",
    valid: "rgba(22, 163, 74, 0.30)",
    invalid: "#dc2626",
    fill: "rgba(15, 23, 42, 0.13)",
    needle: "#2563eb",
    halo: "#ffffff",
    outline: "#0f172a",
  },
  led: { on: "#16a34a", off: "#e2e8f0", ring: "rgba(22, 163, 74, 0.20)" },
};

export const darkInpaTheme: InpaTheme = {
  palette: [
    "#111727", // 0  C_WHITE      — "default field" flips to the app's dark surface
    "#e6ebf3", // 1  C_BLACK      — "default text" flips to near-white
    "#9ca3af", // 2  C_GREY       — neutral chrome
    "#64728a", // 3  C_DARK_GREY  — muted chrome
    "#f87171", // 4  C_RED        — lifted; pure #ff0000 vibrates on dark
    "#dc2626", // 5  C_DARK_RED
    "#f472b6", // 6  C_MAGENTA    — toned-down pink; raw magenta jars
    "#a78bfa", // 7  C_PURPLE
    "#facc15", // 8  C_YELLOW     — dimmed; pure yellow shimmers on dark
    "#ca8a04", // 9  C_BROWN
    "#4ade80", // 10 C_GREEN
    "#16a34a", // 11 C_DARK_GREEN
    "#22d3ee", // 12 C_CYAN
    "#14b8a6", // 13 C_TEAL
    "#60a5fa", // 14 C_BLUE       — pure #0000ff is unreadable on dark
    "#3b82f6", // 15 C_DARK_BLUE
  ],
  font: classicInpaTheme.font,
  // Matches the app's dark surface so the canvas blends with the card it sits in.
  background: "#111727",
  cellPadding: { x: 0, y: 0 },
  gauge: {
    track: "#1a2238",
    valid: "rgba(74, 222, 128, 0.28)",
    invalid: "#f87171",
    fill: "rgba(230, 235, 243, 0.16)",
    needle: "#6096ff",
    halo: "#111727",
    outline: "#e6ebf3",
  },
  led: { on: "#4ade80", off: "#2a3550", ring: "rgba(74, 222, 128, 0.22)" },
};

/**
 * Resolve an INPA palette index (0..15) to a CSS colour against a
 * specific theme. Out-of-range indices fall back to the theme's
 * "default text" colour (index 1) so callers don't need to special-
 * case unknown codes and the fallback auto-tracks the theme.
 */
export function paletteColor(theme: InpaTheme, index: number): string {
  return theme.palette[index] ?? theme.palette[1];
}
