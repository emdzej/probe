<script lang="ts" module>
  export interface Requirement {
    /** Path shown to the user, e.g. `NCSEXPER/DATEN`. */
    label: string;
    present: boolean;
    /** What it is used for. */
    role?: string;
  }
</script>

<script lang="ts">
  /**
   * Bottom-right error while a module's required folders are missing from the shared data source. It never times out;
   * × closes it, and it comes back when the set of missing folders changes (another data source, a different gap).
   * Shown only once a data source is mounted; with none at all the module shows its NoData screen instead.
   */
  let { module, items }: { module: string; items: Requirement[] } = $props();
  const missing = $derived(items.filter((i) => !i.present));
  const key = $derived(missing.map((m) => m.label).join("|"));
  let closed = $state<string | null>(null);
</script>

{#if missing.length && closed !== key}
  <div
    role="alert"
    class="pointer-events-auto fixed bottom-4 right-4 z-40 max-w-sm rounded-sm border border-red-300 bg-red-50 py-3 pl-4 pr-9 text-sm text-red-900 shadow-lg dark:border-red-600/50 dark:bg-red-950/90 dark:text-red-100"
  >
    <button
      class="absolute right-2 top-2 rounded-sm px-1.5 leading-none opacity-60 hover:bg-red-100 hover:opacity-100 dark:hover:bg-red-900"
      aria-label="Close"
      title="Close"
      onclick={() => (closed = key)}>×</button
    >
    <p class="font-semibold">{module}: missing in the data folder</p>
    <ul class="mt-1 space-y-0.5 text-xs">
      {#each missing as m (m.label)}
        <li><code>{m.label}</code>{#if m.role}<span class="opacity-75">&nbsp;— {m.role}</span>{/if}</li>
      {/each}
    </ul>
  </div>
{/if}
