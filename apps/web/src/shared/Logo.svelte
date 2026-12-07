<script lang="ts">
  /** The PROBE mark: an ECU chip outline with a scope trace inside. Flat, drawn in `currentColor`. */
  let { class: cls = "h-6 w-6", title = "PROBE" }: { class?: string; title?: string } = $props();
</script>

<svg viewBox="0 0 64 64" class={cls} fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"
  stroke-linejoin="round" role="img" aria-label={title}>
  <rect x="14" y="14" width="36" height="36" rx="5" />
  <path d="M24 8v6M32 8v6M40 8v6M24 50v6M32 50v6M40 50v6M8 24h6M8 32h6M8 40h6M50 24h6M50 32h6M50 40h6" />
  <path d="M19 33H24.5L27 29L30 38L33.5 21.5L37 43L39.5 33H45" />
</svg>
