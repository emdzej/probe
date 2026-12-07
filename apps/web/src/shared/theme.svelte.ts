/**
 * App-wide theme: light, dark or auto (follows the OS). The shell header owns the switch; it puts the `dark` class
 * on <html>, which every module's Tailwind `dark:` styles key off. `isDark()` is reactive (OS changes included).
 */
export type ThemeChoice = "light" | "dark" | "system";

const KEY = "probe.web.theme";

function initial(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    /* no storage */
  }
  return "system";
}

const mq = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

export const theme = $state<{ choice: ThemeChoice; systemDark: boolean }>({
  choice: initial(),
  systemDark: mq?.matches ?? false,
});

mq?.addEventListener("change", (e) => {
  theme.systemDark = e.matches;
  apply();
});

export function isDark(): boolean {
  return theme.choice === "dark" || (theme.choice === "system" && theme.systemDark);
}

function apply(): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", isDark());
}

export function setTheme(choice: ThemeChoice): void {
  theme.choice = choice;
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* no storage */
  }
  apply();
}

/** light → dark → auto → light (the header button). */
export function cycleTheme(): void {
  const order: ThemeChoice[] = ["light", "dark", "system"];
  setTheme(order[(order.indexOf(theme.choice) + 1) % order.length]);
}

apply();
