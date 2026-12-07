<script lang="ts">
  /**
   * Utilities → INPA script patcher. Open an IPO (from the data folder or a dropped file), see its constants and its
   * header strings (menu labels, LINE names) with what each is used for, change values, apply community
   * `.patch.yaml` files, then download the patched IPO, save the changes as a patch, or try it in Diagnose.
   *
   * One edit set over the original IPO: typed changes and applied patches merge into it. A patch is validated by the
   * real `applyPatches` against the original (checksum, types, codepage) and its effective edits are merged; the
   * download is built the same way, from a patch of the whole edit set, so it goes through exactly the code the CLI
   * uses. Patches never touch bytecode, only constant values and header strings.
   */
  import { bytesFile } from "@emdzej/csfs-core";
  import { parseIpo } from "@emdzej/probe-inpa-parser";
  import { ValueType } from "@emdzej/probe-inpa-core";
  import {
    analyseUsage,
    applyPatches,
    computeChecksum,
    constantTypeFor,
    findUnmappable,
    headerKey,
    patchFromEdits,
    patchFromYaml,
    patchToYaml,
    typeLabel,
    usageNote,
    walkIpo,
    type ConstUsage,
    type ConstValue,
    type ConstantRecord,
    type HeaderRecord,
    type PatchDocument,
    type WalkResult,
  } from "@emdzej/probe-inpa-patch";
  import type { IpoEntry } from "@emdzej/probe-inpa-web-provider";
  import { app } from "./lib/state.svelte";
  import { followDataSource } from "../../shared/data-source.svelte";
  import { mountInpaInstall } from "./lib/install-mount";
  import FileDrop from "../../shared/FileDrop.svelte";

  const CODEPAGE = "cp1252"; // what INPA reads every .ipo as

  // The data folder's scripts come from INPA's install mount, as in the IPS editor.
  $effect(() => {
    followDataSource(
      "inpa",
      mountInpaInstall,
      () => {
        app.install = null;
      },
      (m) => (app.error = m),
    );
  });

  interface Loaded {
    name: string;
    origin: string;
    walk: WalkResult;
    usage: Map<number, ConstUsage>;
  }

  let loaded = $state.raw<Loaded | null>(null);
  let edits = $state.raw<Map<number, ConstValue>>(new Map());
  let headerEdits = $state.raw<Map<string, string>>(new Map());
  let applied = $state<string[]>([]);
  let note = $state<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);
  let pendingPatch = $state.raw<{ doc: PatchDocument; file: string } | null>(null);
  let busy = $state(false);

  // Source list
  let listFilter = $state("");
  const scripts = $derived(
    app.ipoFiles.filter((e) => e.name.toLowerCase().includes(listFilter.trim().toLowerCase())).slice(0, 400),
  );

  // Table
  type Mode = "screen" | "strings" | "all";
  let mode = $state<Mode>("screen");
  let query = $state("");
  let limit = $state(300);

  async function load(name: string, origin: string, bytes: Uint8Array): Promise<void> {
    note = null;
    pendingPatch = null;
    try {
      const walk = walkIpo(bytes, CODEPAGE);
      let usage = new Map<number, ConstUsage>();
      try {
        usage = analyseUsage(parseIpo(bytes));
      } catch {
        // Usage is a hint; an IPO the analyser can't follow still edits fine.
      }
      loaded = { name, origin, walk, usage };
      edits = new Map();
      headerEdits = new Map();
      applied = [];
      limit = 300;
    } catch (err) {
      loaded = null;
      note = { kind: "err", text: `Can't open ${name}: ${why(bytes, err)}` };
    }
  }

  /** The cases real installs have, in words; anything else as the walker said it. */
  function why(bytes: Uint8Array, err: unknown): string {
    const msg = err instanceof Error ? err.message : String(err);
    if (bytes.length < 16) return `the file is empty (${bytes.length} bytes), a placeholder in the install.`;
    if (/not an IPO file/.test(msg)) return "it isn't a compiled INPA or NCS script (no IPO header); some installs have text files named .ipo.";
    if (/no Constant Data block/.test(msg)) return "it has no constants to edit.";
    return msg;
  }

  async function openEntry(e: IpoEntry): Promise<void> {
    busy = true;
    try {
      const file = await e.open();
      await load(e.name, e.origin, new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      note = { kind: "err", text: err instanceof Error ? err.message : String(err) };
    } finally {
      busy = false;
    }
  }

  async function openFile(f: File): Promise<void> {
    await load(f.name, "file", new Uint8Array(await f.arrayBuffer()));
  }

  // Rows
  const original = (c: ConstantRecord): ConstValue => c.value;
  const current = (c: ConstantRecord): ConstValue => (edits.has(c.index) ? edits.get(c.index)! : c.value);
  const editable = (c: ConstantRecord): boolean => constantTypeFor(c.type) !== undefined;

  function matches(text: string): boolean {
    const q = query.trim().toLowerCase();
    return !q || text.toLowerCase().includes(q);
  }

  const rows = $derived.by(() => {
    if (!loaded) return [];
    return loaded.walk.constants.filter((c) => {
      if (!editable(c)) return false;
      const u = loaded!.usage.get(c.index);
      if (mode === "screen" && !(c.type === ValueType.String && u?.kind === "ui")) return false;
      if (mode === "strings" && c.type !== ValueType.String) return false;
      return matches(`${c.index} ${String(c.value)} ${String(current(c))}`);
    });
  });
  const headers = $derived(
    (loaded?.walk.headers ?? []).filter((h) => matches(`${h.parent} ${h.value} ${headerEdits.get(headerKey(h)) ?? ""}`)),
  );
  const changeCount = $derived(edits.size + headerEdits.size);

  function setConst(c: ConstantRecord, raw: string | boolean): void {
    let v: ConstValue;
    if (typeof raw === "boolean") v = raw;
    else if (c.type === ValueType.String) v = raw;
    else {
      const n = Number(raw);
      if (!Number.isFinite(n)) return;
      v = c.type === ValueType.Real ? n : Math.trunc(n);
    }
    const next = new Map(edits);
    if (v === original(c)) next.delete(c.index);
    else next.set(c.index, v);
    edits = next;
  }

  function setHeader(h: HeaderRecord, value: string): void {
    const key = headerKey(h);
    const next = new Map(headerEdits);
    if (value === h.value) next.delete(key);
    else next.set(key, value);
    headerEdits = next;
  }

  const unmappable = (v: ConstValue): string | null =>
    typeof v === "string" ? (findUnmappable(v, CODEPAGE)?.char ?? null) : null;

  // Patches
  async function onPatchFile(f: File): Promise<void> {
    if (!loaded) return;
    note = null;
    let doc: PatchDocument;
    try {
      doc = patchFromYaml(await f.text());
    } catch (err) {
      note = { kind: "err", text: `${f.name} isn't a patch file: ${err instanceof Error ? err.message : String(err)}` };
      return;
    }
    const sameChecksum = doc.original.checksum.value === computeChecksum(loaded.walk.bytes).value;
    if (!sameChecksum) {
      // Made for another version of the script: the indices may point at different constants. The user decides.
      pendingPatch = { doc, file: f.name };
      return;
    }
    merge(doc, f.name, false);
  }

  function merge(doc: PatchDocument, file: string, ignoreChecksum: boolean): void {
    if (!loaded) return;
    pendingPatch = null;
    try {
      // Validation is the real thing: apply it to the original and take what it changed.
      const result = applyPatches(loaded.walk, { patches: [doc], ignoreChecksum });
      const nextEdits = new Map(edits);
      for (const [i, v] of result.effectiveEdits) {
        const c = loaded.walk.constants.find((k) => k.index === i);
        if (c && v === c.value) nextEdits.delete(i);
        else nextEdits.set(i, v);
      }
      const nextHeaders = new Map(headerEdits);
      for (const [k, v] of result.effectiveHeaderEdits) nextHeaders.set(k, v);
      edits = nextEdits;
      headerEdits = nextHeaders;
      applied = [...applied, file];
      const n = result.effectiveEdits.size + result.effectiveHeaderEdits.size;
      const nameNote =
        doc.original.name.toLowerCase() !== loaded.name.toLowerCase() ? ` It was written for ${doc.original.name}.` : "";
      note = {
        kind: result.warnings.length || ignoreChecksum || nameNote ? "warn" : "ok",
        text: `${file}: ${n} value${n === 1 ? "" : "s"} applied.${nameNote}${result.warnings.length ? " " + result.warnings.join(" ") : ""}`,
      };
    } catch (err) {
      note = { kind: "err", text: `${file} can't be applied: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // Output
  function editsPatch(): PatchDocument {
    return patchFromEdits(loaded!.walk, edits, {
      name: loaded!.name,
      location: "inpa",
      targetEncoding: CODEPAGE,
      headerEdits,
    });
  }

  function patchedBytes(): Uint8Array {
    return applyPatches(loaded!.walk, { patches: [editsPatch()] }).bytes;
  }

  function download(bytes: Uint8Array | string, name: string, type: string): void {
    const blob = new Blob([typeof bytes === "string" ? bytes : bytes.slice().buffer], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function onDownloadIpo(): void {
    try {
      download(patchedBytes(), loaded!.name, "application/octet-stream");
    } catch (err) {
      note = { kind: "err", text: err instanceof Error ? err.message : String(err) };
    }
  }

  function onSavePatch(): void {
    const base = loaded!.name.replace(/\.ipo$/i, "");
    download(patchToYaml(editsPatch()), `${base}.patch.yaml`, "application/yaml");
  }

  /** Run the patched script on the Diagnose tab, from memory: the install isn't touched. */
  function onTry(): void {
    try {
      const bytes = patchedBytes();
      const name = loaded!.name;
      const entry: IpoEntry = {
        name,
        origin: loaded!.origin === "file" ? "SGDAT" : loaded!.origin,
        open: async () => bytesFile(`/${name}`, bytes),
        handle: { arrayBuffer: async () => bytes.slice().buffer },
      };
      app.selectedIpo = entry;
      location.hash = "#/inpa";
    } catch (err) {
      note = { kind: "err", text: err instanceof Error ? err.message : String(err) };
    }
  }

  function revertAll(): void {
    edits = new Map();
    headerEdits = new Map();
    applied = [];
    note = null;
  }

  const ISL = "rounded-xl border border-divider bg-surface shadow-card";
  const BTN =
    "rounded-lg border border-divider bg-surface px-3 py-1.5 text-[13px] font-medium text-foreground shadow-card transition hover:border-accent/50 disabled:cursor-not-allowed disabled:opacity-45";
  const BTN_PRIMARY =
    "rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white shadow-card transition hover:bg-accent-muted disabled:cursor-not-allowed disabled:opacity-45";
</script>

<div class="flex h-full gap-3 bg-base p-3 text-foreground">
  <!-- Sources -->
  <aside class="flex w-72 shrink-0 flex-col overflow-hidden {ISL}">
    <div class="border-b border-divider p-3">
      <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Open a script</p>
      <div class="mt-2">
        <FileDrop accept=".ipo" label="Drop an .IPO" hint=".ipo" onfile={(f) => void openFile(f)} />
      </div>
    </div>
    <div class="border-b border-divider p-2">
      <input type="search" bind:value={listFilter} placeholder="Scripts in your data…" class="w-full rounded-lg bg-elevated px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/30" />
    </div>
    <ul class="min-h-0 flex-1 overflow-y-auto p-1 text-[13px]">
      {#if app.ipoFiles.length === 0}
        <li class="px-2 py-2 text-[12px] text-faint">Pick a data folder (header) to list its scripts, or drop a file above.</li>
      {/if}
      {#each scripts as e (e.origin + e.name)}
        <li>
          <button
            type="button"
            class="flex w-full items-baseline justify-between gap-2 rounded-md px-2 py-1 text-left transition hover:bg-elevated {loaded?.name === e.name && loaded?.origin === e.origin
              ? 'bg-accent/10 text-accent'
              : ''}"
            disabled={busy}
            onclick={() => void openEntry(e)}
            ><span class="truncate font-mono">{e.name}</span><span class="text-[10px] text-faint">{e.origin}</span></button
          >
        </li>
      {/each}
    </ul>
  </aside>

  <!-- Editor -->
  <section class="flex min-w-0 flex-1 flex-col overflow-hidden {ISL}">
    {#if !loaded}
      <div class="flex flex-1 items-center justify-center p-8">
        <div class="max-w-md text-center">
          <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Utilities</p>
          <h2 class="mt-1 text-2xl font-semibold tracking-tight">INPA script patcher</h2>
          <p class="mt-2 text-[13px] leading-relaxed text-muted">
            Translate labels, fix texts and tweak constants in an INPA script, or apply a community patch. Only values
            change, never the code; try the result in Diagnose or download it.
          </p>
          <a class="mt-3 inline-block text-[13px] text-accent hover:underline" href="https://github.com/emdzej/ipo-community-patches" target="_blank" rel="noopener noreferrer">IPO community patches ↗</a>
          {#if note}<p class="mt-4 text-[13px] text-red-600 dark:text-red-400">{note.text}</p>{/if}
        </div>
      </div>
    {:else}
      <!-- Toolbar -->
      <header class="flex flex-wrap items-center gap-3 border-b border-divider px-4 py-3">
        <div class="min-w-0">
          <h2 class="truncate font-mono text-[15px] font-semibold">{loaded.name}</h2>
          <p class="text-[11px] text-faint">
            {loaded.origin === "file" ? "dropped file" : loaded.origin} · {loaded.walk.constants.length} constants ·
            {loaded.walk.headers?.length ?? 0} labels · {CODEPAGE}
            {#if changeCount}· <span class="font-medium text-amber-600 dark:text-amber-400">{changeCount} changed</span>{/if}
          </p>
        </div>
        <span class="flex-1"></span>
        <label class="{BTN} cursor-pointer">
          Apply patch…
          <input type="file" accept=".yaml,.yml" class="hidden" onchange={(e) => {
            const input = e.currentTarget as HTMLInputElement;
            const f = input.files?.[0];
            input.value = "";
            if (f) void onPatchFile(f);
          }} />
        </label>
        <button type="button" class={BTN} disabled={!changeCount} onclick={onSavePatch}>Save as patch</button>
        <button type="button" class={BTN} disabled={!changeCount} onclick={onDownloadIpo}>Download .IPO</button>
        <button type="button" class={BTN_PRIMARY} onclick={onTry} title="Run the patched script on the Diagnose tab; nothing is saved">Try in Diagnose</button>
      </header>

      {#if pendingPatch}
        <div class="flex flex-wrap items-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
          <span class="min-w-0 flex-1">
            <span class="font-medium">{pendingPatch.file}</span> was made for a different version of
            <span class="font-mono">{pendingPatch.doc.original.name}</span> (the checksum doesn't match), so its values may land
            on the wrong constants.
          </span>
          <button type="button" class={BTN} onclick={() => merge(pendingPatch!.doc, pendingPatch!.file, true)}>Apply anyway</button>
          <button type="button" class="text-[12px] text-muted hover:text-foreground" onclick={() => (pendingPatch = null)}>Cancel</button>
        </div>
      {/if}
      {#if note}
        <div
          class="flex items-start gap-3 border-b px-4 py-2 text-[13px] {note.kind === 'ok'
            ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200'
            : note.kind === 'warn'
              ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200'
              : 'border-red-300 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300'}"
        >
          <span class="min-w-0 flex-1 break-words">{note.text}</span>
          <button type="button" class="text-[12px] opacity-70 hover:opacity-100" onclick={() => (note = null)}>Dismiss</button>
        </div>
      {/if}

      <!-- Filter -->
      <div class="flex flex-wrap items-center gap-3 border-b border-divider px-4 py-2">
        <div class="inline-flex gap-0.5 rounded-lg bg-elevated p-0.5" role="radiogroup" aria-label="Show">
          {#each [["screen", "Screen text"], ["strings", "All strings"], ["all", "Everything"]] as [m, label] (m)}
            <button type="button" role="radio" aria-checked={mode === m} class="rounded-md px-2.5 py-1 text-[12px] font-medium transition {mode === m ? 'bg-surface text-foreground shadow-card' : 'text-muted hover:text-foreground'}" onclick={() => (mode = m as Mode)}>{label}</button>
          {/each}
        </div>
        <input type="search" bind:value={query} placeholder="Find a value or index…" class="min-w-0 flex-1 rounded-lg bg-elevated px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/30" />
        {#if applied.length}<span class="text-[11px] text-faint" title={applied.join(", ")}>{applied.length} patch{applied.length === 1 ? "" : "es"} applied</span>{/if}
        {#if changeCount}<button type="button" class="text-[12px] text-muted hover:text-foreground" onclick={revertAll}>Revert all</button>{/if}
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <!-- Header strings: menu item labels and LINE names. Always screen text. -->
        {#if headers.length && mode !== "all"}
          <h3 class="sticky top-0 z-10 bg-surface/95 px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Menu labels and line names</h3>
          <ul class="px-2">
            {#each headers as h (headerKey(h))}
              {@const key = headerKey(h)}
              {@const value = headerEdits.get(key) ?? h.value}
              {@const bad = unmappable(value)}
              <li class="grid grid-cols-[11rem_minmax(0,1fr)] items-center gap-3 rounded-md px-2 py-1 {headerEdits.has(key) ? 'bg-amber-500/[0.06]' : ''}">
                <span class="truncate font-mono text-[11px] text-faint" title={key}>{h.kind === "line" ? `line ${h.slot}` : `F${h.slot}`} · {h.parent}</span>
                <span class="min-w-0">
                  <input class="w-full rounded-md border px-2 py-1 font-mono text-[13px] outline-none focus:border-accent {headerEdits.has(key) ? 'border-amber-400/60 bg-amber-50/40 dark:bg-amber-950/20' : 'border-transparent bg-transparent hover:border-divider'}" value={value} oninput={(e) => setHeader(h, (e.currentTarget as HTMLInputElement).value)} />
                  {#if headerEdits.has(key)}<span class="flex items-center gap-2 px-2 text-[11px] text-faint"><span class="truncate">was: {h.value}</span><button type="button" class="shrink-0 hover:text-foreground" onclick={() => setHeader(h, h.value)}>revert</button></span>{/if}
                  {#if bad}<span class="block px-2 text-[11px] text-red-600 dark:text-red-400">“{bad}” can't be stored in {CODEPAGE}</span>{/if}
                </span>
              </li>
            {/each}
          </ul>
        {/if}

        <h3 class="sticky top-0 z-10 bg-surface/95 px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
          Constants <span class="font-normal normal-case tracking-normal">({rows.length})</span>
        </h3>
        <ul class="px-2 pb-3">
          {#each rows.slice(0, limit) as c (c.index)}
            {@const u = loaded.usage.get(c.index)}
            {@const value = current(c)}
            {@const changed = edits.has(c.index)}
            {@const bad = unmappable(value)}
            <li class="grid grid-cols-[11rem_minmax(0,1fr)] items-start gap-3 rounded-md px-2 py-1 {changed ? 'bg-amber-500/[0.06]' : ''}">
              <span class="pt-1.5 font-mono text-[11px] text-faint">
                #{c.index} · {typeLabel(c.type)}
                {#if u && u.kind === "api"}<span class="ml-1 rounded bg-red-500/10 px-1 text-red-600 dark:text-red-400" title="Used by EDIABAS calls or comparisons: changing it can break the script">api</span>{/if}
                {#if u}<span class="block truncate text-[10px]" title={usageNote(u)}>{usageNote(u)}</span>{/if}
              </span>
              <span class="min-w-0">
                {#if c.type === ValueType.Bool}
                  <label class="flex items-center gap-2 py-1 text-[13px]"><input type="checkbox" checked={value === true} onchange={(e) => setConst(c, (e.currentTarget as HTMLInputElement).checked)} class="accent-accent" /> {value ? "true" : "false"}</label>
                {:else if c.type === ValueType.String}
                  <input class="w-full rounded-md border px-2 py-1 font-mono text-[13px] outline-none focus:border-accent {changed ? 'border-amber-400/60 bg-amber-50/40 dark:bg-amber-950/20' : 'border-transparent bg-transparent hover:border-divider'}" value={String(value)} oninput={(e) => setConst(c, (e.currentTarget as HTMLInputElement).value)} />
                {:else}
                  <input type="number" step={c.type === ValueType.Real ? "any" : "1"} class="w-48 rounded-md border px-2 py-1 font-mono text-[13px] outline-none focus:border-accent {changed ? 'border-amber-400/60 bg-amber-50/40 dark:bg-amber-950/20' : 'border-transparent bg-transparent hover:border-divider'}" value={String(value)} onchange={(e) => setConst(c, (e.currentTarget as HTMLInputElement).value)} />
                {/if}
                {#if changed}
                  <span class="flex items-center gap-2 px-2 text-[11px] text-faint"><span class="truncate">was: {String(original(c))}</span><button type="button" class="shrink-0 hover:text-foreground" onclick={() => setConst(c, typeof original(c) === "boolean" ? (original(c) as boolean) : String(original(c)))}>revert</button></span>
                {/if}
                {#if bad}<span class="block px-2 text-[11px] text-red-600 dark:text-red-400">“{bad}” can't be stored in {CODEPAGE}</span>{/if}
              </span>
            </li>
          {/each}
        </ul>
        {#if rows.length > limit}
          <div class="px-4 pb-4"><button type="button" class={BTN} onclick={() => (limit += 300)}>Show {Math.min(300, rows.length - limit)} more</button></div>
        {/if}
        {#if rows.length === 0 && !headers.length}
          <p class="px-4 py-6 text-[13px] text-faint">{mode === "screen" ? "No screen text found by the usage analysis; try All strings." : "Nothing matches."}</p>
        {/if}
      </div>
    {/if}
  </section>
</div>
