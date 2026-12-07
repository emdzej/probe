import type { Config } from "tailwindcss";
import preset from "@emdzej/bimmerz-theme";

// Tokens (bg-base/surface/elevated, text-foreground/muted/faint, border-divider/rule, accent, fonts) come from the
// bimmerz theme preset. The accent is per module: app.css sets `--accent` / `--accent-muted` on `.mod-<id>`, the
// class the shell puts on the module's mount element. The kit (@emdzej/bimmerz-ui) is Svelte source: scan it too.
export default {
  content: [
    "./index.html",
    "./src/**/*.{ts,svelte}",
    "./node_modules/@emdzej/bimmerz-ui/src/**/*.{ts,svelte}",
    "../../packages/ediabas/web-ui/src/**/*.{ts,svelte}",
    "../../packages/inpa/web-provider/src/**/*.{ts,svelte}",
  ],
  presets: [preset],
  plugins: [],
} satisfies Config;
