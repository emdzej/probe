<script lang="ts">
  import { getLogger } from "@emdzej/probe-logger";
  import { useEmbeddedAutoConnect } from "@emdzej/probe-ui";
  import { app } from "./lib/state.svelte";
  import { connection, connect, disconnect } from "./lib/ediabas-session.svelte";
  import { isEmbedded } from "./lib/embedded";
  import { followDataSource } from "../../shared/data-source.svelte";
  import { mountNcsInstall, clearNcsInstall } from "./lib/install-mount";
  import NoData from "../../shared/NoData.svelte";
  import MissingDataToast from "../../shared/MissingDataToast.svelte";
  import { openSettings } from "../../shared/settings.svelte";


  /* Embedded-mode lifecycle — dongle-hosted ncsx auto-connects to the
     same-origin `/rpc/ediabasx` socket once the DATEN install has
     mounted (chassis/module UI needs `app.install` populated to know
     which SG catalogues to offer). Re-enters exponential backoff on
     transient drops. No-op in the browser build so the manual
     Connect button keeps ownership. */
  const autoConnectLog = getLogger("ncsx.autoconnect");
  useEmbeddedAutoConnect({
    isEmbedded,
    connect,
    disconnect,
    isReady: () => app.install !== null,
    isConnected: () => connection.status.kind === "connected",
    log: (msg: string, level?: "info" | "warn" | "error") =>
      autoConnectLog[level ?? "info"](msg),
  });
  import ChassisList from "./components/ChassisList.svelte";
  import ModuleList from "./components/ModuleList.svelte";
  import FunctionTree from "./components/FunctionTree.svelte";
  import ErrorBanner from "./components/ErrorBanner.svelte";
  import IdentityPanel from "./components/IdentityPanel.svelte";
  import FaEditorDialog from "./components/FaEditorDialog.svelte";
  import ZcsEditorDialog from "./components/ZcsEditorDialog.svelte";
  import FgnrEditorDialog from "./components/FgnrEditorDialog.svelte";
  import PatchDialog from "./components/PatchDialog.svelte";



  /* The data source is chosen once in the shell header; NCS derives DATEN and the SGBD folder from it. */
  /* Views that still ask for "Settings" open the shell's pane. */
  $effect(() => {
    if (app.showSettings) {
      app.showSettings = false;
      openSettings();
    }
  });

  $effect(() => {
    followDataSource("ncs", mountNcsInstall, clearNcsInstall, (m) => (app.error = m));
  });

</script>

<div class="flex h-full flex-col bg-base text-foreground">

  <main class="flex-1 overflow-y-auto">
    {#if app.chassis && (app.view === "browse-modules" || app.view === "view-module")}
      <!--
        Identity (VIN / FA / ZCS) stays visible once a chassis is loaded, across both
        the module-list and the per-module FunctionTree views — same source-ECU readback
        regardless of which screen the user is on. Constrained to the same `max-w` as
        the views below so the layout reads as a stacked column rather than a banner.
        Sticky: it stays put while the list scrolls under it (the base-coloured band hides the rows passing
        beneath, the fade softens the edge). Capped at 40vh with its own scroll so an expanded FA can't
        push the list off the screen.
      -->
      <div class="sticky top-0 z-20 bg-base">
        <div class="mx-auto max-h-[40vh] max-w-5xl overflow-y-auto px-6 pb-1 pt-6">
          <IdentityPanel />
        </div>
        <div class="pointer-events-none absolute inset-x-0 top-full h-4 bg-gradient-to-b from-base to-transparent" aria-hidden="true"></div>
      </div>
    {/if}
    {#if app.view === "picker"}
      <NoData title="Code" needs="NCS reads the chassis catalogue from NCSEXPER/DATEN, the SGBDs from EDIABAS/Ecu and the A_*.IPO dispatchers from EC-APPS/INPA/SGDAT." error={app.error} />
    {:else if app.view === "browse-chassis"}
      <ChassisList />
    {:else if app.view === "browse-modules"}
      <ModuleList />
    {:else if app.view === "view-module"}
      <FunctionTree />
    {/if}
  </main>

  <ErrorBanner />
  {#if app.install}
    <MissingDataToast
      module="Code"
      items={[
        { label: "NCSEXPER/DATEN", present: app.install.daten !== null, role: "coding catalogs" },
        { label: "NCSEXPER/PFL", present: app.install.pfl !== null, role: "profiles" },
        { label: "NCSEXPER/SGDAT", present: app.install.ncsSgdat !== null, role: "A_*.ipo dispatchers, BEST scripts" },
        { label: "NCSEXPER/CFGDAT", present: app.install.ncsCfgdat !== null, role: "COAPI config" },
        ...(app.config.mode === "embedded" ? [{ label: "EDIABAS/Ecu", present: app.install.ediabasEcu !== null, role: "SGBD files" }] : []),
      ]}
    />
  {/if}
  <FaEditorDialog />
  <ZcsEditorDialog />
  <FgnrEditorDialog />
  <PatchDialog />
</div>
