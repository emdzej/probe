<script lang="ts">
  /**
   * The one Settings pane of the app (opened from the shell header; modules open it through `openSettings`).
   * Replaces the per-module dialogs (INPA ConfigPanel, NCS and NFS SettingsDialog), which edited copies of the same
   * persisted record. Tabs: Connection (embedded/client EDIABAS, interface, server, relay), Logging (every library's
   * categories), Diagnose (INPA runtime options) and Data (the shared data source).
   * Loaded lazily: the panels and log-category lists pull in library code the shell doesn't otherwise need.
   */
  import { Button, Dialog, Segmented } from "@emdzej/bimmerz-ui";
  import {
    ConnectConfigPanel,
    InterfaceConfigPanel,
    ModeConfigPanel,
    ServerConfigPanel,
  } from "@emdzej/probe-ediabas-web-ui";
  import { LOG_CATEGORIES as NCS_CATEGORIES } from "@emdzej/probe-ncs-chassis";
  import { LOG_CATEGORIES as INPA_CATEGORIES } from "@emdzej/probe-inpa-interpreter";
  import { LOG_CATEGORIES as EDIABAS_CATEGORIES } from "@emdzej/probe-ediabas";
  import { LOG_LEVELS, isSecureContext, type LogLevel } from "./config";
  import { isDataPreset, isEmbedded } from "./embedded";
  import { sharedConfig, persistSettings, resetSharedConfig, settingsUi, type SettingsTab } from "./settings.svelte";
  import { dataSource } from "./data-source.svelte";
  import {
    settings as inpaSettings,
    setDebugMode,
    setTickMs,
    setLaunchMode,
    LAUNCH_MODES,
  } from "../modules/inpa/lib/settings.svelte";

  const TABS: Array<{ id: SettingsTab; label: string }> = [
    { id: "connection", label: "Connection" },
    { id: "logging", label: "Logging" },
    { id: "diagnose", label: "Diagnose" },
    { id: "data", label: "Data" },
  ];

  // One list, no duplicates (the same category can be declared by more than one library).
  const CATEGORIES = [...NCS_CATEGORIES, ...INPA_CATEGORIES, ...EDIABAS_CATEGORIES].filter(
    (c, i, all) => all.findIndex((o) => o.name === c.name) === i,
  );

  // Persist every edit (the panels bind straight into the shared object).
  $effect(() => {
    JSON.stringify(sharedConfig);
    persistSettings();
  });

  /** The panels replace the whole object (`config = { ...config, x }`); copy into the shared one so its identity stays. */
  function setConfig(next: typeof sharedConfig): void {
    Object.assign(sharedConfig, next);
  }

  function setLevel(level: LogLevel): void {
    sharedConfig.logging = { ...(sharedConfig.logging ?? {}), level };
  }

  function setCategory(name: string, value: string): void {
    const next = { ...(sharedConfig.logging?.categories ?? {}) };
    if (value === "") delete next[name];
    else next[name] = value as LogLevel;
    sharedConfig.logging = { ...(sharedConfig.logging ?? {}), categories: Object.keys(next).length ? next : undefined };
  }

  function close(): void {
    settingsUi.open = false;
  }
</script>

<Dialog open title="Settings" description="One set for every module. Saved in this browser." size="lg" bodyClass="p-0" onclose={close} class="max-h-[85vh]">
    <div class="mx-5 mt-4">
      <Segmented label="Settings sections" size="md" bind:value={settingsUi.tab} options={TABS.map((t) => ({ value: t.id, label: t.label }))} />
    </div>

    <div class="flex-1 overflow-auto px-5 py-4 text-sm">
      {#if settingsUi.tab === "connection"}
        <div class="flex flex-col gap-6">
          {#if isEmbedded}
            <p class="rounded-lg border border-divider bg-elevated/60 p-3 text-xs">
              Connected through the dongle at <code class="font-mono">{window.location.host}</code>. Mode and server
              are fixed for this build.
            </p>
          {:else}
            <ModeConfigPanel bind:config={() => sharedConfig, setConfig} />
            {#if sharedConfig.mode === "client"}
              <ConnectConfigPanel bind:config={() => sharedConfig, setConfig} />
              <ServerConfigPanel bind:config={() => sharedConfig, setConfig} />
              {#if isSecureContext() && sharedConfig.serverUrl?.startsWith("ws://")}
                <p class="text-xs text-amber-600 dark:text-amber-400">
                  This page is served over HTTPS; the browser blocks plain <code>ws://</code> servers.
                </p>
              {/if}
            {:else}
              <InterfaceConfigPanel bind:config={() => sharedConfig, setConfig} />
            {/if}
            <p class="text-xs text-faint">Changes apply on the next Connect (top bar).</p>
          {/if}
        </div>
      {:else if settingsUi.tab === "logging"}
        <div class="flex flex-col gap-4">
          <label class="flex flex-col gap-1 text-xs text-muted">
            Default level
            <select
              class="rounded-lg border border-divider bg-base px-2 py-1 text-sm text-foreground"
              value={sharedConfig.logging?.level ?? "info"}
              onchange={(e) => setLevel((e.currentTarget as HTMLSelectElement).value as LogLevel)}
            >
              {#each LOG_LEVELS as lvl (lvl)}<option value={lvl}>{lvl}</option>{/each}
            </select>
            <span class="text-faint">Applies to every category without its own rule below. Output goes to the browser console.</span>
          </label>
          <div>
            <p class="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Category overrides</p>
            <ul class="space-y-1.5">
              {#each CATEGORIES as cat (cat.name)}
                <li class="grid grid-cols-[1fr_8rem] items-baseline gap-2">
                  <div class="min-w-0">
                    <code class="text-xs">{cat.name}</code>
                    {#if cat.hint}<p class="text-xs text-faint">{cat.hint}</p>{/if}
                  </div>
                  <select
                    class="rounded-lg border border-divider bg-base px-2 py-1 text-xs text-foreground"
                    value={sharedConfig.logging?.categories?.[cat.name] ?? ""}
                    onchange={(e) => setCategory(cat.name, (e.currentTarget as HTMLSelectElement).value)}
                  >
                    <option value="">(inherit)</option>
                    {#each LOG_LEVELS as lvl (lvl)}<option value={lvl}>{lvl}</option>{/each}
                  </select>
                </li>
              {/each}
            </ul>
          </div>
        </div>
      {:else if settingsUi.tab === "diagnose"}
        <div class="flex flex-col gap-4">
          <fieldset class="flex flex-col gap-2">
            <legend class="mb-1 text-xs font-bold uppercase tracking-wider text-faint">Start screen</legend>
            {#each LAUNCH_MODES as m (m.id)}
              <label class="flex cursor-pointer items-start gap-3">
                <input
                  type="radio"
                  name="launch-mode"
                  class="mt-1 accent-accent"
                  checked={inpaSettings.launchMode === m.id}
                  onchange={() => setLaunchMode(m.id)}
                />
                <span class="flex flex-col"><span>{m.label}</span><span class="text-xs text-faint">{m.hint}</span></span>
              </label>
            {/each}
            <p class="text-xs text-faint">When a script exits, Diagnose returns to this screen.</p>
          </fieldset>
          <hr class="border-divider" />
          <label class="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              class="mt-1 accent-accent"
              checked={inpaSettings.debugMode}
              onchange={(e) => setDebugMode((e.currentTarget as HTMLInputElement).checked)}
            />
            <span class="flex flex-col">
              <span>Debug mode</span>
              <span class="text-xs text-faint">
                Throttles the INPA scheduler so the log stays readable while diagnosing. Off: the runtime ticks as fast as
                the event loop allows (~50 ms), like real INPA.
              </span>
            </span>
          </label>
          {#if inpaSettings.debugMode}
            <label class="flex flex-col gap-1 text-xs text-muted">
              Tick interval (ms)
              <input
                type="number"
                min="50"
                max="60000"
                step="50"
                class="rounded-lg border border-divider bg-base px-2 py-1 text-sm text-foreground"
                value={inpaSettings.tickMs}
                onchange={(e) => setTickMs(Number((e.currentTarget as HTMLInputElement).value))}
              />
              <span class="text-faint">One tick = one LINE block. Takes effect on the next script start.</span>
            </label>
          {/if}
        </div>
      {:else}
        <div class="flex flex-col gap-4">
          <div class="rounded-lg border border-divider bg-elevated/60 p-3">
            <p class="text-xs font-bold uppercase tracking-wider text-faint">Data source</p>
            <p class="mt-1">{dataSource.label || "(none chosen)"}</p>
            <p class="mt-1 text-xs text-faint">
              {isDataPreset ? "Set when this build was made; it can't be changed here." : "Change it with the data button in the top bar. Every module reads it."}
            </p>
          </div>
          {#if !isDataPreset}
            <details class="rounded-lg border border-blue-300 bg-blue-50 p-3 text-xs text-blue-900 dark:border-blue-600/40 dark:bg-blue-950/40 dark:text-blue-200">
              <summary class="cursor-pointer font-semibold">Windows: copy .INI files to .INIX</summary>
              <p class="mt-2">
                Chrome on Windows hides <code>.ini</code> files from web pages, so INPA.INI and EDIABAS.INI can't be read.
                PROBE falls back to <code>.INIX</code> copies; make them once (copy keeps the originals for native tools):
              </p>
              <pre class="mt-2 overflow-x-auto rounded bg-white/70 p-2 dark:bg-blue-950/80"><code
                  >copy C:\EDIABAS\Bin\EDIABAS.INI       C:\EDIABAS\Bin\EDIABAS.INIX
copy C:\EC-APPS\INPA\CFGDAT\INPA.INI  C:\EC-APPS\INPA\CFGDAT\INPA.INIX</code
                ></pre>
              <p class="mt-2">All INIs at once (PowerShell):</p>
              <pre class="mt-1 overflow-x-auto rounded bg-white/70 p-2 dark:bg-blue-950/80"><code
                  >Get-ChildItem -Path C:\EDIABAS,C:\EC-APPS -Recurse -Filter *.ini |
  ForEach-Object &#123; Copy-Item $_.FullName ($_.FullName -replace '\.ini$','.INIX') -Force &#125;</code
                ></pre>
              <p class="mt-2">Then choose the folder again in the top bar (or reload).</p>
            </details>
          {/if}
        </div>
      {/if}
    </div>

    {#snippet footer()}
      {#if settingsUi.tab === "connection" && !isEmbedded}
        <Button size="sm" variant="ghost" class="mr-auto" onclick={resetSharedConfig}>Reset connection</Button>
      {/if}
      <Button variant="primary" onclick={close}>Done</Button>
    {/snippet}
</Dialog>
