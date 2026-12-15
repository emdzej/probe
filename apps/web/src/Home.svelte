<script lang="ts">
  /**
   * The PROBE start screen: a three-step quick start near the top, which is also the control panel: pick the data, connect, open a module. Each step shows its live state (done / current /
   * waiting) and does its job in place; the data step opens the header's data menu (`openData`), the connect step
   * uses the shared cable. It stays compact so the chassis blueprints crossfading below it (shared/Blueprints.svelte)
   * remain visible.
   */
  import { Credit } from "@emdzej/forma-svelte";
  import { Blueprints } from "@emdzej/bimmerz-ui/blueprints";
  import { dataSource, grantSavedFolder } from "./shared/data-source.svelte";
  import { cable } from "./shared/cable.svelte";
  import { isDataPreset } from "./shared/embedded";
  import { openSettings } from "./shared/settings.svelte";

  let { openData }: { openData: () => void } = $props();

  /** Step 3: the modules, with their icon paths (24×24, stroked). */
  const MODULES = [
    { id: "inpa", label: "Diagnose", job: "INPA, EDIABAS", icon: "M3 12h4l2.5-6 4 12 2.5-6H21" },
    { id: "ncs", label: "Code", job: "FA, FSW/PSW", icon: "M5 7h9M18 7h1M5 17h3M12 17h7M14 4.5v5M8 14.5v5" },
    { id: "nfs", label: "Flash", job: "SP-Daten, DS2", icon: "M13 3 5 13.5h6L10 21l8-10.5h-6z" },
    { id: "tune", label: "Tune", job: "Hex, XDF", icon: "M4 19c4-1 5-11 8-11s4 7 8 7M4 5v14h16" },
  ];

  const status = $derived(cable.status);
  const hasData = $derived(dataSource.root !== null);
  const connected = $derived(status.kind === "connected");
  /** The first step that isn't done yet: 0 data, 1 connect, 2 modules. */
  const currentStep = $derived(!hasData ? 0 : !connected ? 1 : 2);

  const dataLabel = $derived.by(() => {
    if (dataSource.busy) return dataSource.busy;
    if (dataSource.pending) return `“${dataSource.pending.name}” needs access again`;
    if (!dataSource.root) return null;
    const kind = { folder: "Folder", zip: "Zip", remote: "Remote", bundled: "Imported bundle", preset: "Data" }[dataSource.kind ?? "folder"];
    return `${kind}: ${dataSource.label}`;
  });

  function onData(): void {
    if (dataSource.pending) void grantSavedFolder();
    else openData();
  }
</script>

<div class="relative flex h-full flex-col overflow-y-auto bg-slate-50 text-slate-900 dark:bg-[#071226] dark:text-slate-100">
  <Blueprints />

  <main class="relative mx-auto w-full max-w-4xl flex-1 px-6 pt-8 md:px-8 md:pt-12">
    <h1 class="sr-only">PROBE: quick start</h1>
    <!-- Quick start: three steps, each with its live state and its action. -->
    <ol class="relative grid gap-3 md:grid-cols-3" aria-label="Quick start">
      <!-- 1. Data -->
      <li class="step {currentStep === 0 ? 'current' : ''}">
        {@render number(0, hasData)}
        <h2 class="step-title">Pick your data</h2>
        <p class="step-text">Your BMW install: a folder or a zip on this machine, or one on a server. Nothing is uploaded.</p>
        <a class="link mt-1.5 inline-block" href="https://bimmerz.app/tools/probe/data" target="_blank" rel="noreferrer"
          >What's this, and how to make a zip ↗</a
        >
        <div class="step-foot">
          {#if dataLabel}
            <p class="state {hasData ? 'ok' : 'warn'}" title={dataLabel}>{dataLabel}</p>
          {/if}
          {#if !isDataPreset}
            <button type="button" class={hasData ? "btn" : "btn primary"} disabled={!!dataSource.busy} onclick={onData}>
              {dataSource.pending ? "Allow access" : hasData ? "Change…" : "Choose data"}
            </button>
          {/if}
          {#if dataSource.error}<p class="state err" title={dataSource.error}>{dataSource.error}</p>{/if}
        </div>
      </li>

      <!-- 2. Connect -->
      <li class="step {currentStep === 1 ? 'current' : ''}">
        {@render number(1, connected)}
        <h2 class="step-title">Connect the car</h2>
        <p class="step-text">A K+DCAN cable over Web Serial in Chrome, Edge or Opera. Not needed for Tune or the offline tools.</p>
        <div class="step-foot">
          {#if status.kind === "connected"}
            <p class="state ok" title={status.portInfo}>Connected: {status.portInfo}</p>
          {:else if status.kind === "connecting"}
            <p class="state">Connecting…</p>
          {:else if status.kind === "error"}
            <p class="state err" title={status.message}>{status.message}</p>
          {/if}
          {#if status.kind !== "connected"}
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                class={currentStep === 1 ? "btn primary" : "btn"}
                disabled={status.kind === "connecting"}
                onclick={() => void cable.connect()}>{status.kind === "error" ? "Try again" : "Connect"}</button
              >
              <button type="button" class="link" onclick={() => openSettings("connection")}>Connection settings</button>
            </div>
          {/if}
        </div>
      </li>

      <!-- 3. Modules -->
      <li class="step {currentStep === 2 ? 'current' : ''}">
        {@render number(2, false)}
        <h2 class="step-title">Pick a module</h2>
        <div class="mt-2.5 grid grid-cols-2 gap-1.5">
          {#each MODULES as m (m.id)}
            <a href={`#/${m.id}`} class="module">
              <svg viewBox="0 0 24 24" class="h-[18px] w-[18px] shrink-0 text-sky-600 dark:text-sky-400" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={m.icon} /></svg>
              <span class="min-w-0">
                <span class="block text-[13px] font-semibold text-slate-800 dark:text-slate-100">{m.label}</span>
                <span class="block text-[11px] leading-tight text-slate-500 dark:text-slate-400">{m.job}</span>
              </span>
            </a>
          {/each}
        </div>
      </li>
    </ol>
  </main>

  <!-- NOTICE.md's attribution stays visible. The AGPL-3.0 §13 source offer is the header's GitHub link (every screen). -->
  <footer class="relative flex flex-wrap gap-x-4 gap-y-1 px-8 py-4 text-xs text-slate-500 [&_a]:text-inherit [&_a]:underline">
    <Credit inline />
    <span>
      Free software under the <a class="underline hover:text-ink" href="https://www.gnu.org/licenses/agpl-3.0.html">AGPL-3.0</a>
    </span>
  </footer>
</div>

{#snippet number(i: number, done: boolean)}
  <span
    class="flex h-7 w-7 items-center justify-center rounded-full font-mono text-[12px] font-semibold transition {done
      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
      : currentStep === i
        ? 'bg-sky-600 text-white shadow-[0_0_0_4px_rgba(2,132,199,0.15)] dark:bg-sky-500'
        : 'bg-slate-200/80 text-slate-500 dark:bg-white/10 dark:text-slate-400'}"
    aria-label={done ? `Step ${i + 1}, done` : `Step ${i + 1}`}
  >
    {#if done}
      <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
    {:else}
      {i + 1}
    {/if}
  </span>
{/snippet}

<style>
  .step {
    display: flex;
    flex-direction: column;
    border-radius: 0.9rem;
    border: 1px solid rgb(226 232 240);
    /* Solid-ish, no backdrop blur: Safari repaints blurred layers on every frame of the blueprint fade behind them. */
    background: rgb(255 255 255 / 0.9);
    padding: 1rem;
    box-shadow: 0 1px 2px rgb(15 23 42 / 0.05);
    transition: border-color 0.2s, box-shadow 0.2s;
  }
  .step.current {
    border-color: rgb(2 132 199 / 0.45);
    box-shadow: 0 0 0 4px rgb(2 132 199 / 0.08), 0 12px 32px -18px rgb(15 23 42 / 0.35);
  }
  .step-title {
    margin-top: 0.6rem;
    font-size: 14px;
    font-weight: 600;
  }
  .step-text {
    margin-top: 0.25rem;
    font-size: 12px;
    line-height: 1.5;
    color: rgb(100 116 139);
  }
  .step-foot {
    margin-top: auto;
    padding-top: 0.75rem;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.6rem;
  }
  .state {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    color: rgb(100 116 139);
  }
  .state.ok {
    color: rgb(5 150 105);
  }
  .state.warn {
    color: rgb(217 119 6);
  }
  .state.err {
    color: rgb(220 38 38);
  }
  .btn {
    border-radius: 0.5rem;
    border: 1px solid rgb(203 213 225);
    background: white;
    padding: 0.4rem 0.9rem;
    font-size: 13px;
    font-weight: 500;
    color: rgb(30 41 59);
    transition: border-color 0.2s, background-color 0.2s;
  }
  .btn:hover:not(:disabled) {
    border-color: rgb(2 132 199 / 0.6);
  }
  .btn.primary {
    border-color: rgb(2 132 199);
    background: rgb(2 132 199);
    color: white;
  }
  .btn.primary:hover:not(:disabled) {
    background: rgb(3 105 161);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .link {
    font-size: 12px;
    color: rgb(100 116 139);
  }
  .link:hover {
    color: rgb(2 132 199);
    text-decoration: underline;
  }
  .module {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    border-radius: 0.65rem;
    border: 1px solid rgb(226 232 240);
    background: rgb(255 255 255 / 0.7);
    padding: 0.55rem 0.65rem;
    transition: border-color 0.2s, transform 0.2s;
  }
  .module:hover {
    border-color: rgb(2 132 199 / 0.55);
    transform: translateY(-1px);
  }
  /* Dark: chosen (forma's data-theme on <html>), or as the system says when nothing is chosen. */
  :global(:root[data-theme="dark"]) .step {
    border-color: rgb(255 255 255 / 0.08);
    background: rgb(12 22 44 / 0.88);
  }
  :global(:root[data-theme="dark"]) .step-text {
    color: rgb(148 163 184);
  }
  :global(:root[data-theme="dark"]) .btn:not(.primary) {
    border-color: rgb(255 255 255 / 0.14);
    background: rgb(255 255 255 / 0.04);
    color: rgb(226 232 240);
  }
  :global(:root[data-theme="dark"]) .module {
    border-color: rgb(255 255 255 / 0.08);
    background: rgb(255 255 255 / 0.03);
  }
  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme="light"])) .step {
      border-color: rgb(255 255 255 / 0.08);
      background: rgb(12 22 44 / 0.88);
    }
    :global(:root:not([data-theme="light"])) .step-text {
      color: rgb(148 163 184);
    }
    :global(:root:not([data-theme="light"])) .btn:not(.primary) {
      border-color: rgb(255 255 255 / 0.14);
      background: rgb(255 255 255 / 0.04);
      color: rgb(226 232 240);
    }
    :global(:root:not([data-theme="light"])) .module {
      border-color: rgb(255 255 255 / 0.08);
      background: rgb(255 255 255 / 0.03);
    }
  }
</style>
