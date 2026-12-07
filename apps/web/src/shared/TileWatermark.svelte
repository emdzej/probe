<script lang="ts">
  /**
   * Faint outline drawing in a tile's bottom-right corner, like the home screen's blueprints. The parent must be
   * `relative overflow-hidden`; tile text should sit above it (`relative`). The drawing is white-on-black and used
   * as a luminance mask over a theme-coloured layer, so one file works in light and dark.
   */
  let { src }: { src: string | null } = $props();
</script>

{#if src}
  <span
    aria-hidden="true"
    class="wm pointer-events-none absolute -bottom-1 -right-3 aspect-[2000/848] w-[78%] bg-accent/35 transition-colors group-hover:bg-accent/55 dark:bg-accent/40 dark:group-hover:bg-accent/60"
    style="--wm: url({src})"
  ></span>
{/if}

<style>
  .wm {
    mask-image: var(--wm);
    mask-mode: luminance;
    mask-size: contain;
    mask-repeat: no-repeat;
    mask-position: right bottom;
  }
</style>
