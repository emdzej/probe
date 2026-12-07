<script lang="ts">
  /**
   * The one file picker of the app: a dashed drop zone that also opens the browser's picker on click (or Enter /
   * Space). Once a file is chosen it collapses to a chip with the name, size, Replace and Clear. Drops are checked
   * against `accept` (extensions only) so a wrong file says so here instead of failing later.
   *
   * The caller owns the file: it gets it through `onfile` and passes back what to show (`name`, `size`), so views
   * that keep only a parsed buffer work as well as views that keep the File.
   */
  let {
    accept = "",
    name = null,
    size = null,
    label = "Drop a file here",
    hint = "",
    large = false,
    disabled = false,
    onfile,
    onclear,
  }: {
    /** `.bin,.ori`: extensions the picker offers and drops must match; empty takes anything. */
    accept?: string;
    /** The chosen file's name; when set the zone shows it instead of the prompt. */
    name?: string | null;
    size?: number | null;
    label?: string;
    /** One short line under the prompt, e.g. the expected size. */
    hint?: string;
    /** Page-sized zone for a view's empty state. */
    large?: boolean;
    disabled?: boolean;
    onfile: (file: File) => void;
    /** Shows a Clear button on the chip when given. */
    onclear?: () => void;
  } = $props();

  let input: HTMLInputElement;
  let over = $state(false);
  let error = $state<string | null>(null);
  /* dragenter/dragleave fire for every child; count them so the highlight doesn't flicker. */
  let depth = 0;

  const extensions = $derived(
    accept
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.startsWith(".")),
  );

  function take(file: File | undefined): void {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (extensions.length > 0 && !extensions.some((e) => lower.endsWith(e))) {
      error = `${file.name} is not a ${extensions.join(" / ")} file`;
      return;
    }
    error = null;
    onfile(file);
  }

  function browse(): void {
    if (!disabled) input.click();
  }

  function onChange(): void {
    take(input.files?.[0]);
    input.value = ""; // picking the same file again still fires change
  }

  function onDrop(e: DragEvent): void {
    e.preventDefault();
    depth = 0;
    over = false;
    if (!disabled) take(e.dataTransfer?.files?.[0]);
  }

  function formatSize(n: number): string {
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n % (1024 * 1024) === 0 ? 0 : 1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(n % 1024 === 0 ? 0 : 1)} KB`;
    return `${n} B`;
  }
</script>

<input bind:this={input} type="file" {accept} class="hidden" onchange={onChange} tabindex="-1" />

<div
  role="button"
  tabindex={disabled ? -1 : 0}
  aria-label={name ? `${name}: click or drop to replace` : label}
  aria-disabled={disabled}
  class="group relative flex w-full items-center rounded-xl border transition {large
    ? 'min-h-[14rem] flex-col justify-center gap-3 p-10 text-center'
    : 'gap-3 px-3 py-2.5'} {disabled
    ? 'cursor-not-allowed border-dashed border-divider opacity-50'
    : over
      ? 'cursor-copy border-dashed border-accent bg-accent/5 ring-4 ring-accent/10'
      : name
        ? 'cursor-pointer border-divider bg-surface hover:border-accent/50'
        : 'cursor-pointer border-dashed border-rule bg-surface hover:border-accent/60 hover:bg-accent/[0.03]'}"
  onclick={browse}
  onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), browse())}
  ondragenter={(e) => {
    e.preventDefault();
    depth++;
    over = true;
  }}
  ondragover={(e) => e.preventDefault()}
  ondragleave={() => {
    if (--depth <= 0) {
      depth = 0;
      over = false;
    }
  }}
  ondrop={onDrop}
>
  {#if name && !large}
    <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
      <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" />
      </svg>
    </span>
    <span class="min-w-0 flex-1 text-left">
      <span class="block truncate font-mono text-[13px] text-foreground">{name}</span>
      {#if size != null}<span class="block text-[11px] text-faint">{formatSize(size)} · {size.toLocaleString()} bytes</span>{/if}
    </span>
    <span class="shrink-0 text-[12px] text-muted group-hover:text-accent">{over ? "Drop to replace" : "Replace"}</span>
    {#if onclear}
      <button
        type="button"
        class="shrink-0 rounded-md p-1 text-faint transition hover:bg-elevated hover:text-foreground"
        aria-label="Clear file"
        title="Clear"
        onclick={(e) => {
          e.stopPropagation();
          error = null;
          onclear();
        }}
      >
        <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    {/if}
  {:else}
    <span
      class="flex shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent transition group-hover:bg-accent/15 {large
        ? 'h-14 w-14'
        : 'h-9 w-9'}"
    >
      <svg viewBox="0 0 24 24" class={large ? "h-7 w-7" : "h-[18px] w-[18px]"} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
      </svg>
    </span>
    <span class={large ? "" : "min-w-0 flex-1 text-left"}>
      <span class="block {large ? 'text-lg font-semibold text-foreground' : 'text-[13px] font-medium text-foreground'}">
        {over ? "Drop it" : label}
      </span>
      <span class="block text-[12px] text-muted {large ? 'mt-1' : ''}">
        or <span class="font-medium text-accent underline-offset-2 group-hover:underline">browse</span>{#if hint}&nbsp;· {hint}{/if}
      </span>
    </span>
    {#if large && name}
      <span class="text-[11px] text-faint">Last loaded: <span class="font-mono">{name}</span></span>
    {/if}
  {/if}
</div>
{#if error}
  <p class="mt-1.5 text-[12px] text-red-600 dark:text-red-400">{error}</p>
{/if}
