<script lang="ts">
  import { getLogger } from "@emdzej/probe-logger";
  import { loadChassis } from "@emdzej/probe-ncs-chassis";
  import { app } from "../lib/state.svelte";
  import { Favourites } from "../../../shared/favourites.svelte";
  import FavouriteStar from "../../../shared/FavouriteStar.svelte";
  import TileWatermark from "../../../shared/TileWatermark.svelte";
  import { watermarkFor } from "../../../shared/watermark";

  const log = getLogger("NCSX.web.chassis-list");

  // Same search-over-tiles layout as Diagnose → Script search; here the tiles are the declared chassis codes.
  let phrase = $state("");
  const codes = $derived(app.install?.chassisCodes ?? []);
  const favourites = new Favourites("code");
  const shown = $derived(
    favourites.arrange(codes, (c) => c, (c) => c.toLowerCase().includes(phrase.trim().toLowerCase())),
  );

  async function openChassis(code: string): Promise<void> {
    if (!app.install?.datenSource) return;
    app.error = null;
    app.busy = true;
    try {
      app.chassis = await loadChassis(app.install.datenSource, code, {
        onWarning: (w) => log.warn({ code, warning: w }, "chassis-load warning"),
      });
      app.view = "browse-modules";
    } catch (err) {
      app.error = err instanceof Error ? err.message : String(err);
    } finally {
      app.busy = false;
    }
  }
</script>

<div class="flex flex-col">
  <div class="flex flex-col items-center px-6 pb-2 pt-5">
    <input
      type="search"
      class="w-full max-w-2xl rounded-xl border border-divider bg-surface py-3 pr-4 text-[15px] text-foreground shadow-card placeholder:text-faint focus:border-accent/60 focus:outline-none focus:ring-4 focus:ring-accent/10"
      placeholder="Search chassis (e.g. E46)"
      bind:value={phrase}
      aria-label="Search chassis"
    />
  </div>

  <div class="p-6">
    {#if app.busy}
      <p class="text-sm text-faint">Loading chassis…</p>
    {:else}
      <ul class="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(14rem,1fr))]">
        {#each shown as code (code)}
          {@const fav = favourites.has(code)}
          <li class="group relative">
            <button
              class="relative flex min-h-[84px] w-full flex-col items-start gap-1.5 overflow-hidden rounded-xl border bg-surface p-4 pr-9 text-left shadow-card transition hover:-translate-y-px hover:shadow-lift {fav
                ? 'border-accent/50 ring-1 ring-accent/20'
                : 'border-divider hover:border-accent/40'}"
              onclick={() => openChassis(code)}
            >
              <TileWatermark src={watermarkFor(code)} />
              <span class="relative text-[15px] font-semibold tracking-tight text-foreground">{code}</span>
            </button>
            <FavouriteStar on={fav} name={code} toggle={() => favourites.toggle(code)} />
          </li>
        {/each}
      </ul>
      {#if phrase && shown.length === 0}
        <p class="text-sm text-faint">No chassis matches “{phrase}”.</p>
      {/if}
    {/if}
  </div>
</div>
