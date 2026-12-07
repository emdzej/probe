<script lang="ts">
  /**
   * Full-area splash while a module chunk loads. Only for slow loads: it appears after DELAY ms, and once visible it
   * stays at least MIN_VISIBLE ms and fades out, so a fast load shows nothing and a slow one never flickers.
   */
  import { fade } from "svelte/transition";
  import { Blueprints } from "@emdzej/bimmerz-ui/blueprints";

  let { loading, label }: { loading: boolean; label: string } = $props();

  const DELAY = 300;
  const MIN_VISIBLE = 600;

  let visible = $state(false);
  let shownAt = 0;

  $effect(() => {
    if (loading) {
      const t = setTimeout(() => {
        visible = true;
        shownAt = performance.now();
      }, DELAY);
      return () => clearTimeout(t);
    }
    if (!visible) return;
    const t = setTimeout(() => (visible = false), Math.max(0, MIN_VISIBLE - (performance.now() - shownAt)));
    return () => clearTimeout(t);
  });
</script>

{#if visible}
  <div
    class="absolute inset-0 z-30 flex flex-col items-center justify-center gap-6 overflow-hidden bg-slate-50 dark:bg-[#071226]"
    role="status"
    aria-live="polite"
    out:fade={{ duration: 250 }}
  >
    <Blueprints />
    <svg viewBox="0 0 64 64" class="relative h-24 w-24 text-sky-600 dark:text-sky-400" fill="none" stroke="currentColor"
      stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <g class="ring">
        <rect x="14" y="14" width="36" height="36" rx="5" />
        <path d="M24 8v6M32 8v6M40 8v6M24 50v6M32 50v6M40 50v6M8 24h6M8 32h6M8 40h6M50 24h6M50 32h6M50 40h6" />
      </g>
      <path d="M19 33H24.5L27 29L30 38L33.5 21.5L37 43L39.5 33H45" pathLength="100" class="trace" />
    </svg>
    <p class="relative text-lg font-extralight tracking-[0.3em] text-slate-600 dark:text-white/80">
      {label.toUpperCase()}
    </p>
  </div>
{/if}

<style>
  /* The chip breathes while a signal sweeps across its scope trace. */
  .trace {
    stroke-dasharray: 30 70;
    animation: sweep 1.4s linear infinite;
  }
  .ring {
    transform-origin: 32px 32px;
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes sweep {
    from { stroke-dashoffset: 100; }
    to { stroke-dashoffset: 0; }
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.45; transform: scale(0.96); }
    50% { opacity: 1; transform: scale(1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .trace, .ring { animation: none; stroke-dasharray: none; }
  }
</style>
