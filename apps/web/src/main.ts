import "./app.css";
import { mount } from "svelte";
import Shell from "./Shell.svelte";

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
