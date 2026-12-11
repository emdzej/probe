/**
 * Class strings for the plain form controls PROBE still draws itself (dense tables, toolbars) and for floating
 * panels, on forma's tokens. They were in @emdzej/bimmerz-ui; forma's own parts are `Input`, `Select` and `Popover`.
 */

/** A text field or select at full width. */
export const field =
  "w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink placeholder:text-faint transition focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-rose-500";

/** Smaller fields for dense toolbars and tables. */
export const fieldSm =
  "rounded-md border border-line bg-page px-2 py-1 text-xs text-ink placeholder:text-faint transition focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20 disabled:cursor-not-allowed disabled:opacity-50";

/** A floating panel: menus, popovers. */
export const panel = "rounded-xl border border-line bg-surface shadow-lift";
