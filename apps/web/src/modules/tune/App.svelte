<script lang="ts">
  import { Button, Dialog } from "@emdzej/bimmerz-ui";
  import { app, loadBinary } from "./lib/state.svelte";
  import { pendingForTune, takeForTune, type HandoffImage } from "../../shared/image-handoff.svelte";
  import FlashDialog from "./components/FlashDialog.svelte";
  import FilePicker from "./components/FilePicker.svelte";
  import RawEditor from "./components/RawEditor.svelte";
  import StructuredEditor from "./components/StructuredEditor.svelte";
  import SaveButton from "./components/SaveButton.svelte";
  import XdfBar from "./components/XdfBar.svelte";


  let flashOpen = $state(false);

  /* An image handed over from Flash (a read): load it, or ask first if it would throw away unsaved edits. */
  let incoming = $state<HandoffImage | null>(null);
  let replaceOpen = $state(false);
  $effect(() => {
    if (!pendingForTune()) return;
    const img = takeForTune();
    if (!img) return;
    if (app.binary && app.dirty) {
      incoming = img;
      replaceOpen = true;
    } else {
      loadBinary(img.bytes, img.name);
    }
  });
  function replace(): void {
    if (incoming) loadBinary(incoming.bytes, incoming.name);
    incoming = null;
    replaceOpen = false;
  }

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
      <Button size="sm" onclick={() => (flashOpen = true)} title="Write this image to an ECU or module in Flash">
        Flash…
      </Button>
      <Button size="sm"
        onclick={() => setView("picker")}
        title="Load a different binary"
      >
        Open…
      </Button>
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

<FlashDialog bind:open={flashOpen} />

<Dialog
  bind:open={replaceOpen}
  title="Replace the image in Tune?"
  description="{app.filename} has changes you haven't saved."
>
  <p class="text-muted">
    Opening <span class="font-hex text-foreground">{incoming?.name}</span> from {incoming?.origin ?? "Flash"} replaces it,
    and the changes are lost. Save first to keep them.
  </p>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => { incoming = null; replaceOpen = false; }}>Keep the current image</Button>
    <Button variant="danger" onclick={replace}>Replace</Button>
  {/snippet}
</Dialog>
