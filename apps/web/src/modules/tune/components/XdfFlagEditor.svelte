<script lang="ts">
  import type { XdfFlag, XdfDefinition } from "@emdzej/probe-tune-xdf-parser";
  import { resolveEmbedded, readFlag, applyFlag } from "@emdzej/probe-tune-xdf-parser";
  import { app, writeByte, isByteChanged } from "../lib/state.svelte";
  import { hex } from "../lib/format";

  interface Props {
    item: XdfFlag;
    xdf: XdfDefinition;
  }
  let { item, xdf }: Props = $props();

  const spec = $derived(resolveEmbedded(item.embed, xdf.header.baseOffset, xdf.header.defaults));
  const value = $derived.by(() => {
    void app.binaryRev; // refresh on byte mutations
    return app.binary ? readFlag(app.binary, spec.address, item.mask) : null;
  });
  const modified = $derived.by(() => {
    void app.binaryRev;
    return isByteChanged(spec.address);
  });

  function toggle(): void {
    if (!app.binary || value === null) return;
    const current = app.binary[spec.address];
    writeByte(spec.address, applyFlag(current, item.mask, !value));
  }
</script>

<div class="space-y-3">
  <div class="space-y-1 text-xs text-faint">
    <p>
      <span class="font-hex">0x{hex(spec.address, 6)}</span>
      <span class="ml-2">mask <span class="font-hex">0x{hex(item.mask, 2)}</span></span>
    </p>
  </div>
  {#if modified}
    <div
      class="inline-flex items-center gap-1.5 rounded-sm border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-300"
      title="Byte at this address differs from the file as loaded"
    >
      <span class="h-1.5 w-1.5 rounded-full bg-amber-400"></span>
      modified since load
    </div>
  {/if}
  <button
    type="button"
    class="flex items-center gap-3 rounded-sm border p-3 transition hover:border-primary-hi disabled:opacity-50 {modified ? 'border-amber-500 bg-amber-500/5' : 'border-line bg-sunk'}"
    onclick={toggle}
    disabled={!app.binary || value === null}
  >
    <span
      class="inline-flex h-4 w-4 items-center justify-center rounded-xs border"
      class:border-primary-hi={value}
      class:bg-primary={value}
      class:border-line={!value}
      class:bg-page={!value}
    >
      {#if value}
        <span class="text-xs font-bold text-black">✓</span>
      {/if}
    </span>
    <span class="text-sm text-ink">
      {value === null ? "—" : value ? "Enabled" : "Disabled"}
    </span>
  </button>
</div>
