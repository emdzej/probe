/**
 * Back-compat re-export — `ScreenBuffer` now lives in
 * `@emdzej/probe-inpa-ui-provider-core` so the browser-side `WebUIProvider`
 * can reach it without depending on this CLI-flavoured package.
 */

export {
  ScreenBuffer,
  type ScreenCell,
  type ScreenSpan,
} from '@emdzej/probe-inpa-ui-provider-core';
