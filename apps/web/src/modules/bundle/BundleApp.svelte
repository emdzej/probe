<script lang="ts">
  /**
   * Utilities → Data bundle builder. Open a base folder (or start from the current data), add more folders or zips,
   * see what a minimal bundle keeps, merges and leaves out, then write it: to a new folder, as a zip, or by cleaning
   * the base up in place. Every output gets csfs-manifest.json, so the bundle can be served over HTTP as it is.
   * The rules and the plan are @emdzej/probe-data-bundle's, shared with `probe data bundle`.
   */
  import type { CsDirectory } from "@emdzej/csfs-core";
  import { fsaFileSystem } from "@emdzej/csfs-fsa";
  import { zipFromBlob } from "@emdzej/csfs-zip";
  import {
    bundleManifestJson,
    cleanupInPlace,
    inPlaceChanges,
    planBundle,
    writeBundle,
    type InPlaceChanges,
    type Plan,
    type Source,
  } from "@emdzej/probe-data-bundle";
  import { Zip, ZipPassThrough } from "fflate";
  import { resolveFile } from "@emdzej/csfs-core";
  import { dataSource, useDataFolder } from "../../shared/data-source.svelte";

  interface Src extends Source {
    kind: "folder" | "zip" | "current";
    handle?: FileSystemDirectoryHandle;
  }

  type Picker = {
    showDirectoryPicker(o?: { mode?: "read" | "readwrite" }): Promise<FileSystemDirectoryHandle>;
    showSaveFilePicker(o?: unknown): Promise<FileSystemFileHandle>;
  };
  const w = window as unknown as Partial<Picker>;
  const canPickFolders = typeof w.showDirectoryPicker === "function";
  const canSaveFiles = typeof w.showSaveFilePicker === "function";

  let sources = $state.raw<Src[]>([]);
  let plan = $state.raw<Plan | null>(null);
  let choices = $state.raw<Map<string, number>>(new Map());
  let status = $state<string | null>(null);
  let progress = $state<{ done: number; total?: number } | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let done = $state<{ text: string; handle?: FileSystemDirectoryHandle } | null>(null);
  let inPlace = $state.raw<InPlaceChanges | null>(null);
  let inPlaceOk = $state(false);
  let abort = $state.raw<AbortController | null>(null);

  const mb = (n: number) => (n >= 1024 * 1024 * 1024 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

  function reset(): void {
    plan = null;
    inPlace = null;
    inPlaceOk = false;
    done = null;
    error = null;
  }

  async function addFolder(asBase: boolean): Promise<void> {
    try {
      const handle = await w.showDirectoryPicker!({ mode: "read" });
      const root = await fsaFileSystem(handle, { caseInsensitive: true }).directory("/");
      if (!root) throw new Error(`Can't open ${handle.name}`);
      const s: Src = { label: handle.name, root, kind: "folder", handle };
      // The base is the first source: opening one replaces the current base; anything else is added after it.
      sources = asBase ? [s, ...sources.slice(1)] : [...sources, s];
      reset();
    } catch (e) {
      if ((e as DOMException).name !== "AbortError") error = (e as Error).message;
    }
  }

  async function addZip(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    try {
      const added: Src[] = [];
      for (const f of files) {
        const root = await zipFromBlob(f, { caseInsensitive: true }).directory("/");
        if (!root) throw new Error(`Can't read ${f.name}`);
        added.push({ label: f.name, root, kind: "zip" });
      }
      sources = [...sources, ...added];
      reset();
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function useCurrent(): void {
    if (!dataSource.root) return;
    sources = [{ label: dataSource.label || "current data", root: dataSource.root, kind: "current" }, ...sources.slice(sources.length ? 1 : 0)];
    reset();
  }

  function removeSource(i: number): void {
    sources = sources.filter((_, k) => k !== i);
    reset();
  }

  async function analyse(): Promise<void> {
    busy = true;
    error = null;
    done = null;
    inPlace = null;
    status = "Reading the sources…";
    progress = { done: 0 };
    try {
      plan = await planBundle(sources, {
        choices,
        onProgress: (p) => {
          status = p.phase === "scan" ? "Reading the sources…" : "Comparing files that land in the same place…";
          progress = { done: p.done, total: p.total };
        },
      });
    } catch (e) {
      error = (e as Error).message;
      plan = null;
    } finally {
      busy = false;
      status = null;
      progress = null;
    }
  }

  function choose(target: string, i: number): void {
    choices = new Map(choices).set(target.toLowerCase(), i);
  }

  async function run(label: string, fn: (signal: AbortSignal) => Promise<void>): Promise<void> {
    busy = true;
    error = null;
    done = null;
    abort = new AbortController();
    status = label;
    progress = { done: 0, total: plan?.copies.length };
    try {
      await fn(abort.signal);
    } catch (e) {
      error = (e as DOMException).name === "AbortError" ? "Cancelled: what was written so far stays." : (e as Error).message;
    } finally {
      busy = false;
      status = null;
      progress = null;
      abort = null;
    }
  }

  const onWrite = (p: { phase: string; done: number; total: number }) => {
    status = p.phase === "delete" ? "Removing what the bundle leaves out…" : p.phase === "tidy" ? "Removing empty folders…" : "Writing…";
    if (p.total) progress = { done: p.done, total: p.total };
  };

  async function toFolder(): Promise<void> {
    if (!plan) return;
    let handle: FileSystemDirectoryHandle;
    try {
      handle = await w.showDirectoryPicker!({ mode: "readwrite" });
    } catch {
      return;
    }
    const out = fsaFileSystem(handle, { caseInsensitive: true });
    const root = await out.directory("/");
    if (root && (await root.entries()).length) {
      error = `${handle.name} isn't empty: pick a new or empty folder for the bundle.`;
      return;
    }
    await run("Writing the bundle…", async (signal) => {
      await writeBundle(plan!, sources, out, { manifest: { label: handle.name }, onProgress: onWrite, signal });
      done = { text: `The bundle is in ${handle.name}: ${plan!.totals.outFiles.toLocaleString()} files, ${mb(plan!.totals.outBytes)}, with csfs-manifest.json.`, handle };
    });
  }

  async function toZip(): Promise<void> {
    if (!plan) return;
    let fh: FileSystemFileHandle;
    try {
      fh = await w.showSaveFilePicker!({ suggestedName: "probe-data.zip", types: [{ description: "Zip", accept: { "application/zip": [".zip"] } }] });
    } catch {
      return;
    }
    await run("Writing the zip…", async (signal) => {
      const ws = await (fh as unknown as { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable();
      let pending: Promise<void> = Promise.resolve();
      let failure: unknown = null;
      const zip = new Zip((err, chunk, final) => {
        if (err) failure = err;
        else pending = pending.then(() => ws.write(chunk as Uint8Array<ArrayBuffer>));
        if (final) pending = pending.then(() => ws.close());
      });
      const add = async (name: string, stream: ReadableStream<Uint8Array>) => {
        const entry = new ZipPassThrough(name);
        zip.add(entry);
        const reader = stream.getReader();
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          entry.push(value, false);
        }
        entry.push(new Uint8Array(0), true);
        await pending; // keep memory flat: wait for the disk before the next file
        if (failure) throw failure;
      };
      for (const [i, c] of plan!.copies.entries()) {
        if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
        const f = await resolveFile(sources[c.from.source]!.root, c.from.path);
        if (!f) throw new Error(`${c.from.path} disappeared`);
        await add(c.target, f.stream());
        progress = { done: i + 1, total: plan!.copies.length };
      }
      const m = bundleManifestJson(plan!, { label: fh.name.replace(/\.zip$/i, "") });
      await add(m.name, new Blob([m.text]).stream());
      zip.end();
      await pending;
      if (failure) throw failure;
      done = { text: `Saved ${fh.name}: ${plan!.totals.outFiles.toLocaleString()} files, ${mb(plan!.totals.outBytes)} (stored, not compressed). Import it from the data menu, or unpack it on a server: it carries csfs-manifest.json.` };
    });
  }

  async function prepareInPlace(): Promise<void> {
    const base = sources[0];
    if (!plan || !base?.handle) return;
    const perm = await (base.handle as unknown as { requestPermission(o: { mode: string }): Promise<string> }).requestPermission({ mode: "readwrite" });
    if (perm !== "granted") {
      error = `Writing to ${base.label} wasn't allowed.`;
      return;
    }
    inPlace = inPlaceChanges(plan, sources);
    inPlaceOk = false;
  }

  async function runInPlace(): Promise<void> {
    const base = sources[0];
    if (!plan || !base?.handle || !inPlace || !inPlaceOk) return;
    await run(`Cleaning up ${base.label}…`, async (signal) => {
      const changes = await cleanupInPlace(plan!, sources, fsaFileSystem(base.handle!, { caseInsensitive: true }), {
        manifest: { label: base.label },
        onProgress: onWrite,
        signal,
      });
      done = { text: `${base.label} is a bundle now: ${changes.writes.length.toLocaleString()} files written, ${changes.deletes.length.toLocaleString()} removed, csfs-manifest.json written.`, handle: base.handle };
      inPlace = null;
    });
  }

  // Overview helpers
  const leftByReason = $derived.by(() => {
    if (!plan) return [];
    const m = new Map<string, { files: number; bytes: number; paths: string[] }>();
    const add = (reason: string, path: string, size: number) => {
      const r = m.get(reason) ?? m.set(reason, { files: 0, bytes: 0, paths: [] }).get(reason)!;
      r.files++;
      r.bytes += size;
      if (r.paths.length < 300) r.paths.push(path);
    };
    for (const d of plan.dropped) add(d.reason, `${sources[d.from.source]?.label}/${d.from.path}`, d.from.size);
    for (const d of plan.duplicates) add(d.reason.startsWith("another version") ? "another version of a tool's own script (the tool's copy is kept)" : "duplicates of files kept", `${sources[d.from.source]?.label}/${d.from.path}`, d.from.size);
    return [...m].map(([reason, r]) => ({ reason, ...r })).sort((a, b) => b.bytes - a.bytes);
  });
  const moved = $derived(plan?.copies.filter((c) => c.note) ?? []);

  const ISL = "rounded-xl border border-divider bg-surface shadow-card";
  const BTN =
    "rounded-lg border border-divider bg-surface px-3 py-1.5 text-[13px] font-medium text-foreground shadow-card transition hover:border-accent/50 disabled:cursor-not-allowed disabled:opacity-45";
  const BTN_PRIMARY =
    "rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white shadow-card transition hover:bg-accent-muted disabled:cursor-not-allowed disabled:opacity-45";
</script>

<div class="h-full overflow-y-auto bg-base text-foreground">
  <div class="mx-auto max-w-5xl space-y-4 px-8 py-7">
    <div>
      <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Utilities</p>
      <h2 class="mt-1 text-2xl font-semibold tracking-tight">Data bundle builder</h2>
      <p class="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-muted">
        Merge a BMW install and SP-Daten sets (folders or zips) into one minimal data folder: what PROBE reads, once.
        Programs, drivers, documentation and duplicates are left out. Nothing is written until you choose an output, and
        the result carries <span class="font-mono">csfs-manifest.json</span>, so it can be served over HTTP as it is.
      </p>
    </div>

    {#if !canPickFolders}
      <p class="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
        This needs a Chromium-based browser (Chrome, Edge, Opera) to open and write folders. On another browser, use
        <span class="font-mono">probe data bundle</span> from the command line.
      </p>
    {/if}

    <!-- 1. Sources -->
    <section class="{ISL} p-5">
      <h3 class="text-[14px] font-semibold">1 · Sources</h3>
      <p class="mt-0.5 text-[12px] text-faint">The base first (a Standard Tools install), then anything to merge in: more installs, SP-Daten sets, zips.</p>
      {#if sources.length}
        <ul class="mt-3 divide-y divide-divider rounded-lg border border-divider">
          {#each sources as s, i (i + s.label)}
            {@const kinds = plan?.sources[i]?.kinds}
            <li class="flex items-center gap-3 px-3 py-2 text-[13px]">
              <span class="rounded-md bg-elevated px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">{i === 0 ? "base" : "add"}</span>
              <span class="font-mono">{s.label}</span>
              <span class="text-[11px] text-faint">{s.kind === "zip" ? "zip" : s.kind === "current" ? "current data (read-only)" : "folder"}</span>
              {#if kinds}<span class="truncate text-[12px] text-muted">{kinds.join(" · ")}</span>{/if}
              <span class="flex-1"></span>
              <button type="button" class="text-[12px] text-faint hover:text-foreground" disabled={busy} onclick={() => removeSource(i)}>Remove</button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" class={sources.length ? BTN : BTN_PRIMARY} disabled={!canPickFolders || busy} onclick={() => void addFolder(sources.length === 0)}>
          {sources.length ? "Add a folder…" : "Open the base folder…"}
        </button>
        <label class="{BTN} {busy ? 'pointer-events-none opacity-45' : 'cursor-pointer'}">
          Add a zip…
          <input type="file" accept=".zip,application/zip" multiple class="hidden" onchange={(e) => void addZip(e)} />
        </label>
        {#if !sources.length && dataSource.root}
          <button type="button" class={BTN} onclick={useCurrent} title="Read-only: write the bundle to a new folder or a zip">Use my current data ({dataSource.label})</button>
        {/if}
        <span class="flex-1"></span>
        <button type="button" class={BTN_PRIMARY} disabled={!sources.length || busy} onclick={() => void analyse()}>{plan ? "Analyse again" : "Analyse"}</button>
      </div>
    </section>

    {#if status}
      <div class="{ISL} px-5 py-3">
        <div class="flex items-center gap-3 text-[13px]">
          <span class="h-2 w-2 animate-pulse rounded-full bg-accent"></span>
          <span class="flex-1">{status}</span>
          {#if progress}<span class="font-mono text-[12px] text-muted">{progress.done.toLocaleString()}{progress.total ? ` / ${progress.total.toLocaleString()}` : ""}</span>{/if}
          {#if abort}<button type="button" class="text-[12px] text-muted hover:text-foreground" onclick={() => abort?.abort()}>Cancel</button>{/if}
        </div>
        {#if progress?.total}
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated"><div class="h-full rounded-full bg-accent transition-[width]" style="width: {Math.round((progress.done / progress.total) * 100)}%"></div></div>
        {/if}
      </div>
    {/if}
    {#if error}<p class="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-[13px] text-red-800 dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300">{error}</p>{/if}
    {#if done}
      <div class="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
        <span class="min-w-0 flex-1">{done.text}</span>
        {#if done.handle}<button type="button" class={BTN_PRIMARY} onclick={() => void useDataFolder(done!.handle!)}>Use it as my data</button>{/if}
      </div>
    {/if}

    {#if plan}
      <!-- 2. Overview -->
      <section class="{ISL} p-5">
        <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h3 class="text-[14px] font-semibold">2 · What will happen</h3>
          <span class="text-[13px] text-muted">
            {plan.totals.inFiles.toLocaleString()} files, {mb(plan.totals.inBytes)} →
            <span class="font-semibold text-foreground">{plan.totals.outFiles.toLocaleString()} files, {mb(plan.totals.outBytes)}</span>
            <span class="text-emerald-600 dark:text-emerald-400">({Math.round((1 - plan.totals.outBytes / Math.max(1, plan.totals.inBytes)) * 100)}% smaller)</span>
          </span>
        </div>

        {#if plan.spSets.length}
          <p class="mt-3 text-[13px]">
            <span class="text-muted">SP-Daten sets, one folder each:</span>
            {#each plan.spSets as s, i (i)}<span class="ml-2 rounded-md bg-elevated px-2 py-0.5 font-mono text-[12px]">{s.name}{s.chassis ? ` · ${s.chassis}` : ""}</span>{/each}
          </p>
        {/if}

        <table class="mt-4 w-full text-[13px]">
          <thead><tr class="text-left text-[11px] uppercase tracking-wider text-faint"><th class="pb-1 font-semibold">Area</th><th class="pb-1 text-right font-semibold">Kept</th><th class="pb-1 text-right font-semibold">Left out</th></tr></thead>
          <tbody>
            {#each Object.entries(plan.byArea).filter(([, t]) => t.keptFiles || t.leftFiles) as [area, t] (area)}
              <tr class="border-t border-divider">
                <td class="py-1.5">{area}</td>
                <td class="py-1.5 text-right font-mono text-[12px]">{t.keptFiles.toLocaleString()} · {mb(t.keptBytes)}</td>
                <td class="py-1.5 text-right font-mono text-[12px] text-muted">{t.leftFiles.toLocaleString()} · {mb(t.leftBytes)}</td>
              </tr>
            {/each}
          </tbody>
        </table>

        <h4 class="mt-5 text-[12px] font-semibold uppercase tracking-wider text-faint">Left out</h4>
        <ul class="mt-1">
          {#each leftByReason as r (r.reason)}
            <li>
              <details class="group">
                <summary class="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1 text-[13px] hover:bg-elevated">
                  <span class="w-28 shrink-0 text-right font-mono text-[12px] text-muted">{mb(r.bytes)}</span>
                  <span class="w-24 shrink-0 text-right font-mono text-[12px] text-faint">{r.files.toLocaleString()} files</span>
                  <span class="min-w-0 flex-1">{r.reason}</span>
                </summary>
                <ul class="mb-2 ml-[13.5rem] max-h-56 overflow-y-auto font-mono text-[11px] text-faint">
                  {#each r.paths as p (p)}<li class="truncate">{p}</li>{/each}
                  {#if r.files > r.paths.length}<li>… and {(r.files - r.paths.length).toLocaleString()} more</li>{/if}
                </ul>
              </details>
            </li>
          {/each}
        </ul>

        {#if moved.length}
          <details class="mt-3">
            <summary class="cursor-pointer text-[13px] text-muted">{moved.length.toLocaleString()} scripts move to where their format belongs (v1 → NCSEXPER/SGDAT, v2–5 → EC-APPS/INPA/SGDAT)</summary>
            <ul class="mt-1 max-h-56 overflow-y-auto font-mono text-[11px] text-faint">
              {#each moved.slice(0, 300) as c (c.target)}<li class="truncate">{sources[c.from.source]?.label}/{c.from.path} → {c.target}</li>{/each}
            </ul>
          </details>
        {/if}

        {#if plan.conflicts.length}
          <h4 class="mt-5 text-[12px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">Conflicts: same file, different content ({plan.conflicts.length})</h4>
          <p class="text-[12px] text-faint">Pick the version to keep, then Analyse again.</p>
          <ul class="mt-2 space-y-2">
            {#each plan.conflicts as c (c.target)}
              {@const pick = choices.get(c.target.toLowerCase()) ?? c.chosen}
              <li class="rounded-lg border border-divider px-3 py-2 text-[13px]">
                <span class="font-mono">{c.target}</span>
                <div class="mt-1 flex flex-col gap-1">
                  {#each c.candidates as f, i (i)}
                    <label class="flex items-center gap-2 text-[12px]"><input type="radio" class="accent-accent" name={c.target} checked={pick === i} onchange={() => choose(c.target, i)} /><span class="font-mono">{sources[f.source]?.label}/{f.path}</span><span class="text-faint">{mb(f.size)}</span></label>
                  {/each}
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>

      <!-- 3. Output -->
      <section class="{ISL} p-5">
        <h3 class="text-[14px] font-semibold">3 · Write it</h3>
        <div class="mt-3 grid gap-3 md:grid-cols-3">
          <div class="rounded-lg border border-divider p-3">
            <p class="text-[13px] font-medium">To a new folder</p>
            <p class="mt-0.5 text-[12px] text-faint">Pick an empty folder. Your sources aren't touched.</p>
            <button type="button" class="{BTN_PRIMARY} mt-3" disabled={busy || !canPickFolders} onclick={() => void toFolder()}>Choose a folder…</button>
          </div>
          <div class="rounded-lg border border-divider p-3">
            <p class="text-[13px] font-medium">As a zip</p>
            <p class="mt-0.5 text-[12px] text-faint">One file to keep or import{plan.totals.outBytes > 4e9 ? "; over 4 GB, use a folder instead" : ""}.</p>
            <button type="button" class="{BTN} mt-3" disabled={busy || !canSaveFiles || plan.totals.outBytes > 4e9} onclick={() => void toZip()}>Save a zip…</button>
          </div>
          <div class="rounded-lg border border-red-200 p-3 dark:border-red-500/30">
            <p class="text-[13px] font-medium">Clean up the base in place</p>
            <p class="mt-0.5 text-[12px] text-faint">Turns {sources[0]?.label ?? "the base"} itself into the bundle: files are added and removed there.</p>
            <button type="button" class="{BTN} mt-3" disabled={busy || sources[0]?.kind !== "folder"} title={sources[0]?.kind !== "folder" ? "Only a base opened as a folder can be cleaned up in place" : undefined} onclick={() => void prepareInPlace()}>Review the changes…</button>
          </div>
        </div>

        {#if inPlace}
          <div class="mt-4 rounded-lg border border-red-300 bg-red-50/60 p-4 text-[13px] dark:border-red-500/30 dark:bg-red-950/20">
            <p class="font-medium text-red-800 dark:text-red-300">
              In {sources[0]?.label}: {inPlace.writes.length.toLocaleString()} files written, {inPlace.deletes.length.toLocaleString()} files removed. This can't be undone.
            </p>
            <details class="mt-2">
              <summary class="cursor-pointer text-[12px] text-muted">The files removed</summary>
              <ul class="mt-1 max-h-56 overflow-y-auto font-mono text-[11px] text-faint">
                {#each inPlace.deletes.slice(0, 500) as p (p)}<li class="truncate">{p}</li>{/each}
                {#if inPlace.deletes.length > 500}<li>… and {(inPlace.deletes.length - 500).toLocaleString()} more</li>{/if}
              </ul>
            </details>
            <label class="mt-3 flex items-center gap-2"><input type="checkbox" class="accent-accent" bind:checked={inPlaceOk} /> I have a copy of this folder, or don't need one.</label>
            <div class="mt-3 flex gap-2">
              <button type="button" class="rounded-lg bg-red-600 px-3.5 py-1.5 text-[13px] font-medium text-white shadow-card hover:bg-red-700 disabled:opacity-45" disabled={!inPlaceOk || busy} onclick={() => void runInPlace()}>Clean up {sources[0]?.label}</button>
              <button type="button" class={BTN} onclick={() => (inPlace = null)}>Cancel</button>
            </div>
          </div>
        {/if}
      </section>
    {/if}
  </div>
</div>
