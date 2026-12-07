<script lang="ts">
  /** Progress of the running operation (stage, message, bar) and the last error, one card for both. */
  let {
    progress,
    error,
    busy,
  }: {
    progress: { stage: string; message: string; fraction?: number } | null;
    error: string | null;
    busy: boolean;
  } = $props();

  const pct = $derived(progress?.fraction !== undefined ? Math.round(progress.fraction * 100) : null);
</script>

{#if progress || error}
  <div
    class="rounded-xl border px-4 py-3 shadow-card {error && !busy
      ? 'border-red-300 bg-red-50 dark:border-red-500/30 dark:bg-red-950/30'
      : 'border-divider bg-surface'}"
    role="status"
    aria-live="polite"
  >
    {#if progress}
      <div class="flex items-center gap-2.5 text-[13px]">
        {#if busy}
          <span class="h-2 w-2 shrink-0 animate-pulse rounded-full bg-accent" aria-hidden="true"></span>
        {/if}
        <span class="rounded-md bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted"
          >{progress.stage}</span
        >
        <span class="min-w-0 flex-1 truncate text-foreground">{progress.message}</span>
        {#if pct !== null}<span class="font-mono text-[12px] tabular-nums text-muted">{pct}%</span>{/if}
      </div>
      {#if pct !== null}
        <div class="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
          <div class="h-full rounded-full bg-accent transition-[width] duration-300" style="width: {pct}%"></div>
        </div>
      {/if}
    {/if}
    {#if error}
      <p class="text-[13px] text-red-800 dark:text-red-300 {progress ? 'mt-2.5' : ''}">{error}</p>
    {/if}
  </div>
{/if}
