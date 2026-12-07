<script lang="ts">
  /**
   * Header strip above the F-key bar showing the current menu title.
   *
   * INPA's `setmenutitle "<text>"` writes through `UIProvider.setMenuTitle`
   * into `state.menuTitle`. Most BMW scripts use it for the menu's
   * human-readable label (e.g. "Fehlerspeicher" on the fault-store
   * menu, "Hauptmenü" on the main menu), so it's the natural breadcrumb
   * between the canvas content and the F-key options below it.
   *
   * Hides itself when the title is empty so screens that never call
   * setmenutitle don't get a blank bar.
   */
  import type { UIProvider } from "@emdzej/probe-inpa-ui-provider-core";

  type Props = { ui: UIProvider };
  const { ui }: Props = $props();

  let title = $state("");

  $effect(() => {
    const provider = ui;
    const refresh = () => {
      title = provider.state.menuTitle ?? "";
    };
    refresh();
    return provider.onStateChange(refresh);
  });
</script>

{#if title}
  <div class="bg-surface px-4 pb-0 pt-2 text-[11px] font-semibold uppercase tracking-wider text-faint">
    {title}
  </div>
{/if}
