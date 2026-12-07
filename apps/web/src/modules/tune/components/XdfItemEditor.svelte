<script lang="ts">
  import { Button } from "@emdzej/bimmerz-ui";
  import type { XdfItem, XdfDefinition } from "@emdzej/probe-tune-xdf-parser";
  import XdfConstantEditor from "./XdfConstantEditor.svelte";
  import XdfFlagEditor from "./XdfFlagEditor.svelte";
  import XdfPatchEditor from "./XdfPatchEditor.svelte";
  import XdfTableEditor from "./XdfTableEditor.svelte";
  import { app, setCursor } from "../lib/state.svelte";
  import { hex } from "../lib/format";

  interface Props {
    item: XdfItem;
    xdf: XdfDefinition;
  }
  let { item, xdf }: Props = $props();

  function jumpToBytes(): void {
    if (!app.highlightRange) return;
    setCursor(app.highlightRange.start);
    app.view = "raw";
  }
</script>

<header class="space-y-1">
  <div class="flex items-baseline gap-3">
    <h2 class="flex-1 text-lg font-semibold text-foreground">{item.title || "(untitled)"}</h2>
    {#if app.highlightRange && app.binary}
      <Button size="sm"
        type="button"
       
        onclick={jumpToBytes}
        title="Switch to RAW and jump cursor to this item"
      >Jump 0x{hex(app.highlightRange.start, 6)} →</Button>
    {/if}
  </div>
  {#if item.description}
    <p class="whitespace-pre-line text-sm text-muted">{item.description}</p>
  {/if}
</header>

<div class="mt-4">
  {#if item.kind === "constant"}
    <XdfConstantEditor {item} {xdf} />
  {:else if item.kind === "flag"}
    <XdfFlagEditor {item} {xdf} />
  {:else if item.kind === "patch"}
    <XdfPatchEditor {item} />
  {:else if item.kind === "table"}
    <XdfTableEditor {item} {xdf} />
  {/if}
</div>
