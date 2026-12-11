/**
 * Public surface of `@emdzej/probe-ediabas-web-ui` — Svelte 5 source-only
 * components shared across the ediabasx-family web apps (ediabasx-web,
 * inpax-web, ncsx-web). The consumer's Vite + svelte plugin compiles
 * these — pre-compiling locks the output to a specific Svelte version
 * and breaks tree-shaking + HMR.
 *
 * Theming: components use forma's Tailwind CSS 4 tokens (`bg-surface`,
 * `text-muted`, `border-line`, …) from `@emdzej/forma-css/css/tailwind.css`.
 * The consumer must import it and `@source` this package; otherwise the
 * classes resolve to nothing and the components render unstyled.
 */

export { default as ConnectButton } from "./ConnectButton.svelte";
export { default as ConnectConfigPanel } from "./ConnectConfigPanel.svelte";
export { default as InterfaceConfigPanel } from "./InterfaceConfigPanel.svelte";
export { default as ModeConfigPanel } from "./ModeConfigPanel.svelte";
export { default as ServerConfigPanel } from "./ServerConfigPanel.svelte";

export type {
  AppMode,
  ClientConnectionMethod,
  ConnectionPhase,
  GatewayConfig,
  InterfaceConfig,
  InterfaceType,
  ModeConfig,
  SerialConfig,
  SerialInitMode,
  SerialProtocol,
} from "./types.js";
