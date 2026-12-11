<script lang="ts">
  /**
   * Diagnose tab: the INPA script screen only. Data, cable and settings come from the shell header; the IPS editor
   * is a Utility (EditorApp.svelte).
   */
  import { useEmbeddedAutoConnect } from "@emdzej/bimmerz-ui";
  import { getLogger } from "@emdzej/probe-logger";
  import { app } from "./lib/state.svelte";
  import { connection, connect, disconnect } from "./lib/connection.svelte";
  import { isDarkTheme, settings } from "./lib/settings.svelte";
  import ScriptSearch from "./components/ScriptSearch.svelte";
  import { isEmbedded } from "./lib/embedded";
  import { followDataSource } from "../../shared/data-source.svelte";
  import { openSettings } from "../../shared/settings.svelte";
  import { mountInpaInstall, clearInpaInstall } from "./lib/install-mount";
  import NoData from "../../shared/NoData.svelte";
  import MissingDataToast from "../../shared/MissingDataToast.svelte";
  import { setLibTheme, classicInpaTheme, darkInpaTheme } from "@emdzej/probe-inpa-web-provider";
  import IpoSidebar from "./components/IpoSidebar.svelte";
  import IpoRunner from "./components/IpoRunner.svelte";

  /* Dongle build: connect once the install is mounted (connect() goes through the shell's cable). */
  const autoConnectLog = getLogger("inpax.autoconnect");
  useEmbeddedAutoConnect({
    isEmbedded,
    connect,
    disconnect,
    isReady: () => app.install !== null,
    isConnected: () => connection.phase === "connected",
    log: (msg: string, level?: "info" | "warn" | "error") => autoConnectLog[level ?? "info"](msg),
  });

  app.tab = "run";

  $effect(() => {
    followDataSource("inpa", mountInpaInstall, clearInpaInstall, (m) => (app.error = m));
  });

  /* Components that still ask for "Settings" open the shell's pane. */
  $effect(() => {
    if (app.showSettings) {
      app.showSettings = false;
      openSettings();
    }
  });

  /* Startup-script mode: STARTUS.IPO runs whenever nothing else does (first start and after every exit). */
  const startus = $derived(app.ipoFiles.find((e) => /^startus\.ipo$/i.test(e.name)) ?? null);
  $effect(() => {
    if (settings.launchMode === "startup" && !app.selectedIpo && startus) app.selectedIpo = startus;
  });

  $effect(() => {
    setLibTheme(isDarkTheme() ? darkInpaTheme : classicInpaTheme);
  });
</script>

<div class="flex h-full flex-col bg-page text-ink">
  {#if app.view === "browse" && (app.install || app.config.mode === "client")}
    {#if app.error}
      <div
        role="alert"
        class="flex items-start gap-3 border-b border-rule bg-red-50 px-4 py-2 text-sm text-red-900 dark:bg-red-950/60 dark:text-red-100"
      >
        <span class="mt-0.5 flex-1 break-words">{app.error}</span>
        <button
          type="button"
          class="rounded-sm px-2 py-0.5 text-xs text-red-900/70 hover:bg-red-100 dark:text-red-100/70 dark:hover:bg-red-900/40"
          aria-label="Dismiss error"
          onclick={() => (app.error = null)}>✕</button
        >
      </div>
    {/if}
    <div class="flex flex-1 overflow-hidden">
      {#if settings.launchMode === "list"}
        <IpoSidebar />
        <IpoRunner />
      {:else if app.selectedIpo}
        <IpoRunner />
      {:else if settings.launchMode === "search"}
        <ScriptSearch />
      {:else}
        <p class="m-auto text-sm text-faint">
          {app.ipoFiles.length ? "No STARTUS.IPO in this install." : "No scripts in this install."} Pick another start screen in
          <button class="text-primary-hi hover:underline" onclick={() => openSettings("diagnose")}>Settings → Diagnose</button>.
        </p>
      {/if}
    </div>
  {:else}
    <NoData title="Diagnose" needs="INPA reads its scripts from EC-APPS/INPA (SGDAT, CFGDAT) and the SGBDs from EDIABAS/Ecu." error={app.error}>
      {#snippet extra()}
        <p class="text-sm text-faint">
          Just writing scripts? <a href="#/ips-editor" class="text-primary-hi hover:underline">Open the INPA script editor</a> (Utilities).
        </p>
      {/snippet}
    </NoData>
  {/if}
  {#if app.install}
    <MissingDataToast
      module="Diagnose"
      items={[
        { label: "EC-APPS/INPA/CFGDAT", present: !!app.install.cfgdat, role: "script menus, STARTUS.IPO" },
        { label: "EC-APPS/INPA/SGDAT", present: !!app.install.sgdat, role: "ECU scripts (.IPO)" },
        ...(app.config.mode === "embedded" ? [{ label: "EDIABAS/Ecu", present: !!app.install.ecu, role: "SGBD files" }] : []),
      ]}
    />
  {/if}
</div>
