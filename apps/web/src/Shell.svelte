<script lang="ts">
  import { mount, unmount } from "svelte";
  import { MODULES, UTILITIES, UTILITY_LINK_GROUPS, moduleFromHash, type ModuleDef } from "./modules";
  import { openSettings, settingsUi, sharedConfig } from "./shared/settings.svelte";
  import { currentLane, onLaneChange, type LaneInfo } from "./shared/broker";
  import { cable, cancelConnectToken, setCableData, submitConnectToken } from "./shared/cable.svelte";
  import {
    chooseDataFolder,
    dataSource,
    forgetDataSource,
    grantSavedFolder,
    importDataBundle,
    isFileSystemAccessSupported,
    isOpfsSupported,
    mountRemoteData,
    restoreDataSource,
  } from "./shared/data-source.svelte";
  import { loadRemoteInstallUrl } from "./shared/install-registry";
  import { isDataPreset } from "./shared/embedded";
  import Home from "./Home.svelte";
  import Logo from "./shared/Logo.svelte";
  import ModuleLoader from "./shared/ModuleLoader.svelte";
  import CableStatus from "./shared/CableStatus.svelte";
  import Support from "./shared/Support.svelte";
  import { theme, cycleTheme } from "./shared/theme.svelte";

  let host = $state<HTMLDivElement>();
  let current = $state<ModuleDef | undefined>(moduleFromHash(location.hash));
  let loading = $state(false);
  let failure = $state<string | undefined>();
  let mounted: Record<string, unknown> | undefined;
  let token = 0;
  let lane = $state<LaneInfo | undefined>(currentLane());

  let dataMenu = $state(false);
  let utilitiesMenu = $state(false);
  /** The Settings pane is a lazy chunk (connection panels + every library's log categories). */
  let settingsPane = $state<Promise<typeof import("./shared/SettingsPane.svelte")> | null>(null);
  $effect(() => {
    if (settingsUi.open && !settingsPane) settingsPane = import("./shared/SettingsPane.svelte");
  });
  const cableSummary = $derived.by(() => {
    const c = sharedConfig;
    if (c.mode === "client") return c.connectionMethod === "connect" ? "Bimmerz Connect relay" : `Server ${c.serverUrl ?? ""}`;
    if (c.interface === "webserial") return `Web Serial @ ${c.serial?.baudRate ?? 115200}`;
    if (c.interface === "j2534") return "J2534 (OpenPort 2.0)";
    return `Gateway ${c.gateway?.url ?? ""}`;
  });
  let remoteUrl = $state(loadRemoteInstallUrl() ?? "");
  let zipInput = $state<HTMLInputElement>();
  let importNote = $state<string | null>(null);
  let tokenBlob = $state("");
  let tokenError = $state<string | null>(null);

  const status = $derived(cable.status);
  const dataLabel = $derived.by(() => {
    if (dataSource.busy) return dataSource.busy;
    if (dataSource.pending) return `Allow “${dataSource.pending.name}”`;
    if (!dataSource.root) return "Choose data";
    const prefix = { folder: "Folder", remote: "Remote", bundled: "Bundle", preset: "Data" }[dataSource.kind ?? "folder"];
    return `${prefix}: ${dataSource.label}`;
  });

  $effect(() => {
    void restoreDataSource();
    return onLaneChange((l) => (lane = l));
  });

  // The cable reads SGBDs from the shared data folder.
  $effect(() => {
    void setCableData(dataSource.root);
  });

  async function onDataButton() {
    if (isDataPreset) return;
    if (dataSource.pending) {
      await grantSavedFolder();
      return;
    }
    dataMenu = !dataMenu;
  }

  async function pickFolder() {
    dataMenu = false;
    await chooseDataFolder();
  }

  async function submitRemote(e: Event) {
    e.preventDefault();
    await mountRemoteData(remoteUrl);
    if (!dataSource.error) dataMenu = false;
  }

  async function onZip(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    dataMenu = false;
    const failures = await importDataBundle(file);
    importNote = failures.length ? `${failures.length} file(s) in the bundle could not be written` : null;
  }

  async function forget() {
    dataMenu = false;
    await forgetDataSource();
  }

  async function onConnect() {
    await cable.connect();
  }

  async function onToken(e: Event) {
    e.preventDefault();
    tokenError = await submitConnectToken(tokenBlob);
    if (!tokenError) tokenBlob = "";
  }

  function onHash() {
    utilitiesMenu = false;
    dataMenu = false;
    current = moduleFromHash(location.hash);
  }

  $effect(() => {
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  });

  // Mount the selected module into `host`; unmount the previous one first (each module owns its own state).
  $effect(() => {
    const target = host;
    const def = current;
    if (!target) return;
    const mine = ++token;
    if (mounted) {
      void unmount(mounted);
      mounted = undefined;
    }
    target.replaceChildren();
    failure = undefined;
    if (!def) return;
    loading = true;
    def.load().then(
      (m) => {
        if (mine !== token) return;
        loading = false;
        target.className = `h-full mod-${def.id}`;
        mounted = mount(m.default, { target }) as Record<string, unknown>;
        document.title = `PROBE · ${def.label}`;
      },
      (e: unknown) => {
        if (mine !== token) return;
        loading = false;
        failure = e instanceof Error ? e.message : String(e);
      },
    );
    return () => {
      token++;
    };
  });
</script>

<div class="flex h-full flex-col">
  <!-- Floating header card: brand, module switch, then cable / data / utilities on the right. -->
  <div class="shrink-0 px-3 pt-3">
  <nav class="relative flex h-12 items-center gap-3 rounded-xl border border-divider bg-surface px-3 text-[13px] shadow-card">
    <a href="#/" class="flex items-center gap-2 text-foreground" title="Home">
      <Logo class="h-6 w-6 text-sky-500" title="" />
      <span class="text-[15px] font-bold tracking-[0.2em]">PROBE</span>
    </a>
    <a
      href="https://github.com/emdzej/probe/releases/tag/{__APP_VERSION__}"
      target="_blank"
      rel="noopener noreferrer"
      class="rounded-md bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-faint transition hover:text-foreground"
      title="Release notes on GitHub">{__APP_VERSION__}</a
    >
    <a
      href="https://github.com/emdzej/probe"
      target="_blank"
      rel="noopener noreferrer"
      class="text-faint transition hover:text-foreground"
      title="Source code on GitHub"
      aria-label="PROBE source code on GitHub"
    >
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">
        <path
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
        />
      </svg>
    </a>

    <!-- Module switch (segmented). -->
    <div class="ml-2 flex items-center gap-0.5 rounded-lg bg-elevated p-0.5 font-medium">
      {#each MODULES as m (m.id)}
        <a
          href={`#/${m.id}`}
          title={m.about}
          aria-current={current?.id === m.id ? "page" : undefined}
          class="rounded-md px-3 py-1 transition {current?.id === m.id
            ? 'bg-surface text-foreground shadow-card'
            : 'text-muted hover:text-foreground'}">{m.label}</a
        >
      {/each}
    </div>

    <span class="ml-auto flex items-center gap-2">
      <!-- Cable: the one connection of the app. Modules never open their own; they inherit this one. The settings
           (interface, mode, server) live in the Settings pane and are read at connect time. -->
      <CableStatus {lane} onConnect={() => void onConnect()} summary={cableSummary} />

      <!-- Data: the one install folder / remote folder every module reads. -->
      <button
        class="flex max-w-72 items-center gap-2 rounded-lg border border-divider px-2.5 py-1.5 transition hover:border-rule disabled:cursor-default disabled:hover:border-divider {dataSource.root
          ? 'text-muted hover:text-foreground'
          : 'text-accent'}"
        title={isDataPreset ? "Data location set when this build was made" : "The BMW data folder used by every module"}
        disabled={isDataPreset}
        onclick={onDataButton}
      >
        <svg viewBox="0 0 24 24" class="h-4 w-4 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"
          ><path d="M3 6.5h6l2 2h10V19H3z" /></svg
        >
        <span class="truncate">{dataLabel}</span>
      </button>

      <div class="relative">
        <button
          class="grid h-8 w-8 place-items-center rounded-lg transition hover:bg-elevated {UTILITIES.some((t) => t.id === current?.id)
            ? 'bg-elevated text-foreground'
            : 'text-muted hover:text-foreground'}"
          title="Utilities: IPS editor and other tools"
          aria-label="Utilities"
          aria-haspopup="menu"
          aria-expanded={utilitiesMenu}
          onclick={() => (utilitiesMenu = !utilitiesMenu)}
        >
          <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
            ><path d="M3.5 8.5h17v10.5h-17z M8.5 8.5V6a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v2.5 M3.5 13h17 M10.5 12v2 M13.5 12v2" /></svg
          >
        </button>
        {#if utilitiesMenu}
          <div class="absolute right-0 top-full z-40 mt-2 flex w-72 flex-col rounded-xl border border-divider bg-surface p-1 shadow-lift" role="menu">
            {#each UTILITIES as t (t.id)}
              <a
                role="menuitem"
                href={`#/${t.id}`}
                class="rounded-lg px-3 py-2 hover:bg-elevated"
                onclick={() => (utilitiesMenu = false)}
                ><span class="block font-medium text-foreground">{t.label}</span><span class="block text-xs text-faint">{t.about}</span></a
              >
            {/each}
            {#each UTILITY_LINK_GROUPS as g (g.title)}
            <div class="mx-2 my-1 border-t border-divider"></div>
            <p class="px-3 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">{g.title}</p>
            {#each g.links as l (l.href)}
              <a
                role="menuitem"
                href={l.href}
                target="_blank"
                rel="noopener noreferrer"
                class="group flex items-start gap-2 rounded-lg px-3 py-2 hover:bg-elevated"
                onclick={() => (utilitiesMenu = false)}
              >
                <span class="min-w-0 flex-1"
                  ><span class="block font-medium text-foreground">{l.label}</span><span class="block text-xs text-faint">{l.about}</span></span
                >
                <!-- external-link arrow -->
                <svg viewBox="0 0 24 24" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint group-hover:text-foreground" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
                  ><path d="M7 17 17 7M9 7h8v8" /></svg
                >
              </a>
            {/each}
            {/each}
          </div>
        {/if}
      </div>
      <button
        class="grid h-8 w-8 place-items-center rounded-lg text-muted transition hover:bg-elevated hover:text-foreground"
        title="Settings: connection, logging, Diagnose and data (one set for every module)"
        aria-label="Settings"
        onclick={() => openSettings()}
      >
        <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
          ><circle cx="12" cy="12" r="3" /><path
            d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
          /></svg
        >
      </button>
      <button
        class="grid h-8 w-8 place-items-center rounded-lg text-muted transition hover:bg-elevated hover:text-foreground"
        title="Theme: {theme.choice === 'system' ? 'auto (follows the system)' : theme.choice}. Click to change."
        aria-label="Theme: {theme.choice}"
        onclick={cycleTheme}
      >
        <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          {#if theme.choice === "light"}
            <circle cx="12" cy="12" r="4" /><path d="M12 2.5v2 M12 19.5v2 M2.5 12h2 M19.5 12h2 M5.3 5.3l1.4 1.4 M17.3 17.3l1.4 1.4 M5.3 18.7l1.4-1.4 M17.3 6.7l1.4-1.4" />
          {:else if theme.choice === "dark"}
            <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />
          {:else}
            <circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
          {/if}
        </svg>
      </button>
      <!-- Last: Support (ALIAS), only with VITE_ALIAS_URL / VITE_ALIAS_KEY at build time. The label is the module's ticket label. -->
      <Support
        where={current?.label ?? "Start"}
        area={current ? (({ inpa: "diagnose", ncs: "code", nfs: "flash", tune: "tune" } as Record<string, string>)[current.id] ?? "utilities") : ""}
      />
    </span>

    {#if dataMenu}
      <div
        class="absolute right-0 top-full z-40 mt-2 flex w-96 flex-col gap-3 rounded-xl border border-divider bg-surface p-4 text-[13px] shadow-lift"
      >
        <p class="text-faint">
          One data folder for INPA, NCS and NFS: the root that holds <code>EDIABAS/</code> and <code>EC-APPS/</code>.
        </p>
        <button
          class="rounded-lg border border-divider px-3 py-2 text-left font-medium hover:bg-elevated disabled:opacity-50"
          disabled={!isFileSystemAccessSupported()}
          title={isFileSystemAccessSupported() ? "" : "Needs Chrome / Edge / Opera"}
          onclick={pickFolder}>Choose local folder…</button
        >
        <form class="flex gap-2" onsubmit={submitRemote}>
          <input
            type="url"
            class="min-w-0 flex-1 rounded-lg border border-divider bg-base px-3 py-2 text-foreground placeholder:text-faint focus:border-accent/60 focus:outline-none focus:ring-4 focus:ring-accent/10"
            placeholder="http://host:port/ (remote folder)"
            bind:value={remoteUrl}
            required
          />
          <button type="submit" class="rounded-lg bg-foreground px-3 py-2 font-medium text-surface hover:opacity-90">Use remote</button>
        </form>
        {#if isOpfsSupported()}
          <button class="rounded-lg border border-divider px-3 py-2 text-left font-medium hover:bg-elevated" onclick={() => zipInput?.click()}
            >Import bundle zip…</button
          >
        {/if}
        {#if dataSource.root}
          <button class="self-start text-faint hover:text-foreground hover:underline" onclick={forget}
            >Forget {dataSource.kind === "bundled" ? "and delete the imported bundle" : "this source"}</button
          >
        {/if}
      </div>
    {/if}
    <input bind:this={zipInput} type="file" accept=".zip,application/zip" class="hidden" onchange={onZip} />

    {#if cable.needsToken}
      <form
        class="absolute right-0 top-full z-40 mt-2 flex w-96 flex-col gap-2 rounded-xl border border-divider bg-surface p-4 text-[13px] shadow-lift"
        onsubmit={onToken}
      >
        <span class="text-muted">Bimmerz Connect: paste the <code>sessionId.token</code> the server printed.</span>
        <input
          class="rounded border border-divider bg-base px-2 py-1 font-mono text-foreground focus:border-accent focus:outline-none"
          bind:value={tokenBlob}
          required
        />
        {#if tokenError}<span class="text-red-500">{tokenError}</span>{/if}
        <div class="flex justify-end gap-2">
          <button type="button" class="px-2 py-1 text-faint hover:text-foreground" onclick={cancelConnectToken}>Cancel</button>
          <button type="submit" class="rounded border border-divider px-2 py-1 text-accent hover:bg-elevated">Connect</button>
        </div>
      </form>
    {/if}
  </nav>
  </div>
  {#if settingsUi.open && settingsPane}
    {#await settingsPane then mod}<mod.default />{/await}
  {/if}
  {#if dataSource.error || importNote}
    <div class="flex items-center gap-3 border-b border-divider bg-red-50 px-3 py-1 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
      <span class="flex-1">{dataSource.error ?? importNote}</span>
      <button
        onclick={() => {
          dataSource.error = null;
          importNote = null;
        }}>✕</button
      >
    </div>
  {/if}
  <div class="relative min-h-0 flex-1 {current ? 'overflow-auto' : 'overflow-hidden'}">
    {#if !current}<Home openData={() => (dataMenu = true)} />{/if}
    <ModuleLoader {loading} label={current?.label ?? ""} />
    {#if failure}<p class="p-4 text-sm text-red-500">Could not load module: {failure}</p>{/if}
    <div bind:this={host} class="h-full"></div>
  </div>
</div>
