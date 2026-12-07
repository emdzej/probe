<script lang="ts">
  /** Shown by a module while there is no usable data: the source is chosen in the shell header, never here. */
  import { dataSource } from "./data-source.svelte";
  import { isDataPreset } from "./embedded";

  let { title, needs, error = null, extra }: { title: string; needs: string; error?: string | null; extra?: import("svelte").Snippet } =
    $props();
</script>

<div class="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
  <h1 class="text-3xl font-bold text-accent">{title}</h1>
  {#if dataSource.busy}
    <p class="text-sm text-faint">{dataSource.busy}</p>
  {:else if dataSource.root}
    <p class="text-sm text-faint">Reading {dataSource.label}…</p>
  {:else if dataSource.pending}
    <p class="text-sm text-muted">Click <strong>Allow “{dataSource.pending.name}”</strong> in the top bar to reopen the data folder.</p>
  {:else if isDataPreset}
    <p class="text-sm text-muted">The data folder this build points to could not be loaded{dataSource.error ? "" : " yet"}.</p>
  {:else}
    <p class="text-sm text-muted">Choose the data folder (local or remote) in the top bar.</p>
  {/if}
  <p class="max-w-md text-xs text-faint">{needs}</p>
  {#if error}
    <div class="max-w-md rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-600/40 dark:bg-red-950/40 dark:text-red-300">
      {error}
    </div>
  {/if}
  {@render extra?.()}
</div>
