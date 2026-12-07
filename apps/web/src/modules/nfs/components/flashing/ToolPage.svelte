<script lang="ts">
  /**
   * Frame shared by the raw K-line tools (Direct DS2, Bootmode): eyebrow + title + one-line description, a slot on
   * the right for tool-wide options, then the body. Same header shape as Modules.
   */
  import type { Snippet } from "svelte";

  let {
    eyebrow,
    title,
    description,
    aside,
    children,
  }: { eyebrow: string; title: string; description: string; aside?: Snippet; children: Snippet } = $props();
</script>

<div class="mx-auto max-w-4xl px-8 py-7">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div class="min-w-0">
      <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">{eyebrow}</p>
      <h2 class="mt-1 text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
      <p class="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-muted">{description}</p>
    </div>
    {#if aside}<div class="flex shrink-0 items-center gap-3">{@render aside()}</div>{/if}
  </div>
  <div class="mt-6 space-y-4">
    {@render children()}
  </div>
</div>
