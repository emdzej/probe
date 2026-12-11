<script lang="ts">
  import { fieldSm } from "../../../shared/field";
  import { app, setCursor } from "../lib/state.svelte";
  import { parseOffsetInput } from "../lib/format";

  let raw = $state("");
  let error = $state<string | null>(null);

  function submit(ev: Event): void {
    ev.preventDefault();
    const parsed = parseOffsetInput(raw);
    if (parsed === null) {
      error = "Enter a decimal or hex (0x…) offset";
      return;
    }
    if (!app.binary || parsed >= app.binary.length) {
      error = `Out of range (max 0x${(app.binary?.length ?? 1) - 1})`;
      return;
    }
    error = null;
    setCursor(parsed);
  }
</script>

<form onsubmit={submit} class="flex items-center gap-2">
  <label class="text-xs text-muted" for="goto">Go to</label>
  <input
    id="goto"
    type="text"
    bind:value={raw}
    placeholder="0x… or decimal"
    class="{fieldSm} w-32 font-hex"
  />
  <button
    type="submit"
    class="rounded-sm bg-sunk px-2 py-1 text-xs text-ink transition hover:bg-primary hover:text-black"
  >
    Jump
  </button>
  {#if error}
    <span class="text-xs text-red-500">{error}</span>
  {/if}
</form>
