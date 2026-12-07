<script lang="ts">
  import { loadBinary, app } from "../lib/state.svelte";
  import FileDrop from "../../../shared/FileDrop.svelte";

  let error = $state<string | null>(null);

  async function ingest(file: File): Promise<void> {
    error = null;
    try {
      loadBinary(new Uint8Array(await file.arrayBuffer()), file.name);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<div class="mx-auto flex h-full max-w-2xl flex-col justify-center px-8 py-10">
  <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Tune</p>
  <h1 class="mt-1 text-2xl font-semibold tracking-tight text-foreground">Load ECU firmware</h1>
  <p class="mt-1.5 text-[13px] text-muted">Everything stays in your browser: no upload, no server.</p>
  <div class="mt-6">
    <FileDrop large label="Drop a firmware image" hint="any binary" name={app.filename} onfile={(f) => void ingest(f)} />
  </div>
  {#if error}
    <p class="mt-3 text-[13px] text-red-600 dark:text-red-400">{error}</p>
  {/if}
</div>
