import type { Config } from "tailwindcss";
import preset from "@emdzej/probe-theme";

// Token names (bg-base/surface/elevated, text-foreground/muted/faint, border-divider/rule, mono font) come
// from the shared theme preset. The accent is per module: the shell sets `--accent` / `--accent-muted`
// (space-separated RGB) on the module's mount element, see app.css.
export default {
  content: [
    "./index.html",
    "./src/**/*.{ts,svelte}",
    "../../packages/core/ui/src/**/*.{ts,svelte}",
    "../../packages/ediabas/web-ui/src/**/*.{ts,svelte}",
    "../../packages/inpa/web-provider/src/**/*.{ts,svelte}",
  ],
  presets: [preset],
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: "rgb(var(--accent) / <alpha-value>)",
          muted: "rgb(var(--accent-muted) / <alpha-value>)",
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
