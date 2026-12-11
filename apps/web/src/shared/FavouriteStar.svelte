<script lang="ts">
  /**
   * Star toggle placed over a tile (the tile's `li` must be `relative group`). Hidden until the tile is hovered or
   * focused; always shown when set, and always on touch screens (no hover there).
   */
  let { on, name, toggle }: { on: boolean; name: string; toggle: () => void } = $props();
</script>

<button
  type="button"
  class="absolute right-2 top-2 rounded-sm p-1 leading-none transition focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 {on
    ? 'text-primary-hi opacity-100'
    : 'text-faint opacity-0 hover:text-primary-hi'}"
  aria-pressed={on}
  aria-label={on ? `Remove ${name} from favourites` : `Add ${name} to favourites`}
  title={on ? "Remove from favourites" : "Add to favourites"}
  onclick={toggle}
>
  <svg viewBox="0 0 24 24" class="h-4 w-4" fill={on ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />
  </svg>
</button>
