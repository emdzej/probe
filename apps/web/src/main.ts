// Bundled fonts (OFL-1.1): no CDN, so the dongle build works offline.
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./app.css";
import { mount } from "svelte";
import { initTheme } from "@emdzej/bimmerz-ui";
import Shell from "./Shell.svelte";
import { loadConfig } from "./shared/config";
import { applyLoggerConfig } from "./shared/logger-wiring";

// The saved light / dark / auto choice, before the first paint.
initTheme("probe.web.theme");

// Apply the persisted logging config before any module mounts (one config for the whole app).
applyLoggerConfig(loadConfig().logging);

const target = document.getElementById("app");
if (!target) throw new Error("Missing #app mount point");
mount(Shell, { target });

if (!__EMBEDDED__) {
  void import("virtual:pwa-register").then(({ registerSW }) => {
    registerSW({
      onRegisteredSW(swUrl) {
        console.info(`[pwa] service worker registered at ${swUrl}`);
      },
    });
  });
}
