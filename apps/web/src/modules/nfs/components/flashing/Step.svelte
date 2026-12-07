<script lang="ts">
  /**
   * One step of a raw tool (Identify, Read, Write): numbered title and description on the left, options in the
   * middle, the action button on the right; `result` spans the row below. Steps stack inside one card with dividers.
   */
  import type { Snippet } from "svelte";

  let {
    n,
    title,
    description,
    options,
    action,
    result,
  }: {
    n: number;
    title: string;
    description: string;
    options?: Snippet;
    action: Snippet;
    result?: Snippet;
  } = $props();
</script>

<section class="px-5 py-4">
  <div class="grid items-start gap-x-6 gap-y-3 md:grid-cols-[15rem_minmax(0,1fr)_auto]">
    <div class="flex gap-3">
      <span
        class="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-elevated font-mono text-[11px] font-semibold text-muted"
        >{n}</span
      >
      <div>
        <h3 class="text-[14px] font-semibold text-foreground">{title}</h3>
        <p class="mt-0.5 text-[12px] leading-snug text-faint">{description}</p>
      </div>
    </div>
    <div class="flex min-w-0 flex-col gap-3">
      {#if options}{@render options()}{/if}
    </div>
    <div class="md:pt-0.5">{@render action()}</div>
  </div>
  {#if result}
    <div class="mt-3 md:pl-9">{@render result()}</div>
  {/if}
</section>
