<script lang="ts">
  import { useEmbeddedAutoConnect } from "@emdzej/bimmerz-ui";
  import { getLogger } from "@emdzej/probe-logger";
  import { app } from "./lib/state.svelte";
  import { connection, connect, disconnect } from "./lib/ediabas-session.svelte";
  import { isEmbedded } from "./lib/embedded";
  import { followDataSource } from "../../shared/data-source.svelte";
  import { mountNfsInstall, clearNfsInstall } from "./lib/install-mount";
  import NoData from "../../shared/NoData.svelte";
  import MissingDataToast from "../../shared/MissingDataToast.svelte";
  import { openSettings } from "../../shared/settings.svelte";

  /* Embedded-mode lifecycle — dongle-hosted nfsx auto-connects the
     OEM scope's IEdiabas session once the install has mounted from
     `${origin}/data`. Only the OEM scope needs this — the Flashing
     scope's directmode / bootmode sessions have their own transport
     open/close flow (against `/rpc/uart/0` when embedded, driven by
     the Connect K-line button on each subview). No-op in the browser
     build. */
  const autoConnectLog = getLogger("nfsx.autoconnect");
  useEmbeddedAutoConnect({
    isEmbedded,
    connect,
    disconnect,
    isReady: () => app.install !== null,
    isConnected: () => connection.status.kind === "connected",
    log: (msg: string, level?: "info" | "warn" | "error") =>
      autoConnectLog[level ?? "info"](msg),
  });

  import ErrorBanner from "./components/shared/ErrorBanner.svelte";

  import BrowseView from "./components/oem/BrowseView.svelte";
  import PlanView from "./components/oem/PlanView.svelte";
  import CheckView from "./components/oem/CheckView.svelte";
  import BackupView from "./components/oem/BackupView.svelte";
  import FlashView from "./components/oem/FlashView.svelte";
  import VerifyView from "./components/oem/VerifyView.svelte";

  import ChecksumView from "./components/flashing/ChecksumView.svelte";
  import TuneView from "./components/flashing/TuneView.svelte";
  import DirectmodeView from "./components/flashing/DirectmodeView.svelte";
  import BootmodeView from "./components/flashing/BootmodeView.svelte";

  /*
   * One sidebar, no nested tabs: the OEM flow's steps (Plan onwards need a picked HWNR) and the standalone tools.
   */
  type Item =
    | { kind: "oem"; id: Exclude<typeof app.oemView, "picker">; label: string; icon: string; needsHwnr?: boolean }
    | { kind: "tool"; id: typeof app.flashingTab; label: string; icon: string };

  /* 24×24 stroke icons (SVG path data). */
  const ICON = {
    browse: "M3 6.5h6l2 2h10V19H3z",
    plan: "M9 3.5h6v3H9z M9 5H6v15.5h12V5h-3 M9 11h6 M9 15h4",
    check: "M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z M8.5 12l2.5 2.5 4.5-4.5",
    backup: "M12 4v11 M7 10l5 5 5-5 M5 20h14",
    flash: "M13 3L5 14h6l-1 7 8-11h-6z",
    verify: "M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14z M21 21l-6-6 M7 10l2 2 4-4",
    checksum: "M5 9h14 M5 15h14 M10 4L8 20 M16 4l-2 16",
    tune: "M3 15.5a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0 M10.7 12.3L20 3 M17 6l2.5 2.5 M14.5 8.5l2 2",
    directmode: "M3.5 5h17v14h-17z M7.5 10l3 2-3 2 M13 15h3.5",
    bootmode: "M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4",
  } as const;
  const groups: Array<{ title: string; items: Item[] }> = [
    {
      title: "OEM flash",
      items: [
        { kind: "oem", id: "browse", icon: ICON.browse, label: "Modules" },
        { kind: "oem", id: "plan", icon: ICON.plan, label: "Plan", needsHwnr: true },
        { kind: "oem", id: "check", icon: ICON.check, label: "Check", needsHwnr: true },
        { kind: "oem", id: "backup", icon: ICON.backup, label: "Backup", needsHwnr: true },
        { kind: "oem", id: "flash", icon: ICON.flash, label: "Flash", needsHwnr: true },
        { kind: "oem", id: "verify", icon: ICON.verify, label: "Verify", needsHwnr: true },
      ],
    },
    {
      title: "BIN files",
      items: [
        { kind: "tool", id: "checksum", icon: ICON.checksum, label: "Checksum" },
        { kind: "tool", id: "tune", icon: ICON.tune, label: "Patches" },
      ],
    },
    {
      title: "Low level",
      items: [
        { kind: "tool", id: "directmode", icon: ICON.directmode, label: "Direct DS2" },
        { kind: "tool", id: "bootmode", icon: ICON.bootmode, label: "Bootmode" },
      ],
    },
  ];

  const isOn = (it: Item): boolean =>
    it.kind === "oem"
      ? app.scope === "oem" && (app.oemView === it.id || (it.id === "browse" && app.oemView === "picker"))
      : app.scope === "flashing" && app.flashingTab === it.id;
  const isDisabled = (it: Item): boolean => it.kind === "oem" && !!it.needsHwnr && !app.selectedHwnr;

  /* Collapsed = icons only; remembered across visits. */
  const COLLAPSE_KEY = "probe.web.flash.sidebarCollapsed";
  let collapsed = $state(localStorage.getItem(COLLAPSE_KEY) === "1");
  function toggleCollapsed(): void {
    collapsed = !collapsed;
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* storage blocked: state just won't persist */
    }
  }

  function pick(it: Item): void {
    app.error = null;
    if (it.kind === "oem") {
      app.scope = "oem";
      app.oemView = app.install ? it.id : "picker";
    } else {
      app.scope = "flashing";
      app.flashingTab = it.id;
    }
  }

  /* The data source is chosen once in the shell header; NFS derives SP-Daten and the SGBD folder from it. */
  $effect(() => {
    if (app.showSettings) {
      app.showSettings = false;
      openSettings();
    }
  });

  $effect(() => {
    followDataSource("nfs", mountNfsInstall, clearNfsInstall, (m) => (app.error = m));
  });

</script>

<div class="flex h-full flex-col bg-base text-foreground">

  <div class="flex min-h-0 flex-1">
    <!-- A floating island like the header: same inset, corners, border and shadow, aligned to its left edge. -->
    <div class="flex shrink-0 py-3 pl-3">
    <nav
      class="flex flex-col overflow-hidden rounded-xl border border-divider bg-surface text-[13px] shadow-card transition-[width] duration-200 {collapsed ? 'w-14' : 'w-52'}"
      aria-label="Flash"
    >
      <div class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 py-3">
        {#each groups as g, gi (g.title)}
          {#if collapsed}
            {#if gi > 0}<hr class="mx-1 my-2 border-divider" />{/if}
          {:else}
            <p class="mb-1.5 mt-5 truncate px-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint first:mt-1">{g.title}</p>
          {/if}
          <ul>
            {#each g.items as it (it.id)}
              {@const on = isOn(it)}
              {@const disabled = isDisabled(it)}
              <li>
                <button
                  type="button"
                  class="relative flex w-full items-center gap-2.5 rounded-lg py-2 text-left font-medium transition disabled:cursor-not-allowed disabled:opacity-40 {collapsed
                    ? 'justify-center px-0'
                    : 'px-2.5'} {on ? 'bg-accent/10 font-medium text-accent' : 'text-muted hover:bg-elevated hover:text-foreground'}"
                  aria-current={on ? "page" : undefined}
                  aria-label={collapsed ? it.label : undefined}
                  {disabled}
                  title={disabled ? `${it.label}: pick an HWNR in Modules first` : collapsed ? it.label : undefined}
                  onclick={() => pick(it)}
                >
                  {#if on && !collapsed}<span class="absolute left-0 bottom-2 top-2 w-[3px] rounded-r bg-accent" aria-hidden="true"></span>{/if}
                  <svg viewBox="0 0 24 24" class="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={it.icon} /></svg>
                  {#if !collapsed}
                    <span class="min-w-0 truncate">{it.label}{#if it.kind === "oem" && it.id === "plan" && app.selectedHwnr}<span class="ml-1 font-mono text-xs text-faint">{app.selectedHwnr}</span>{/if}</span>
                  {/if}
                </button>
              </li>
            {/each}
          </ul>
        {/each}
      </div>
      <button
        type="button"
        class="flex items-center gap-2.5 border-t border-divider py-2.5 text-faint transition hover:bg-elevated/60 hover:text-foreground {collapsed ? 'justify-center' : 'px-4'}"
        aria-expanded={!collapsed}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        onclick={toggleCollapsed}
      >
        <svg viewBox="0 0 24 24" class="h-[18px] w-[18px] shrink-0 transition-transform {collapsed ? 'rotate-180' : ''}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4v16 M18 7l-5 5 5 5 M13 12h-5" /></svg>
        {#if !collapsed}<span class="text-xs">Collapse</span>{/if}
      </button>
    </nav>
    </div>

  <main class="min-w-0 flex-1 overflow-y-auto">
    {#if app.scope === "oem"}
      {#if app.oemView === "picker"}
        <NoData title="Flash" needs="NFS reads SP-Daten from a chassis folder (data/gdaten/HWNR.DA2, e.g. E46_v74) and the SGBDs from EDIABAS/Ecu. The BIN-file and low-level tools work without it." error={app.error} />
      {:else if app.oemView === "browse"}
        <BrowseView />
      {:else if app.oemView === "plan"}
        <PlanView />
      {:else if app.oemView === "check"}
        <CheckView />
      {:else if app.oemView === "backup"}
        <BackupView />
      {:else if app.oemView === "flash"}
        <FlashView />
      {:else if app.oemView === "verify"}
        <VerifyView />
      {/if}
    {:else}
      {#if app.flashingTab === "checksum"}
        <ChecksumView />
      {:else if app.flashingTab === "tune"}
        <TuneView />
      {:else if app.flashingTab === "directmode"}
        <DirectmodeView />
      {:else if app.flashingTab === "bootmode"}
        <BootmodeView />
      {/if}
    {/if}
  </main>
  </div>

  <ErrorBanner />
  {#if app.install}
    <MissingDataToast
      module="Flash"
      items={[
        { label: "SP-Daten drop", present: app.install.spDaten !== null, role: "a folder with data/gdaten/HWNR.DA2, e.g. E46_v74" },
        ...(app.config.mode === "embedded" ? [{ label: "EDIABAS/Ecu", present: app.install.ediabasEcu !== null, role: "SGBD files" }] : []),
      ]}
    />
  {/if}
</div>
