/// <reference types="svelte" />
/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare const __APP_VERSION__: string;
declare const __EDIABASX_VERSION__: string;
declare const __INPAX_VERSION__: string;
declare const __EMBEDDED__: boolean;
/** Build-time data location (`PROBE_DATA_URL`); empty = the user picks the data folder. */
declare const __DATA_URL__: string;

interface ImportMetaEnv {
  /** The Support button's ALIAS deployment and product key (unset: no Support button). */
  readonly VITE_ALIAS_URL?: string;
  readonly VITE_ALIAS_KEY?: string;
}
