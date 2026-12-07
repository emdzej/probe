/** Class strings shared by the raw K-line tool views (Direct DS2, Bootmode). */
const BASE =
  "inline-flex min-w-[8.5rem] items-center justify-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px] font-medium shadow-card transition disabled:cursor-not-allowed disabled:opacity-45";
/** Read / probe: neutral. */
export const BTN = `${BASE} border border-divider bg-surface text-foreground hover:border-accent/50 hover:text-accent`;
/** Write: the one action that changes the ECU. */
export const BTN_DANGER = `${BASE} bg-red-600 text-white hover:bg-red-700 disabled:hover:bg-red-600`;
export const SELECT =
  "rounded-lg border border-divider bg-surface px-2.5 py-1.5 text-[13px] text-foreground shadow-card disabled:opacity-50";
/** A row of step options. */
export const OPTS = "flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-muted";
