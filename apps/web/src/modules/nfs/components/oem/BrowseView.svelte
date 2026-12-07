<script lang="ts">
  /**
   * SP-Daten HWNR browser. Mirrors the offline half of `nfsx browse`
   * (the ink TUI) — enter a partial or full 7-digit HWNR, get the
   * matching rows from `HWNR.DA2`, click through to Plan for the
   * full resolved context.
   *
   * All lookups run against the parsed SP-Daten snapshot in
   * `app.spDaten` — no wire access.
   */
  import { app, type SpDatenDrop } from "../../lib/state.svelte";
  import { loadSpDatenIntoState } from "../../lib/sp-daten-loader";

  const drops = $derived(app.install?.spDatenDrops ?? []);

  function useDrop(drop: SpDatenDrop): void {
    if (!app.install || app.install.spDaten === drop.dir) return;
    app.install.spDaten = drop.dir;
    void loadSpDatenIntoState(app.install);
  }

  let query = $state("");

  /**
   * Deduplicate HWNR rows by (hwnr, sgTyp) — the same pair can appear
   * on multiple lines when BMW dupes rows. Sort by hwnr then sgTyp
   * for stable rendering.
   */
  const filtered = $derived.by(() => {
    const rows = app.spDaten?.hwnr?.rows ?? [];
    const q = query.trim().toLowerCase();
    // Empty query — show first 50 as a preview so the page isn't
    // blank on landing.
    const src = q === ""
      ? rows.slice(0, 50)
      : rows.filter(
          (r) =>
            r.hwnr.toLowerCase().includes(q) ||
            r.sgTyp.toLowerCase().includes(q),
        );
    const seen = new Set<string>();
    const out: typeof rows = [];
    for (const r of src) {
      const key = `${r.hwnr}|${r.sgTyp}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
      if (out.length >= 200) break; // cap to keep the DOM light
    }
    return out.sort((a, b) => {
      if (a.hwnr !== b.hwnr) return a.hwnr.localeCompare(b.hwnr);
      return a.sgTyp.localeCompare(b.sgTyp);
    });
  });

  const totalRows = $derived(app.spDaten?.hwnr?.rows.length ?? 0);
  const distinctHwnrs = $derived(app.spDaten?.hwnr?.byHwnr.size ?? 0);
  const distinctSgTyps = $derived(app.spDaten?.hwnr?.bySgTyp.size ?? 0);

  function pick(hwnr: string): void {
    app.selectedHwnr = hwnr;
    app.oemView = "plan";
  }
</script>

<div class="mx-auto max-w-5xl px-8 py-7">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
        SP-Daten{#if drops.length >= 1}&nbsp;· <span class="font-mono normal-case tracking-normal">{drops.find((d) => d.dir === app.install?.spDaten)?.path ?? drops[0]!.path}</span>{/if}
      </p>
      <h2 class="mt-1 text-2xl font-semibold tracking-tight text-foreground">Modules</h2>
    </div>
    {#if drops.length > 1}
      <label class="flex items-center gap-2 text-[13px] text-muted">
        Drop
        <select
          class="rounded-lg border border-divider bg-surface px-2.5 py-1.5 text-[13px] text-foreground shadow-card"
          value={drops.find((d) => d.dir === app.install?.spDaten)?.path}
          onchange={(e) => {
            const d = drops.find((x) => x.path === e.currentTarget.value);
            if (d) useDrop(d);
          }}
        >
          {#each drops as d (d.path)}<option value={d.path}>{d.path}</option>{/each}
        </select>
      </label>
    {/if}
  </div>

  {#if !app.install?.spDaten}
    <div class="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-600/40 dark:bg-amber-950/40 dark:text-amber-300">
      No SP-Daten found in the data folder. Put a chassis drop (a folder with
      <code class="font-mono">data/gdaten/HWNR.DA2</code>, <code class="font-mono">kmmData/</code> and
      <code class="font-mono">sgdat/</code>, e.g. <code class="font-mono">E46_v74/</code>) at the top level of the data
      folder or under <code class="font-mono">EC-APPS/NFS/DATA/</code>.
    </div>
  {:else if app.spDatenLoading}
    <p class="mt-4 text-sm text-faint">Loading SP-Daten…</p>
  {:else if !app.spDaten}
    <p class="mt-4 text-sm text-red-600 dark:text-red-400">
      SP-Daten load failed. See error banner.
    </p>
  {:else if !app.spDaten.hwnr}
    <p class="mt-4 text-sm text-red-600 dark:text-red-400">
      HWNR.DA2 missing from this SP-Daten drop — nothing to browse.
    </p>
    {#if app.spDaten.warnings.length > 0}
      <ul class="mt-2 space-y-0.5 text-xs text-faint">
        {#each app.spDaten.warnings as w}
          <li>· {w}</li>
        {/each}
      </ul>
    {/if}
  {:else}
    {#if app.spDaten.parseErrors.length > 0}
      <details class="mt-3 rounded border border-amber-300 bg-amber-50/60 px-3 py-2 text-xs dark:border-amber-600/40 dark:bg-amber-950/20">
        <summary class="cursor-pointer text-amber-800 dark:text-amber-300">
          {app.spDaten.parseErrors.length} parse error{app.spDaten.parseErrors.length === 1 ? "" : "s"}
        </summary>
        <ul class="mt-2 space-y-0.5 font-mono text-[11px] text-muted">
          {#each app.spDaten.parseErrors.slice(0, 20) as pe}
            <li>{pe.source}:{pe.lineNo} — {pe.reason}</li>
          {/each}
          {#if app.spDaten.parseErrors.length > 20}
            <li class="text-faint">… + {app.spDaten.parseErrors.length - 20} more</li>
          {/if}
        </ul>
      </details>
    {/if}

    <!-- Search, rows and a quiet footnote with the data size, in one card. -->
    <div class="mt-5 overflow-hidden rounded-xl border border-divider bg-surface shadow-card">
      <div class="border-b border-divider p-3">
        <input
          type="search"
          class="w-full rounded-lg bg-elevated py-2 pr-3 text-[13px] text-foreground placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/20"
          placeholder="Search by HWNR (e.g. 7544721) or SG_TYP (e.g. GD20)"
          bind:value={query}
        />
      </div>
      {#if filtered.length === 0}
        <p class="px-4 py-6 text-[13px] text-faint">
          {#if query.trim()}
            No matches for <code class="font-mono">{query}</code>.
          {:else}
            No rows.
          {/if}
        </p>
      {:else}
        <table class="w-full text-[13px]">
          <thead>
            <tr class="text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
              <th class="px-4 py-2.5">HWNR</th>
              <th class="px-4 py-2.5">SG_TYP</th>
              <th class="px-4 py-2.5">AT-HWNR</th>
              <th class="px-4 py-2.5">EP-TSNR</th>
              <th class="px-4 py-2.5"></th>
            </tr>
          </thead>
          <tbody>
            {#each filtered as row (row.hwnr + "|" + row.sgTyp)}
              <tr class="group border-t border-divider hover:bg-elevated/60">
                <td class="px-4 py-2.5 font-mono tabular-nums text-foreground">{row.hwnr}</td>
                <td class="px-4 py-2.5"><span class="rounded-md bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-foreground">{row.sgTyp}</span></td>
                <td class="px-4 py-2.5 font-mono tabular-nums text-muted">
                  {row.atHwnr === "0000000" ? "—" : row.atHwnr}
                </td>
                <td class="px-4 py-2.5 font-mono tabular-nums text-muted">
                  {row.epTsnr === "0000000" ? "—" : row.epTsnr}
                </td>
                <td class="px-4 py-2 text-right">
                  <button
                    class="rounded-md px-2.5 py-1 text-[12px] font-medium text-accent opacity-60 transition hover:bg-accent/10 group-hover:opacity-100 focus:opacity-100"
                    onclick={() => pick(row.hwnr)}
                  >
                    Plan →
                  </button>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
      <div class="flex flex-wrap justify-between gap-2 border-t border-divider px-4 py-2 text-[11px] text-faint">
        <span>
          {#if query.trim() === "" && totalRows > filtered.length}
            Showing {filtered.length} of {totalRows.toLocaleString()}, type to filter
          {:else if filtered.length >= 200}
            Showing the first 200, narrow the search
          {:else}
            {filtered.length.toLocaleString()} {filtered.length === 1 ? "row" : "rows"}
          {/if}
        </span>
        <span class="tabular-nums">{distinctHwnrs.toLocaleString()} HWNRs · {distinctSgTyps.toLocaleString()} SG variants</span>
      </div>
    </div>
  {/if}
</div>
