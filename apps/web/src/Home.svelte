<script lang="ts">
  /**
   * The PROBE start screen, a fixed (non-scrolling) page: the name big and centred. Each letter reveals what it
   * stands for on hover (or focus / tap) and links to its module. Behind it, blueprints of supported chassis
   * crossfade in the bottom-right corner (shared/Blueprints.svelte).
   */
  import Blueprints from "./shared/Blueprints.svelte";

  const LETTERS: Array<{ letter: string; rest: string; job: string; module?: string }> = [
    { letter: "P", rest: "rogramming", job: "Flash ECUs from SP-Daten, in bootmode or directmode", module: "nfs" },
    { letter: "R", rest: "ecoding", job: "Code modules: FA, FSW/PSW, TRC and MAN", module: "ncs" },
    { letter: "O", rest: "ptimization", job: "Browse and edit maps with XDF definitions", module: "tune" },
    { letter: "B", rest: "us diagnostics", job: "Run INPA scripts and EDIABAS jobs over K-line and D-CAN", module: "inpa" },
    { letter: "E", rest: "valuation", job: "Test against emulated ECUs (coming)" },
  ];

  let active = $state<number | null>(null);
</script>

<div class="relative flex h-full flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#071226] dark:text-slate-100">
  <Blueprints />

  <main class="relative flex flex-1 flex-col items-center justify-center gap-8 px-6">
    <h1 class="sr-only">PROBE</h1>
    <nav class="flex select-none" aria-label="What PROBE stands for" onmouseleave={() => (active = null)}>
      {#each LETTERS as l, i (l.letter)}
        <a
          href={l.module ? `#/${l.module}` : undefined}
          class="px-1 text-[clamp(4rem,14vw,11rem)] font-extralight leading-none [font-family:ui-sans-serif,system-ui,-apple-system,sans-serif] tracking-[0.08em] transition-colors duration-200 md:px-3 {active ===
          i
            ? 'text-sky-500 dark:text-sky-400'
            : 'text-slate-600 dark:text-white'}"
          aria-label={`${l.letter}${l.rest}: ${l.job}`}
          onmouseenter={() => (active = i)}
          onfocus={() => (active = i)}
          onblur={() => (active = null)}>{l.letter}</a
        >
      {/each}
    </nav>

    <!-- Fixed-height slot so the wordmark doesn't jump while the explanation appears. -->
    <div class="flex h-24 flex-col items-center text-center" aria-live="polite">
      {#if active !== null}
        {@const l = LETTERS[active]}
        <p class="text-2xl font-semibold">
          <span class="text-sky-500 dark:text-sky-400">{l.letter}</span><span class="text-slate-600 dark:text-slate-100">{l.rest}</span>
        </p>
        <p class="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">{l.job}</p>
      {:else}
        <p class="max-w-lg text-base text-slate-500 dark:text-slate-400">
          BMW diagnostics, coding, flashing and tuning in the browser.
        </p>
      {/if}
    </div>
  </main>

  <!-- NOTICE.md's attribution stays visible. The AGPL-3.0 §13 source offer is the header's GitHub link (every screen). -->
  <footer class="relative flex flex-wrap gap-x-4 gap-y-1 px-8 py-4 text-xs text-slate-500">
    <span>Designed and built in Poland by <a class="underline hover:text-slate-300" href="https://emdzej.pl">Michał Jaskólski</a></span>
    <span>
      Free software under the <a class="underline hover:text-slate-300" href="https://www.gnu.org/licenses/agpl-3.0.html">AGPL-3.0</a>
    </span>
  </footer>
</div>
