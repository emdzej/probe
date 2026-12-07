<script lang="ts">
  import { app, loadXdf, findXdfItem } from "../lib/state.svelte";
  import XdfTreePanel from "./XdfTreePanel.svelte";
  import XdfItemEditor from "./XdfItemEditor.svelte";
  import FileDrop from "../../../shared/FileDrop.svelte";

  let importing = $state(false);

  const selected = $derived(findXdfItem(app.selectedItemId));

  async function openXdf(file: File): Promise<void> {
    importing = true;
    try {
      loadXdf(await file.text(), file.name);
    } finally {
      importing = false;
    }
  }
</script>

<div class="flex h-full flex-col gap-3 p-3">

  {#if app.xdfError}
    <div class="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
      Failed to parse <span class="font-hex">{app.xdfFilename}</span>: {app.xdfError}
    </div>
  {/if}

  {#if !app.xdf}
    <div class="flex flex-1 items-center justify-center p-8">
      <div class="w-full max-w-lg space-y-3">
        <FileDrop
          accept=".xdf,.xml"
          label="Drop a TunerPro .xdf definition"
          hint=".xdf"
          disabled={importing}
          onfile={(f) => void openXdf(f)}
        />
        <p class="text-center text-[12px] leading-relaxed text-faint">
          It names the firmware's constants, flags, patches and tables. A definition is independent of the image:
          one usually covers several software versions of the same ECU.
        </p>
      </div>
    </div>
  {:else}
    <div class="flex min-h-0 flex-1 gap-3">
      <aside class="w-72 shrink-0 overflow-hidden rounded-xl border border-divider bg-surface shadow-card">
        <!-- Remount the tree when a different .xdf is loaded so its
             internal state (search box, per-category collapse) resets
             instead of leaking across files. -->
        {#key app.xdfFilename}
          <XdfTreePanel xdf={app.xdf} />
        {/key}
      </aside>
      <section class="min-w-0 flex-1 overflow-auto rounded-xl border border-divider bg-surface shadow-card p-4">
        {#if selected}
          <XdfItemEditor item={selected} xdf={app.xdf} />
        {:else}
          <p class="text-sm text-faint">Select an item on the left.</p>
        {/if}
      </section>
    </div>
  {/if}
</div>
