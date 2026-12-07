<script lang="ts">
  /** Second row of Tune's toolbar island in the Structured view: the loaded XDF, with Replace and Close. */
  import { app, loadXdf } from "../lib/state.svelte";

  let importing = $state(false);

  async function pickXdf(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    // Reset the input so picking the same file again re-fires onchange.
    input.value = "";
    if (!file) return;
    importing = true;
    try {
      loadXdf(await file.text(), file.name);
    } finally {
      importing = false;
    }
  }

  function unload(): void {
    app.xdf = null;
    app.xdfFilename = "";
    app.xdfError = null;
    app.selectedItemId = null;
    app.highlightRange = null;
  }
</script>

{#if app.xdf}
  <div class="flex min-w-0 items-center gap-3 border-t border-divider px-3 py-1.5 text-[13px]">
    <span class="rounded-md bg-elevated px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-faint">XDF</span>
    <span class="truncate font-medium text-foreground">{app.xdf.header.deftitle || "XDF"}</span>
    <span class="hidden truncate font-hex text-xs text-faint lg:inline" title={app.xdfFilename}>{app.xdfFilename}</span>
    <span class="shrink-0 text-xs text-faint">v{app.xdf.header.fileversion} · {app.xdf.items.length} items</span>
    <span class="flex-1"></span>
    <label
      class="shrink-0 cursor-pointer rounded-lg px-2.5 py-1 text-xs text-muted transition hover:bg-elevated hover:text-foreground"
    >
      Replace…
      <input type="file" accept=".xdf,.xml" class="hidden" onchange={pickXdf} disabled={importing} />
    </label>
    <button
      class="shrink-0 rounded-lg px-2.5 py-1 text-xs text-muted transition hover:bg-elevated hover:text-foreground"
      onclick={unload}>Close</button
    >
  </div>
{/if}
