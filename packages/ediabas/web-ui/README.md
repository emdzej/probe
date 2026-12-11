# @emdzej/probe-ediabas-web-ui

Shared Svelte 5 components for the EdiabasX-family web apps — `ediabasx-web`, and (planned) `inpax-web`, `ncsx-web`. Source-only: the consumer's Vite + svelte-plugin compiles them.

Currently ships:

- **`ConnectButton`** — presentational connect/disconnect button. Takes `phase` (`idle` / `connecting` / `connected` / `error` / `disconnected`), an idle/connected/error tooltip, and `onconnect` / `ondisconnect` callbacks. No runtime imports — the consumer wires its own state.
- **`ConnectConfigPanel`** — client-mode connection method picker (Direct / Bimmerz Connect). Direct shows `<ServerConfigPanel>` (server URL input). Bimmerz Connect shows Session ID + Token text inputs. Binds to `config: ModeConfig`, `connectSessionId: string | null`, `connectToken: string | null`.
- **`InterfaceConfigPanel`** — the interface `<select>` + per-interface fieldsets. Three transports surfaced with BMW-familiar labels: *Web Serial — K+DCAN cable (local)*, *J2534 — Tactrix OpenPort 2.0*, *Gateway — remote ediabasx host*. Two-way binds to a config object satisfying `InterfaceConfig`. `available={["webserial", "j2534"]}` lets a consumer hide options it can't drive. The Web Serial fieldset includes a note pointing users at the Gateway path when they hit FTDI-latency issues the browser can't fix.
- **`ModeConfigPanel`** — embedded / client mode selector. Binds to `config: ModeConfig`.
- **`ServerConfigPanel`** — server URL input for direct WebSocket connections. Binds to `config: ModeConfig`.
- **Shared types** — `AppMode`, `ClientConnectionMethod`, `InterfaceConfig`, `InterfaceType`, `ModeConfig`, `SerialConfig`, `GatewayConfig`, `ConnectionPhase`. Each app's `WebConfig` typically extends `InterfaceConfig` with its own app-specific fields (logging, install handle, …).

## Install

```bash
pnpm add @emdzej/probe-ediabas-web-ui @emdzej/forma-css
```

## Use

```svelte
<script lang="ts">
  import {
    ConnectButton,
    InterfaceConfigPanel,
    type InterfaceConfig,
  } from '@emdzej/probe-ediabas-web-ui';

  let config = $state<InterfaceConfig>({ interface: 'webserial', serial: {} });
</script>

<InterfaceConfigPanel bind:config />

<ConnectButton
  phase={runtime.phase}
  message={runtime.message}
  onconnect={connect}
  ondisconnect={disconnect}
/>
```

## Tailwind setup (REQUIRED)

The components use [forma](https://forma.emdzej.pl)'s Tailwind CSS 4 tokens (`bg-surface`, `text-muted`,
`border-line`, …). Tailwind only generates the classes it sees, and this package lives outside the consumer's
`src/`, so the consumer's stylesheet must import forma and name this package as a source:

```css
/* app.css (consumer) */
@import "tailwindcss";
@import "@emdzej/forma-css/css/forma.css" layer(components);
@import "@emdzej/forma-css/css/tailwind.css";

@source "../node_modules/@emdzej/probe-ediabas-web-ui/src";
/* ...or in this monorepo: @source "../../../packages/ediabas/web-ui/src"; */
```

Without the `@source` line the components render with no colour.

## Theming

Dark mode follows forma: `data-theme="dark"` / `"light"` on `<html>`, or the system's setting when it's absent.
The app's colour is forma's `--primary`, set by the consumer after `forma.css`.

## Peer deps

- `svelte ^5.60.2`
- `@emdzej/forma-css ^0.2.2` (with Tailwind CSS 4 in the consumer)
