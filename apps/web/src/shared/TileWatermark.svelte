<script lang="ts">
  /**
   * Faint outline drawing in a tile's bottom-right corner, like the home screen's blueprints. The parent must be
   * `relative overflow-hidden`; tile text should sit above it (`relative`). The drawing's lines are its alpha channel; it masks a
   * theme-coloured layer, so one file works in light and dark.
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
  /* The drawings carry their lines in the alpha channel: a plain alpha mask, which Safari supports (it has no
     luminance masks), with the -webkit- forms it still wants. Static, so masking costs nothing per frame. */
  .wm {
    -webkit-mask-image: var(--wm);
    mask-image: var(--wm);
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: right bottom;
    mask-position: right bottom;
  }
</style>
