<script lang="ts">
  import { app } from "./lib/state.svelte";
  import FilePicker from "./components/FilePicker.svelte";
  import RawEditor from "./components/RawEditor.svelte";
  import StructuredEditor from "./components/StructuredEditor.svelte";
  import SaveButton from "./components/SaveButton.svelte";
  import XdfBar from "./components/XdfBar.svelte";


  function setView(v: typeof app.view): void {
    app.view = v;
  }

  function tabClass(active: boolean): string {
    const base = "rounded-md px-3 py-1 text-[13px] font-medium transition";
    return active ? `${base} bg-surface text-foreground shadow-card` : `${base} text-muted hover:text-foreground`;
  }
</script>

<div class="flex h-full flex-col bg-base text-foreground">
  {#if app.binary}
  <!-- One island: the binary on top, the XDF below it in the Structured view. -->
  <div class="mx-3 mt-3 overflow-hidden rounded-xl border border-divider bg-surface shadow-card">
  <header class="flex items-center gap-3 px-3 py-2 text-sm">

    {#if app.binary}
      <nav class="flex items-center gap-0.5 rounded-lg bg-elevated p-0.5">
        <button class={tabClass(app.view === "raw")} onclick={() => setView("raw")}>
          RAW
        </button>
        <button
          class={tabClass(app.view === "structured")}
          onclick={() => setView("structured")}
        >
          Structured
        </button>
      </nav>

      <span class="ml-4 truncate font-hex text-xs text-muted" title={app.filename}>
        {app.filename}
        <span class="ml-1 text-faint">({app.binary.length.toLocaleString()} bytes)</span>
        {#if app.dirty}<span class="ml-1 text-accent">●</span>{/if}
      </span>
    {/if}

    <span class="flex-1"></span>

    {#if app.binary}
      <SaveButton />
      <button
        class="rounded-lg border border-divider bg-surface px-2.5 py-1 text-xs text-muted shadow-card transition hover:border-accent/50 hover:text-foreground"
        onclick={() => setView("picker")}
        title="Load a different binary"
      >
        Open…
      </button>
    {/if}
  </header>
  {#if app.view === "structured"}<XdfBar />{/if}
  </div>
  {/if}

  <main class="flex-1 min-h-0 overflow-hidden">
    {#if app.view === "picker" || !app.binary}
      <FilePicker />
    {:else if app.view === "raw"}
      <RawEditor />
    {:else if app.view === "structured"}
      <StructuredEditor />
    {/if}
  </main>
</div>
