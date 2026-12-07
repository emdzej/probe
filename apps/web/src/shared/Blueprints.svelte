<script lang="ts">
  /**
   * Animated home-screen backdrop: side-elevation blueprints of chassis INPA supports, crossfading in the bottom-right
   * corner. Each drawing is white-on-black and used as a luminance mask over a theme-coloured layer, so one file
   * reads dark-on-light in light mode and glowing-on-navy in dark mode. Drawings: fal (nano-banana-2.1), no badges.
   * Honours prefers-reduced-motion (shows the first drawing, no cycling).
   */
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

  let index = $state(0);

  $effect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => (index = (index + 1) % CARS.length), HOLD_MS);
    return () => clearInterval(t);
  });
</script>

<div class="pointer-events-none absolute inset-0 select-none" aria-hidden="true">
  {#each CARS as car, i (car.code)}
    <div
      class="bp absolute bottom-[4%] right-[2%] aspect-[2000/848] w-[62%] max-w-5xl bg-sky-800/30 transition-[opacity,transform] duration-[2000ms] ease-in-out dark:bg-sky-400/40 {i ===
      index
        ? 'scale-100 opacity-100'
        : 'scale-[1.03] opacity-0'}"
      style="--bp: url({car.src})"
    ></div>
  {/each}
  <span class="absolute bottom-4 right-6 font-mono text-xs tracking-[0.3em] text-sky-800/50 dark:text-sky-300/50"
    >{CARS[index].code}</span
  >
</div>

<style>
  .bp {
    mask-image: var(--bp), radial-gradient(ellipse at 70% 60%, black 40%, transparent 78%);
    mask-mode: luminance, alpha;
    mask-composite: intersect;
    mask-size: contain, 100% 100%;
    mask-repeat: no-repeat;
    mask-position: center;
  }
</style>
