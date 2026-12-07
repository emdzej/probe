<script lang="ts">
  /**
   * Animated home-screen backdrop: side-elevation blueprints of chassis INPA supports, crossfading in the bottom-right
   * corner. The drawings carry their lines in the alpha channel; each is tinted to the theme colour into a plain
   * image (shared/tint.ts) and the crossfade is two `<img>`s changing opacity. No CSS masks animate: Safari repaints
   * the whole screen on every frame of a masked fade, and Chrome shows the bare layer until a mask decodes. The next
   * drawing is tinted before each switch. Drawings: fal (nano-banana-2.1), no badges.
   * Honours prefers-reduced-motion (shows the first drawing, no cycling).
   */
  import { untrack } from "svelte";
  import { tinted } from "./tint";
  import e31 from "../assets/blueprints/e31.webp";
  import e34 from "../assets/blueprints/e34.webp";
  import e36 from "../assets/blueprints/e36.webp";
  import e38 from "../assets/blueprints/e38.webp";
  import e39 from "../assets/blueprints/e39.webp";
  import e46 from "../assets/blueprints/e46.webp";
  import e53 from "../assets/blueprints/e53.webp";
  import e60 from "../assets/blueprints/e60.webp";
  import e83 from "../assets/blueprints/e83.webp";
  import e85 from "../assets/blueprints/e85.webp";
  import e87 from "../assets/blueprints/e87.webp";
  import e90 from "../assets/blueprints/e90.webp";

  const CARS = [
    { code: "E31", src: e31 },
    { code: "E34", src: e34 },
    { code: "E36", src: e36 },
    { code: "E38", src: e38 },
    { code: "E39", src: e39 },
    { code: "E46", src: e46 },
    { code: "E53", src: e53 },
    { code: "E60", src: e60 },
    { code: "E83", src: e83 },
    { code: "E85", src: e85 },
    { code: "E87", src: e87 },
    { code: "E90", src: e90 },
  ];
  const HOLD_MS = 7000;
  /* Tailwind's sky-800 / sky-400 at the strength the old masked layer had. */
  const LIGHT = "rgba(7, 89, 133, 0.45)";
  const DARK = "rgba(56, 189, 248, 0.5)";
  const FADE = { cx: 0.55, cy: 0.5, inner: 0.55, outer: 1 };

  let index = $state(0);
  let prev = $state<number | null>(null);
  let dark = $state(false);
  /** Tinted image per car index, for the current theme. */
  let urls = $state<Record<number, string>>({});

  const color = $derived(dark ? DARK : LIGHT);
  const next = (i: number) => (i + 1) % CARS.length;

  // Follow the theme (the shell toggles `dark` on <html>).
  $effect(() => {
    const root = document.documentElement;
    const sync = () => (dark = root.classList.contains("dark"));
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  });

  async function ensure(i: number, c: string): Promise<boolean> {
    try {
      const url = await tinted(CARS[i]!.src, { color: c, fade: FADE });
      if (c === color) urls = { ...urls, [i]: url };
      return true;
    } catch {
      return false;
    }
  }

  // (Re)tint what's on screen whenever the theme colour changes, and have the next one ready.
  $effect(() => {
    const c = color; // the only dependency: index is read untracked, or every switch would wipe the images
    untrack(() => {
      urls = {};
      void ensure(index, c);
      void ensure(next(index), c);
    });
  });

  $effect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let stopped = false;
    const t = setInterval(async () => {
      if (document.hidden) return;
      const n = next(index);
      if (!(await ensure(n, color)) || stopped) return;
      prev = index;
      index = n;
      void ensure(next(n), color);
    }, HOLD_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  });
</script>

<div class="pointer-events-none absolute inset-0 select-none" aria-hidden="true">
  {#each CARS as car, i (car.code)}
    {#if urls[i] && (i === index || i === prev)}
      <img
        src={urls[i]}
        alt=""
        class="absolute bottom-[4%] right-[2%] aspect-[2000/848] w-[62%] max-w-5xl transition-[opacity,transform] duration-[2000ms] ease-in-out {i ===
        index
          ? 'scale-100 opacity-100'
          : 'scale-[1.03] opacity-0'}"
      />
    {/if}
  {/each}
  <span class="absolute bottom-4 right-6 font-mono text-xs tracking-[0.3em] text-sky-800/50 dark:text-sky-300/50"
    >{CARS[index].code}</span
  >
</div>
