<script lang="ts">
  /**
   * Script search (Diagnose launch mode "search"): one tile per CFGDAT/*.ENG script menu, narrowed by a phrase
   * matched against every DESCRIPTION and ENTRY in the file. A tile opens the same tree dialog `scriptselect()`
   * shows; confirming it starts the picked IPO.
   */
  import { WebUIProvider, ScriptSelectDialog, loadScriptSelect, type ScriptSelectNode } from "@emdzej/probe-inpa-web-provider";
  import { app } from "../lib/state.svelte";
  import { filterScriptMenus, indexScriptMenus, type ScriptMenu } from "../lib/script-index";
  import { Favourites } from "../../../shared/favourites.svelte";
  import FavouriteStar from "../../../shared/FavouriteStar.svelte";
  import { Notice } from "@emdzej/forma-svelte";
  import { TileWatermark, blueprintFor as watermarkFor } from "@emdzej/bimmerz-ui/blueprints";
  
  let menus = $state<ScriptMenu[]>([]);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let phrase = $state("");
  const favourites = new Favourites("diagnose");
  const matches = $derived(new Map(filterScriptMenus(menus, phrase).map((m) => [m.menu.file, m.groups])));
  /* Favourites first and never filtered out; their matched groups still show when the phrase hits them. */
  const shown = $derived(
    favourites
      .arrange(menus, (m) => m.file, (m) => matches.has(m.file))
      .map((menu) => ({ menu, groups: matches.get(menu.file) ?? [] })),
  );

  /** A UI provider of its own, only to drive the scriptselect dialog outside a running script. */
  const picker = new WebUIProvider();

  $effect(() => {
    const cfgdat = app.install?.cfgdat;
    menus = [];
    error = null;
    if (!cfgdat) return;
    let stale = false;
    loading = true;
    indexScriptMenus(cfgdat)
      .then((m) => {
        if (!stale) menus = m;
      })
      .catch((e: unknown) => {
        if (!stale) error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        if (!stale) loading = false;
      });
    return () => {
      stale = true;
    };
  });

  /** "Select E46 V1.30" → title "Select E46", version "V1.30" (shown as a chip). */
  function splitVersion(title: string): { title: string; version: string | null } {
    const m = /^(.*?)\s+(V\d+(?:\.\d+)*)$/i.exec(title.trim());
    return m ? { title: m[1], version: m[2].toUpperCase() } : { title, version: null };
  }

  async function open(menu: ScriptMenu): Promise<void> {
    const ipo = await picker.scriptSelect(menu.file);
    if (!ipo) return;
    const wanted = ipo.toLowerCase().replace(/\.ipo$/, "");
    const found = app.ipoFiles.find((e) => e.name.toLowerCase().replace(/\.ipo$/, "") === wanted);
    if (!found) {
      error = `Script "${ipo}" (from ${menu.file}) is not in SGDAT or CFGDAT`;
      return;
    }
    app.selectedIpo = found;
  }

  function loader(filename: string): Promise<ScriptSelectNode | null> {
    const cfgdat = app.install?.cfgdat;
    return cfgdat ? loadScriptSelect(cfgdat, filename) : Promise.resolve(null);
  }
</script>

<div class="flex h-full flex-1 flex-col overflow-hidden">
  <div class="flex flex-col items-center px-6 pb-2 pt-5">
    <input
      type="search"
      class="w-full max-w-2xl rounded-xl border border-line bg-surface py-3 pr-4 text-[15px] text-ink shadow-card placeholder:text-faint focus:border-primary-hi/60 focus:outline-hidden focus:ring-4 focus:ring-primary-hi/10"
      placeholder="Search scripts: chassis, module, function (e.g. E46, DME, airbag)"
      bind:value={phrase}
      aria-label="Search scripts"
    />
    {#if loading}<p class="mt-2 text-center text-xs text-faint">Reading script menus…</p>{/if}
  </div>

  <div class="flex-1 overflow-auto p-6">
    {#if error}
      <Notice tone="danger" class="mb-4">
        {error}
      </Notice>
    {/if}
    {#if !loading && menus.length === 0 && !error}
      <p class="text-sm text-faint">No script menus (*.ENG) in EC-APPS/INPA/CFGDAT. Switch Settings → Diagnose to Script list.</p>
    {:else}
      <ul class="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(14rem,1fr))]">
        {#each shown as { menu: m, groups } (m.file)}
          {@const fav = favourites.has(m.file)}
          {@const t = splitVersion(m.title)}
          <li class="group relative">
            <button
              class="relative flex h-full min-h-[92px] w-full flex-col items-start gap-1.5 overflow-hidden rounded-xl border bg-surface p-4 pr-9 text-left shadow-card transition hover:-translate-y-px hover:shadow-lift {fav
                ? 'border-primary-hi/50 ring-1 ring-primary-hi/20'
                : 'border-line hover:border-primary-hi/40'}"
              onclick={() => void open(m)}
            >
              <TileWatermark src={watermarkFor(m.name, m.title)} />
              <span class="relative text-[15px] font-semibold tracking-tight text-ink">{t.title}</span>
              {#if groups.length}
                <!-- Where the phrase was found (not shown when only the root matched). -->
                <span class="relative text-xs text-primary-hi" title={groups.join(" · ")}
                  >{groups.slice(0, 3).join(" · ")}{groups.length > 3 ? ` +${groups.length - 3}` : ""}</span
                >
              {/if}
              <span class="relative flex gap-1.5">
                <span class="rounded-md bg-sunk px-1.5 py-0.5 font-mono text-[11px] text-muted">{m.name}</span>
                {#if t.version}<span class="py-0.5 font-mono text-[11px] text-faint">{t.version}</span>{/if}
              </span>
            </button>
            <FavouriteStar on={fav} name={m.title} toggle={() => favourites.toggle(m.file)} />
          </li>
        {/each}
      </ul>
      {#if phrase && shown.length === 0 && !loading}
        <p class="text-sm text-faint">Nothing matches “{phrase}”.</p>
      {/if}
    {/if}
  </div>

  <ScriptSelectDialog ui={picker} {loader} />
</div>
