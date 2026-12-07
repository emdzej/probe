<script lang="ts">
  /**
   * Utilities → INPA script editor. Shares INPA's state (install for `#include` lookups, the compiled-script handoff),
   * so "Run" here selects the script and switches to the Diagnose tab.
   */
  import { app } from "./lib/state.svelte";
  import { followDataSource } from "../../shared/data-source.svelte";
  import { openSettings } from "../../shared/settings.svelte";
  import { mountInpaInstall } from "./lib/install-mount";
  import IpsEditorView from "./components/editor/IpsEditorView.svelte";

  app.tab = "editor";

  // The editor works without an install; when one is chosen, `#include` resolves against it.
  $effect(() => {
    followDataSource(
      "inpa",
      mountInpaInstall,
      () => {
        app.install = null;
      },
      (m) => (app.error = m),
    );
  });

  $effect(() => {
    if (app.showSettings) {
      app.showSettings = false;
      openSettings();
    }
  });
</script>

<div class="flex h-full flex-col bg-base text-foreground">
  <div class="flex flex-1 overflow-hidden">
    <IpsEditorView />
  </div>
</div>
