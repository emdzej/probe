<script lang="ts" generics="T extends string | number">
  /** A small segmented control (the header's module switch, Settings tabs): one of a few options. */
  let {
    value = $bindable(),
    options,
    disabled = false,
    label,
  }: {
    value: T;
    options: Array<{ value: T; label: string; disabled?: boolean; title?: string }>;
    disabled?: boolean;
    /** Accessible name of the group. */
    label: string;
  } = $props();
</script>

<div class="inline-flex gap-0.5 rounded-lg bg-elevated p-0.5" role="radiogroup" aria-label={label}>
  {#each options as o (o.value)}
    {@const on = o.value === value}
    <button
      type="button"
      role="radio"
      aria-checked={on}
      title={o.title}
      disabled={disabled || o.disabled}
      class="rounded-md px-2.5 py-1 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 {on
        ? 'bg-surface text-foreground shadow-card'
        : 'text-muted hover:text-foreground'}"
      onclick={() => (value = o.value)}>{o.label}</button
    >
  {/each}
</div>
