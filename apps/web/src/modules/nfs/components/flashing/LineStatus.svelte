<script lang="ts" module>
  import { cable } from "../../../../shared/cable.svelte";
  import { rawLineProblem } from "../../../../shared/broker";

  /** Why the header's connection cannot lend a raw K-line right now, or null when it can (reactive). */
  export function lineProblem(): string | null {
    void cable.status; // re-evaluate whenever the header cable changes
    return rawLineProblem();
  }
</script>

<script lang="ts">
  /**
   * The K-line these raw tools use is the header's cable: no Connect button of their own. The line is borrowed on the
   * first action (EDIABAS pauses) and handed back when the view is left.
   */
  let { tool }: { tool: string } = $props();
  const problem = $derived(lineProblem());
  const status = $derived(cable.status);
</script>

<div
  class="flex items-center gap-3 rounded-xl border px-4 py-2.5 text-[13px] {problem
    ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200'
    : 'border-divider bg-surface text-muted shadow-card'}"
>
  <span
    class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg {problem
      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
      : 'bg-accent/10 text-accent'}"
    aria-hidden="true"
  >
    <!-- plug -->
    <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5" />
    </svg>
  </span>
  <p class="min-w-0 flex-1">
    {#if cable.lentTo === tool && status.kind === "connected"}
      <span class="font-medium text-foreground">{status.portInfo}</span> is lent to {tool}; EDIABAS is paused.
    {:else if problem}
      {problem}
    {:else if status.kind === "connected"}
      Uses the header cable, <span class="font-medium text-foreground">{status.portInfo}</span>. EDIABAS pauses on the
      first action and resumes when you leave this page.
    {:else}
      Uses the dongle's K-line. EDIABAS pauses on the first action and resumes when you leave this page.
    {/if}
  </p>
  {#if cable.lentTo === tool}
    <span class="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">in use</span>
  {/if}
</div>
