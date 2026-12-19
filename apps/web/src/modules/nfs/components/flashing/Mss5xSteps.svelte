<script lang="ts">
  import { Badge, Button, Checkbox, Dialog, FileDrop, Notice, Segmented, Select } from "@emdzej/bimmerz-ui";
  import {
    MSS5X_VARIANTS,
    analyseFullImage,
    backupKind,
    checkDataCrcs,
    correctProgramChecksum,
    isFullImage,
    programBackupChecksums,
    correctProgramBackup,
    splitDataBackup,
    writeSetFromFullImage,
    type FullImageAnalysis,
    writeSetFromBackup,
    writeSetFromBmwFile,
    type Mss5xBlock,
    type Mss5xWriteResult,
    type Mss5xWriteSet,
    type DataCrcCheck,
  } from "@emdzej/probe-nfs-mss5x";
  import { lineProblem } from "./LineStatus.svelte";
  import Step from "./Step.svelte";
  import RunStatus from "./RunStatus.svelte";
  import { OPTS } from "./styles";
  import { backup, fullRead, identify, lineBusy, mss, program } from "../../lib/mss5x-session.svelte";

  const connected = $derived(lineProblem() === null);
  const busy = $derived(lineBusy());

  const ecu = $derived(mss.ecu);
  const progress = $derived(
    mss.progress
      ? {
          stage: mss.progress.stage,
          message:
            mss.progress.done !== undefined && mss.progress.total
              ? `${mss.progress.message} · ${mss.progress.done.toLocaleString()} of ${mss.progress.total.toLocaleString()} bytes`
              : mss.progress.message,
          fraction: mss.progress.total ? (mss.progress.done ?? 0) / mss.progress.total : undefined,
        }
      : null,
  );

  // ── backup ──
  let backupWhat: Mss5xBlock = $state("data");
  let lastBackup: { name: string; size: number } | null = $state(null);

  function save(bytes: Uint8Array, name: string) {
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    const url = URL.createObjectURL(new Blob([ab], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function saveLog() {
    const text = mss.log.join("\n") + "\n";
    save(new TextEncoder().encode(text), `${ecu?.variant ?? "mss5x"}-ds2-log.txt`);
  }

  async function handleBackup() {
    if (!ecu) return;
    const bytes = await backup(backupWhat, ecu.variant === "MSS54HP" ? undefined : 1);
    if (!bytes) return;
    const name = `${ecu.variant}${ecu.csl ? "-CSL" : ""}_${ecu.reference}_${backupWhat}.bin`;
    save(bytes, name);
    lastBackup = { name, size: bytes.length };
  }

  // ── experimental full read ──
  let fullResult = $state<{ name: string; size: number; layoutOk: boolean } | null>(null);

  async function handleFullRead() {
    if (!ecu) return;
    const img = await fullRead();
    if (!img) return;
    const out = new Uint8Array(img.master.length + img.slave.length);
    out.set(img.master);
    out.set(img.slave, img.master.length);
    const name = `${ecu.variant}${ecu.csl ? "-CSL" : ""}_${ecu.reference}_full.bin`;
    save(out, name);
    const layoutOk = Object.values(img.layout).every((l) => l.program && l.data);
    fullResult = { name, size: out.length, layoutOk };
  }

  // ── write ──
  let file = $state<File | null>(null);
  let set = $state<Mss5xWriteSet | null>(null);
  let fileError = $state<string | null>(null);
  /** For a .bin backup: data CRC state, or both processors' program checksum state. */
  let backupNote = $state<{ kind: "data"; crcs: DataCrcCheck[] } | { kind: "program"; ok: boolean; readable: boolean } | null>(null);
  /** A program backup whose checksums are wrong, kept so it can be corrected. */
  let programBytes = $state<Uint8Array | null>(null);
  let fixBackupProgram = $state(true);
  /** A whole-flash image (a full read): what to write from it, and whether to correct the program checksum. */
  let fullBytes = $state<Uint8Array | null>(null);
  let fullAnalysis = $state<FullImageAnalysis | null>(null);
  let fullKind = $state<Mss5xBlock>("data");
  let fixProgram = $state(true);
  let fast = $state(false);
  let verify = $state(true);
  let confirmOpen = $state(false);
  let writeResult = $state<Mss5xWriteResult | null>(null);

  async function onFile(f: File) {
    file = f;
    set = null;
    fileError = null;
    writeResult = null;
    backupNote = null;
    programBytes = null;
    fullBytes = null;
    fullAnalysis = null;
    const bytes = new Uint8Array(await f.arrayBuffer());
    try {
      if (ecu && !/\.0(pa|da)$/i.test(f.name) && isFullImage(ecu.variant, bytes.length)) {
        fullAnalysis = analyseFullImage(ecu.variant, bytes);
        fullBytes = bytes; // the $effect below builds the write set
      } else if (/\.0(pa|da)$/i.test(f.name)) {
        set = writeSetFromBmwFile(bytes);
      } else {
        if (!ecu) throw new Error("Identify the DME first, so PROBE knows how to read a .bin backup.");
        if (!backupKind(ecu.variant, bytes.length)) {
          throw new Error(
            `${bytes.length.toLocaleString()} bytes is not a ${ecu.variant} backup or full read made by this page.`,
          );
        }
        set = writeSetFromBackup(ecu.variant, bytes, { csl: ecu.csl, reference: ecu.reference });
        if (set.kind === "data") {
          backupNote = { kind: "data", crcs: checkDataCrcs(splitDataBackup(bytes)) };
        } else {
          const c = programBackupChecksums(ecu.variant, bytes);
          const readable = c.every((x) => "ok" in x);
          backupNote = { kind: "program", ok: c.every((x) => "ok" in x && x.ok), readable };
          programBytes = bytes;
        }
      }
    } catch (err) {
      fileError = (err as Error).message;
    }
  }

  function clearFile() {
    file = null;
    set = null;
    fileError = null;
    writeResult = null;
    backupNote = null;
    programBytes = null;
    fullBytes = null;
    fullAnalysis = null;
  }

  /* A program backup with wrong checksums: corrected (both processors) when asked, else not writable. */
  $effect(() => {
    const b = programBytes;
    const note = backupNote;
    const fix = fixBackupProgram;
    if (!b || !ecu || note?.kind !== "program" || note.ok || !note.readable) return;
    try {
      set = fix ? writeSetFromBackup(ecu.variant, correctProgramBackup(ecu.variant, b), { csl: ecu.csl, reference: ecu.reference }) : null;
    } catch (err) {
      fileError = (err as Error).message;
    }
  });

  /* Rebuild the write set from a full read when the choice changes. */
  $effect(() => {
    const b = fullBytes;
    const kind = fullKind;
    const fix = fixProgram;
    if (!b || !ecu) return;
    set = null;
    fileError = null;
    try {
      let img = b;
      if (kind === "program" && fix) {
        img = b.slice();
        const half = img.length / 2;
        img.set(correctProgramChecksum(ecu.variant, img.subarray(0, half)), 0);
        img.set(correctProgramChecksum(ecu.variant, img.subarray(half)), half);
      }
      set = writeSetFromFullImage(ecu.variant, img, kind, { csl: ecu.csl, reference: ecu.reference });
    } catch (err) {
      fileError = (err as Error).message;
    }
  });

  const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");

  const mismatch = $derived(
    set && ecu && (set.variant !== ecu.variant || set.csl !== ecu.csl)
      ? `This file is for ${set.variant}${set.csl ? " (CSL)" : ""}, the DME is ${ecu.variant}${ecu.csl ? " (CSL)" : ""}.`
      : null,
  );
  const bytes = $derived(set ? set.segments.reduce((n, s) => n + s.data.length, 0) : 0);
  const kindWords = $derived(set?.kind === "program" ? "program" : "data");

  async function handleWrite() {
    if (!set) return;
    writeResult = await program(set, { fastBaud: fast ? 125000 : null, verify });
    confirmOpen = false;
  }

  const CHECKSUM_BITS: Array<[number, string]> = [
    [0, "boot (master)"],
    [1, "program (master)"],
    [2, "data (master)"],
    [4, "boot (slave)"],
    [5, "program (slave)"],
    [6, "data (slave)"],
  ];
  const checksumErrors = (bits: number) => CHECKSUM_BITS.filter(([b]) => bits & (1 << b)).map(([, t]) => t);
</script>

<Notice tone="warning" title="Programming is untested on a car">
  MSS52 / MSS54 support has been checked against BMW's own flash SGBD and a simulated DME, but not yet on a real MSS52, MSS54 or
  MSS54HP. Back up first, keep the battery on a charger, and send the DS2 log after every run.
</Notice>
<RunStatus {progress} error={mss.error} busy={mss.busy} />

<div class="divide-y divide-line rounded-xl border border-line bg-surface shadow-card">
  <Step n={1} title="Identify" description="Ident, programming reference and checksum state.">
    {#snippet action()}
      <Button variant="primary" disabled={!connected || busy} onclick={identify}>Identify DME</Button>
    {/snippet}
    {#snippet result()}
      {#if ecu}
        <dl class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {#each [["DME", `${ecu.variant}${ecu.csl ? " · CSL" : ""}`], ["Reference", ecu.reference], ["BMW part", ecu.ident.bmwPartNumber], ["HW / SW", `${ecu.ident.hardwareNumber} / ${ecu.ident.softwareNumber}`], ["Data set", ecu.data.datensatz ?? "—"], ["Used in", MSS5X_VARIANTS[ecu.variant].usedIn], ["Write block", `${ecu.maxWriteData} bytes`], ["Bauds", ecu.bauds.join(", ") || "—"]] as [k, v] (k)}
            <div class="rounded-lg bg-elevated px-3 py-2">
              <dt class="text-[10px] font-semibold uppercase tracking-wider text-faint">{k}</dt>
              <dd class="mt-0.5 truncate font-mono text-[13px] text-foreground">{v || "—"}</dd>
            </div>
          {/each}
        </dl>
        <div class="mt-3">
          {#if ecu.checksumStatus === 0}
            <Badge tone="success">Checksums OK</Badge>
          {:else}
            <Badge tone="error">Checksum errors: {checksumErrors(ecu.checksumStatus).join(", ")}</Badge>
          {/if}
        </div>
      {/if}
    {/snippet}
  </Step>

  <Step n={2} title="Back up" description="Read the program or data blocks of both processors to a .bin file.">
    {#snippet options()}
      <div class={OPTS}>
        <label class="flex items-center gap-2">
          Blocks
          <Select size="sm" bind:value={backupWhat} disabled={busy}>
            <option value="data">Data (calibration)</option>
            <option value="program">Program</option>
          </Select>
        </label>
        {#if !ecu}<span class="text-faint">Identify the DME first.</span>{/if}
      </div>
    {/snippet}
    {#snippet action()}
      <Button variant="secondary" disabled={!connected || busy || !ecu} onclick={handleBackup}>Back up</Button>
    {/snippet}
    {#snippet result()}
      {#if lastBackup}
        <p class="text-[12px] text-muted">
          Saved <span class="font-hex text-foreground">{lastBackup.name}</span> ({lastBackup.size.toLocaleString()} bytes)
        </p>
      {/if}
    {/snippet}
  </Step>

  <Step n={3} title="Program" description="Erase and write a BMW .0PA / .0DA file, or a backup or full read made on this page.">
    {#snippet options()}
      <FileDrop
        accept=".0pa,.0da,.bin"
        label="Drop a .0PA, .0DA, backup or full read"
        hint=".0PA program · .0DA data · .bin backup or full read"
        name={file?.name}
        size={file?.size}
        disabled={busy}
        onfile={onFile}
        onclear={clearFile}
      />
      {#if fullAnalysis}
        <div class="space-y-2 text-[12px] text-muted">
          <p>Full read of both processors. Checksums in this file:</p>
          <ul class="grid gap-1 sm:grid-cols-2">
            {#each fullAnalysis.data as c (c.cpu)}
              <li>
                <Badge tone={c.ok ? "success" : "warning"}>Data · {c.cpu}</Badge>
                {c.ok ? "matches" : `stored ${c.stored === null ? "none" : hex4(c.stored)}, content ${hex4(c.computed)}`}
              </li>
            {/each}
            {#each fullAnalysis.boot as c (c.cpu)}
              <li>
                <Badge tone={c.ok ? "success" : "warning"}>Boot · {c.cpu}</Badge>
                {c.ok ? "matches" : `stored ${hex4(c.stored)}, content ${hex4(c.computed)}`}
              </li>
            {/each}
            {#each fullAnalysis.program as p (p.cpu)}
              <li>
                {#if p.checksum}
                  <Badge tone={p.checksum.ok ? "success" : "warning"}>Program · {p.cpu}</Badge>
                  {p.checksum.ok ? "matches" : `stored ${hex4(p.checksum.stored)}, content ${hex4(p.checksum.computed)}`}
                {:else}
                  <Badge tone="error">Program · {p.cpu}</Badge> {p.error}
                {/if}
              </li>
            {/each}
          </ul>
          <div class={OPTS}>
            <Segmented
              label="Write from this file"
              bind:value={fullKind}
              disabled={busy}
              options={[
                { value: "data", label: "Data" },
                { value: "program", label: "Program" },
              ]}
            />
            {#if fullKind === "program"}
              <Checkbox bind:checked={fixProgram} disabled={busy}>Correct the program checksums</Checkbox>
            {/if}
          </div>
          {#if fullKind === "program"}
            <Notice tone="warning" title="Program from a full read">
              PROBE writes each processor's program window from its boot table, as karter16's MSS54 DS2 Tool does.
              This has not been done from PROBE on a car yet.
            </Notice>
          {/if}
        </div>
      {/if}
      {#if fileError}<Notice tone="error">{fileError}</Notice>{/if}
      {#if set}
        <p class="text-[12px] text-muted">
          {set.variant}{set.csl ? " (CSL)" : ""} {kindWords}{set.reference ? `, reference ${set.reference}` : ""}:
          {bytes.toLocaleString()} bytes for both processors. One erase at
          <span class="font-hex">0x{(set.eraseAddress ?? set.segments[0]?.address ?? 0).toString(16).toUpperCase()}</span> clears the {kindWords} of both.
        </p>
        {#if mismatch}<Notice tone="error">{mismatch} PROBE will refuse to write it.</Notice>{/if}
        {#if backupNote?.kind === "data"}
          {#if backupNote.crcs.every((c) => c.ok)}
            <p class="text-[12px] text-muted">Unchanged data: both data checksums match the content.</p>
          {:else}
            <Notice tone="info" title="Modified data">
              The stored checksums don't match the content, so this data was changed (a tune, for example). PROBE
              corrects both data checksums before writing, as BMW's own files carry them.
            </Notice>
          {/if}
        {:else if backupNote?.kind === "program"}
          {#if backupNote.ok}
            <p class="text-[12px] text-muted">Unchanged program: both program checksums match.</p>
          {:else if backupNote.readable}
            <Notice tone="info" title="Modified program">
              The program checksums don't match the content, so this program was changed.
            </Notice>
            <Checkbox bind:checked={fixBackupProgram} disabled={busy}>Correct both program checksums</Checkbox>
          {:else}
            <Notice tone="error">This doesn't look like a program backup: its checksum pointers aren't valid.</Notice>
          {/if}
        {/if}
      {/if}
      <div class={OPTS}>
        <Checkbox bind:checked={fast} disabled={busy} hint="BMW uses 125 kBd with its EDIC interface only; untested with other cables.">
          Write at 125 kBd
        </Checkbox>
        <Checkbox bind:checked={verify} disabled={busy}>Read back and compare</Checkbox>
      </div>
    {/snippet}
    {#snippet action()}
      <Button
        variant="danger"
        disabled={!connected || busy || !set || !!mismatch || (backupNote?.kind === "program" && !backupNote.readable)}
        onclick={() => (confirmOpen = true)}
      >
        Program…
      </Button>
    {/snippet}
    {#snippet result()}
      {#if writeResult}
        <Notice tone={writeResult.checksumStatus === 0 && (writeResult.dataCrc ?? []).every((c) => c.ok) ? "success" : "error"} title="Programming finished">
          Wrote {writeResult.bytesWritten.toLocaleString()} bytes in {writeResult.telegrams.toLocaleString()} telegrams{writeResult.verified
            ? ", read back and matched"
            : ""}.
          {#if writeResult.dataCrc}
            {#if writeResult.dataCrc.every((c) => c.ok)}
              Both data checksums read back as written.
            {:else}
              The data checksum the DME holds is not the expected one
              ({writeResult.dataCrc.map((c) => `${c.cpu}: expected ${c.computed.toString(16).toUpperCase().padStart(4, "0")}, holds ${c.stored === null ? "none" : c.stored.toString(16).toUpperCase().padStart(4, "0")}`).join("; ")}).
              Save the DS2 log and send it to us before starting the engine.
            {/if}
          {/if}
          {#if writeResult.checksumStatus !== 0}
            The DME reports checksum errors in {checksumErrors(writeResult.checksumStatus).join(", ")}: program the matching
            file again before starting the engine.
          {/if}
        </Notice>
      {/if}
      {#if mss.log.length > 0 && !busy}
        <Button size="sm" variant="ghost" onclick={saveLog}>Save DS2 log</Button>
      {/if}
    {/snippet}
  </Step>

  <Step
    n={4}
    title="Full read (experimental)"
    description="Read-only. The whole flash of both processors, boot sector included, for checksum research."
  >
    {#snippet options()}
      <p class="text-[12px] text-muted">
        Reads through the areas karter16's MSS54 DS2 Tool uses, which BMW's own files don't document. It only
        reads, but if the DME refuses, save the DS2 log and send it to us. The saved file can be programmed back
        (data or program) in step 3. Takes about {ecu?.variant === "MSS54HP" ? "30" : "15"} minutes at 9600 baud.
      </p>
    {/snippet}
    {#snippet action()}
      <Button variant="secondary" disabled={!connected || busy || !ecu} onclick={handleFullRead}>Full read</Button>
    {/snippet}
    {#snippet result()}
      {#if fullResult}
        <p class="text-[12px] text-muted">
          Saved <span class="font-hex text-foreground">{fullResult.name}</span> ({fullResult.size.toLocaleString()} bytes).
          {fullResult.layoutOk
            ? "The image matches the program and data blocks."
            : "The image does not line up with the program and data blocks: please send the file and the DS2 log."}
        </p>
      {/if}
      {#if mss.log.length > 0 && !busy && fullResult}
        <Button size="sm" variant="ghost" onclick={saveLog}>Save DS2 log</Button>
      {/if}
    {/snippet}
  </Step>
</div>

<p class="text-[12px] text-faint">
  MSS54 protocol and checksum details cross-checked against
  <a class="text-accent hover:underline" href="https://github.com/karter16/MSS54-DS2-Tool-Public" target="_blank" rel="noreferrer"
    >karter16's MSS54 DS2 Tool</a
  >.
</p>

<Dialog
  bind:open={confirmOpen}
  title="Program the {kindWords}?"
  description="This erases and rewrites the DME."
  dismissable={!mss.busy}
>
  {#if set}
    <div class="space-y-3 text-sm">
      <p>
        PROBE erases the {kindWords} blocks of <strong>both processors</strong> of the {set.variant}, then writes
        {bytes.toLocaleString()} bytes from <span class="font-hex">{file?.name}</span>{fast ? " at 125 kBd" : " at 9600 baud"}.
        Until it finishes the engine will not start.
      </p>
      <p class="text-muted">
        Keep the ignition on, the battery on a charger and the cable plugged in. Don't close this tab. If it stops part
        way, program the same file again.
      </p>
      {#if mss.busy && progress}<p class="font-hex text-[12px]">{progress.message}</p>{/if}
    </div>
  {/if}
  {#snippet footer()}
    <Button variant="secondary" disabled={mss.busy} onclick={() => (confirmOpen = false)}>Cancel</Button>
    <Button variant="danger" disabled={mss.busy} onclick={handleWrite}>{mss.busy ? "Programming…" : "Erase and program"}</Button>
  {/snippet}
</Dialog>
