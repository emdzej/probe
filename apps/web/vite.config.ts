import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8")) as {
  version: string;
  dependencies: Record<string, string>;
};
const ediabasVersion = "workspace";
const inpaVersion = "workspace";

/**
 * Build modes:
 *  - default: full SPA at `/` (probe.bimmerz.app), PWA service worker.
 *  - `--mode embedded`: dongle build served at `/probe/`; no PWA, no sourcemaps. `__EMBEDDED__` is true.
 * The four modules (inpa, ncs, nfs, tune) are lazy chunks mounted by the shell; see src/modules.ts.
 *
 * Build options (environment variables):
 *  - `PROBE_DATA_URL`: bake the BMW data location into the app. The data folder is then always this remote folder
 *    (an HTTP tree described by a `csfs-manifest.json`; see `probe data manifest`) and the header has no data picker. Absolute (`https://host/data`) or
 *    relative to the page (`./data`, `/data`). The embedded build defaults to the dongle's `/data` without it.
 *    Example: `PROBE_DATA_URL=https://files.example/bmw pnpm build`.
 */
export default defineConfig(({ mode }) => {
  const isEmbedded = mode === "embedded";
  return {
    base: isEmbedded ? "/probe/" : "/",
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __EDIABASX_VERSION__: JSON.stringify(ediabasVersion),
      __INPAX_VERSION__: JSON.stringify(inpaVersion),
      __EMBEDDED__: JSON.stringify(isEmbedded),
      __DATA_URL__: JSON.stringify(process.env.PROBE_DATA_URL ?? ""),
    },
    plugins: [
      tailwindcss(),
      svelte(),
      isEmbedded && {
        name: "probe-embedded-manifest",
        apply: "build" as const,
        generateBundle(): void {
          this.emitFile({
            type: "asset",
            fileName: "manifest.json",
            source:
              JSON.stringify(
                {
                  name: "PROBE",
                  description: "BMW diagnostics, coding, flashing and tuning in the browser",
                  version: pkg.version,
                  icon: "icon.svg",
                  requires: ["kline"],
                },
                null,
                2,
              ) + "\n",
          });
        },
      },
      !isEmbedded &&
        VitePWA({
          registerType: "autoUpdate",
          includeAssets: ["icon.svg", "favicon.ico", "apple-touch-icon-180x180.png"],
          manifest: {
            name: "PROBE",
            short_name: "PROBE",
            description: "BMW diagnostics (INPA), coding (NCS), flashing (NFS) and tuning in the browser.",
            theme_color: "#0b1a3a",
            background_color: "#071226",
            display: "standalone",
            start_url: "/",
            scope: "/",
            icons: [
              { src: "pwa-64x64.png", sizes: "64x64", type: "image/png" },
              { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
              { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
              { src: "maskable-icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
              { src: "icon.svg", sizes: "any", type: "image/svg+xml" },
            ],
          },
          workbox: {
            // Precache everything the app shows, so it runs fully offline once installed: the default glob
            // (js, css, html) leaves out the chassis blueprints (webp) and the fonts (woff2).
            globPatterns: ["**/*.{js,css,html,webp,woff2}"],
            maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
            navigateFallback: "/index.html",
          },
        }),
    ],
    server: { port: 5180 },
    optimizeDeps: {
      include: [
        "@emdzej/probe-logger",
        "@emdzej/probe-ediabas",
        "@emdzej/probe-ediabas-interface-base",
        "@emdzej/probe-ediabas-interface-serial",
        "@emdzej/probe-ediabas-interfaces/client",
        "@emdzej/probe-inpa-core",
        "@emdzej/probe-inpa-parser",
        "@emdzej/probe-inpa-interpreter",
        "@emdzej/probe-inpa-dispatcher",
        "@emdzej/probe-inpa-interfaces",
        "@emdzej/probe-inpa-ui-provider-core",
        "@emdzej/probe-inpa-providers",
        "@emdzej/probe-inpa-ediabasx-provider",
        "@emdzej/probe-inpa-ini-parser",
        "@emdzej/probe-ncs-daten",
        "@emdzej/probe-ncs-text-tables",
        "@emdzej/probe-ncs-chassis",
        "@emdzej/probe-ncs-function-list",
        "@emdzej/probe-ncs-options",
        "@emdzej/probe-ncs-trace",
        "@emdzej/probe-ncs-cabd",
        "@emdzej/probe-ncs-ecu-select",
        "@emdzej/probe-ncs-fa-asw",
        "@emdzej/probe-ncs-identity",
        "@emdzej/probe-ncs-inpax-cabi-provider",
        "@emdzej/probe-ncs-pfl",
        "@emdzej/probe-ncs-predicate",
        "@emdzej/probe-ncs-translations",
        "@emdzej/probe-nfs-data-files",
        "@emdzej/probe-nfs-flash-data",
        "@emdzej/probe-nfs-resolver",
        "@emdzej/probe-nfs-runtime",
        "@emdzej/probe-nfs-flash",
        "@emdzej/probe-nfs-fsc",
        "@emdzej/probe-nfs-directmode",
        "@emdzej/probe-nfs-mss5x",
        "@emdzej/probe-tune-xdf-parser",
      ],
      // Source-only packages (.svelte / .svelte.ts): esbuild pre-bundling cannot run the svelte preprocessor.
      exclude: ["@emdzej/bimmerz-ui", "@emdzej/forma-svelte", "@emdzej/probe-inpa-web-provider"],
    },
    build: {
      outDir: isEmbedded ? "dist-embedded" : "dist",
      sourcemap: !isEmbedded,
      commonjsOptions: { include: [/node_modules/, /packages\//], transformMixedEsModules: true },
      rollupOptions: isEmbedded ? { external: ["virtual:pwa-register"] } : undefined,
    },
  };
});
