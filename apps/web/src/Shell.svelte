<script lang="ts">
  import { mount, unmount } from "svelte";
  import { MODULES, moduleFromHash, type ModuleDef } from "./modules";
  import { broker, connectorFor, currentLane, disconnectLane, onLaneChange, type LaneInfo } from "./shared/broker";
  import {
    isFileSystemAccessSupported,
    loadInstallHandle,
    pickInstallFolder,
    queryHandlePermission,
    requestHandlePermission,
  } from "./shared/install-registry";

  let host = $state<HTMLDivElement>();
  let current = $state<ModuleDef | undefined>(moduleFromHash(location.hash));
  let loading = $state(false);
  let failure = $state<string | undefined>();
  let mounted: Record<string, unknown> | undefined;
  let token = 0;
  /** Bumped to remount the active module after the data folder changed (its own restore path then finds it). */
  let reload = $state(0);
  let folderName = $state<string | undefined>();
  let folderNeedsGrant = $state(false);
  let laneState = $state(broker.state);
  let cable = $state<LaneInfo | undefined>(currentLane());
  let connectError = $state<string | undefined>();
  const connectHere = $derived(!loading && current ? connectorFor(current.id) : undefined);

  async function connectCable() {
    connectError = undefined;
    try {
      await connectHere?.();
    } catch (e) {
      connectError = e instanceof Error ? e.message : String(e);
    }
  }

  async function refreshFolder() {
    const h = await loadInstallHandle();
    folderName = h?.name;
    folderNeedsGrant = !!h && (await queryHandlePermission(h)) !== "granted";
  }

  async function chooseFolder() {
    try {
      if (folderNeedsGrant) {
        const h = await loadInstallHandle();
        if (h && (await requestHandlePermission(h)) === "granted") {
          await refreshFolder();
          reload++;
          return;
        }
      }
      await pickInstallFolder();
      await refreshFolder();
      reload++;
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) console.warn("[probe] folder pick failed", e);
    }
  }

  $effect(() => {
    void refreshFolder();
    const offLane = onLaneChange((l) => (cable = l));
    const offBroker = broker.on((st) => (laneState = st));
    return () => {
      offLane();
      offBroker();
    };
  });

  function onHash() {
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
    void reload;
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
  <nav class="flex shrink-0 items-center gap-1 border-b border-divider bg-surface px-3 py-1 text-xs">
    <a href="#/" class="mr-3 font-bold tracking-widest text-foreground">PROBE</a>
    {#each MODULES as m (m.id)}
      <a
        href={`#/${m.id}`}
        title={m.about}
        class="rounded px-2 py-1 {current?.id === m.id ? 'bg-elevated text-foreground' : 'text-muted hover:text-foreground'}"
        >{m.label}</a
      >
    {/each}
    <span class="ml-auto flex items-center gap-3">
      <span class="text-faint" title="Shared EDIABAS lane: idle, ready (busy), paused, leased (exclusive raw access)"
        >lane: {laneState}</span
      >
      {#if cable}
        <span class="text-muted" title="Cable opened by {cable.owner}">● {cable.label}</span>
        <button class="rounded border border-divider px-2 py-1 hover:bg-elevated" onclick={() => void disconnectLane()}
          >Disconnect</button
        >
      {:else if connectHere}
        <button class="rounded border border-divider px-2 py-1 text-accent hover:bg-elevated" onclick={connectCable}
          >Connect cable</button
        >
      {/if}
      {#if connectError}<span class="text-red-500" title={connectError}>connect failed</span>{/if}
      {#if isFileSystemAccessSupported()}
        <button
          class="rounded border border-divider px-2 py-1 hover:bg-elevated {folderNeedsGrant ? 'text-accent' : 'text-muted'}"
          title="The BMW data folder is chosen once for every module"
          onclick={chooseFolder}
          >{folderName ? (folderNeedsGrant ? `Allow “${folderName}”` : `Data: ${folderName}`) : "Choose data folder"}</button
        >
      {/if}
    </span>
  </nav>
  <div class="min-h-0 flex-1 overflow-auto">
    {#if !current}
      <div class="mx-auto max-w-xl p-8">
        <h1 class="mb-4 text-lg font-bold">PROBE</h1>
        <ul class="space-y-2 text-sm">
          {#each MODULES as m (m.id)}
            <li>
              <a href={`#/${m.id}`} class="font-bold text-accent hover:underline">{m.label}</a>
              <span class="text-muted"> — {m.about}</span>
            </li>
          {/each}
        </ul>
        <p class="mt-8 text-xs text-faint">
          Designed and built in Poland by <a class="underline" href="https://emdzej.pl">Michał Jaskólski</a>
        </p>
      </div>
    {/if}
    {#if loading}<p class="p-4 text-sm text-muted">Loading {current?.label}…</p>{/if}
    {#if failure}<p class="p-4 text-sm text-red-500">Could not load module: {failure}</p>{/if}
    <div bind:this={host} class="h-full"></div>
  </div>
</div>
