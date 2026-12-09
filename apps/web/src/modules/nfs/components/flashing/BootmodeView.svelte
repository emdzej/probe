<script lang="ts">
  import { onDestroy } from "svelte";
  import LineStatus, { lineProblem } from "./LineStatus.svelte";
  import ToolPage from "./ToolPage.svelte";
  import Step from "./Step.svelte";
  import RunStatus from "./RunStatus.svelte";
  import { Button, Dialog, FileDrop, Notice, Segmented } from "@emdzej/bimmerz-ui";
  import { AM29F200BB_SECTORS, planC165Write, TV_FLASH_SIZE } from "@emdzej/probe-nfs-bootmode";
  import { BTN, BTN_DANGER, OPTS, SELECT } from "./styles";
  import {
    bm,
    releaseBootmode,
    probeBootmodeSession,
    readBootmodeFlash,
    writeBootmodeFlash,
    verifyBundleIntegrityWeb,
    isWebSerialSupported,
    tv,
    chooseTvRxPort,
    probeTvModule,
    readTvModuleFlash,
    writeTvModuleFlash,
  } from "../../lib/bootmode-session.svelte";
  import ChecksumCheck from "./ChecksumCheck.svelte";
  import { correctChecksumsForWrite } from "../../lib/ms4x-checksum-step";
  import { handoffFile, openInTune, takeForFlash } from "../../../../shared/image-handoff.svelte";

  const AM29F400B_TOTAL_BYTES = 0x80000;

  const supported = isWebSerialSupported();
  /* Actions borrow the header cable's line on demand (no Connect button here); it goes back when the page is left. */
  const connected = $derived(lineProblem() === null);
  onDestroy(() => void releaseBootmode());

  let baudRate: number = $state(19200);
  let skipVerify = $state(false);
  /* MS42/MS43 checksums: corrected before writing when they don't match (ChecksumCheck shows the state). */
  let fixChecksums = $state(true);
  let checksumsNeedFix = $state(false);
  let checksumNote: string | null = $state(null);
  let writeFile: File | null = $state(null);
  let probeSuccess: boolean | null = $state(null);
  let writeVerified: boolean | null = $state(null);

  const BAUDS = [9600, 19200, 38400, 57600, 115200];

  /* Which board: the MS42/MS43 ECU (C167CR, 512 KB) or the C165 TV tuner module (256 KB, split link). */
  type Target = "ms4x" | "tv";
  let target: Target = $state("ms4x");
  const TARGETS: { value: Target; label: string }[] = [
    { value: "ms4x", label: "MS42 / MS43 ECU" },
    { value: "tv", label: "TV module (C165)" },
  ];
  $effect(() => {
    if (target === "tv") baudRate = 9600; // the module's bus transceiver is rated to 9600
  });

  let tvWithId = $state(true);
  let tvProbeOk: boolean | null = $state(null);
  let tvImage: File | null = $state(null);
  let tvCurrent: File | null = $state(null);
  let tvPlan: number[] | null = $state(null);
  let tvConfirm = $state(false);
  let tvResult: { sectors: number[]; verified: boolean } | null = $state(null);
  const hex4 = (n: number) => `0x${n.toString(16).padStart(4, "0")}`;

  function download(image: Uint8Array, name: string): void {
    const ab = new ArrayBuffer(image.byteLength);
    new Uint8Array(ab).set(image);
    const url = URL.createObjectURL(new Blob([ab], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleTvProbe() {
    tvProbeOk = null;
    tvProbeOk = await probeTvModule(baudRate, tvWithId);
  }

  async function handleTvRead() {
    const image = await readTvModuleFlash(baudRate);
    if (!image) return;
    const name = `tv-module_${Date.now()}.bin`;
    download(image, name);
    lastTvRead = { bytes: image, name };
  }

  async function tvFiles(): Promise<{ image: Uint8Array; current?: Uint8Array } | null> {
    if (!tvImage) return null;
    const image = new Uint8Array(await tvImage.arrayBuffer());
    const current = tvCurrent ? new Uint8Array(await tvCurrent.arrayBuffer()) : undefined;
    return { image, current };
  }

  /** Work out the sectors, then ask. */
  async function askTvWrite() {
    tvResult = null;
    const f = await tvFiles();
    if (!f) return;
    try {
      tvPlan = planC165Write(f.image, { current: f.current });
    } catch (err) {
      bm.lastError = (err as Error).message;
      return;
    }
    tvConfirm = true;
  }

  async function handleTvWrite() {
    const f = await tvFiles();
    if (!f || !tvPlan) return;
    tvResult = await writeTvModuleFlash(baudRate, f.image, { sectors: tvPlan });
    tvConfirm = false;
  }

  function setTvFile(which: "image" | "current", file: File | null): void {
    if (which === "image") {
      tvImage = file;
      fromTune = null;
    } else tvCurrent = file;
    tvResult = null;
    const bad = file && file.size !== TV_FLASH_SIZE;
    bm.lastError = bad ? `${file!.name} is ${file!.size.toLocaleString()} bytes; a TV module image is exactly ${TV_FLASH_SIZE.toLocaleString()} (256 KB)` : null;
  }

  async function handleVerifyBundle() {
    await verifyBundleIntegrityWeb();
  }

  async function handleProbe() {
    probeSuccess = null;
    probeSuccess = await probeBootmodeSession(baudRate);
  }

  async function handleRead() {
    const image = await readBootmodeFlash(baudRate);
    if (!image) return;
    // Copy into a fresh ArrayBuffer so the Blob ctor's tighter typing
    // in TS 5.7 doesn't reject the Uint8Array-over-shared-buffer view.
    const ab = new ArrayBuffer(image.byteLength);
    new Uint8Array(ab).set(image);
    const blob = new Blob([ab], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bootmode_${Date.now()}.bin`;
    a.click();
    URL.revokeObjectURL(url);
    lastRead = { bytes: image, name: a.download };
  }

  async function handleWrite() {
    if (!writeFile) return;
    writeVerified = null;
    const buf = new Uint8Array(await writeFile.arrayBuffer());
    if (buf.length !== AM29F400B_TOTAL_BYTES) {
      bm.lastError = `image must be exactly ${AM29F400B_TOTAL_BYTES} bytes (got ${buf.length})`;
      return;
    }

    checksumNote = null;
    if (checksumsNeedFix && fixChecksums) {
      try {
        checksumNote = correctChecksumsForWrite(buf);
      } catch (err) {
        bm.lastError = `Checksums couldn't be corrected, nothing was written: ${(err as Error).message}`;
        return;
      }
    }

    const result = await writeBootmodeFlash(baudRate, buf, { skipVerify });
    writeVerified = result ? result.verified : null;
  }

  function setWriteFile(file: File | null): void {
    writeFile = file;
    writeVerified = null;
    checksumNote = null;
    fromTune = null;
    bm.lastError =
      file && file.size !== AM29F400B_TOTAL_BYTES
        ? `${file.name} is ${file.size.toLocaleString()} bytes; a bootmode image must be exactly ${AM29F400B_TOTAL_BYTES.toLocaleString()} (512 KB)`
        : null;
  }

  /* The last read of each board, kept so it can go to Tune directly. */
  let lastRead: { bytes: Uint8Array; name: string } | null = $state(null);
  let lastTvRead: { bytes: Uint8Array; name: string } | null = $state(null);

  /* An image sent from Tune lands in the matching board's write step. */
  let fromTune: "ms4x" | "tv" | null = $state(null);
  const tuneMs4x = takeForFlash("bootmode-ms4x");
  const tuneTv = takeForFlash("bootmode-tv");
  if (tuneMs4x) {
    target = "ms4x";
    setWriteFile(handoffFile(tuneMs4x));
    fromTune = "ms4x";
  } else if (tuneTv) {
    target = "tv";
    setTvFile("image", handoffFile(tuneTv));
    fromTune = "tv";
  }
</script>

{#snippet readResult(read: { bytes: Uint8Array; name: string } | null, origin: string)}
  {#if read}
    <div class="flex flex-wrap items-center gap-3">
      <p class="text-[12px] text-muted">
        Saved <span class="font-hex text-foreground">{read.name}</span> ({read.bytes.length.toLocaleString()} bytes)
      </p>
      <Button size="sm" onclick={() => openInTune({ ...read, origin })}>Open in Tune</Button>
    </div>
  {/if}
{/snippet}

<ToolPage
  eyebrow={target === "tv" ? "Flash · I-Bus" : "Flash · K-line"}
  title={target === "tv" ? "C165 Bootmode" : "C167 Bootmode"}
  description={target === "tv"
    ? "The C165's silicon bootstrap loader in the TV tuner module (board 37137.010). Bypasses the module's firmware: uploads a loader into RAM and drives the AM29F200 flash directly. Bench only, with the boot pad shorted."
    : "The Infineon C167 silicon bootstrap loader. Bypasses the BMW firmware: uploads a loader into RAM and drives the flash chip directly. Bench only, with the ECU's BOOT pin grounded."}
>
  {#snippet aside()}
    <label class="flex items-center gap-2 text-[13px] text-muted">
      Baud
      <select bind:value={baudRate} disabled={bm.busy} class={SELECT}>
        {#each BAUDS as b (b)}<option value={b}>{b}</option>{/each}
      </select>
    </label>
    <button
      class="rounded-lg px-2.5 py-1.5 text-[13px] text-muted transition hover:bg-elevated hover:text-foreground disabled:opacity-50"
      onclick={handleVerifyBundle}
      disabled={bm.busy}
      title="Check the bundled MiniMon loader and stubs against their SHA-256 manifest">Verify bundle</button
    >
  {/snippet}

  {#if !supported}
    <Notice tone="error">
      <span class="font-semibold">Web Serial unavailable.</span> Bootmode needs direct serial access: use Chrome, Edge or Opera.
    </Notice>
  {:else}
    <Segmented label="Board" bind:value={target} options={TARGETS} size="md" />
    <LineStatus tool="Bootmode" />
    <RunStatus progress={bm.progress} error={bm.lastError} busy={bm.busy} />

    {#if bm.lastIntegrityReport}
      {@const rep = bm.lastIntegrityReport}
      <div class="rounded-xl border border-divider bg-surface px-4 py-3 shadow-card">
        <div class="flex items-center gap-2 text-[13px]">
          <span
            class="rounded-full px-2 py-0.5 text-[11px] font-semibold {rep.allValid
              ? 'bg-green-500/10 text-green-700 dark:text-green-400'
              : 'bg-red-500/10 text-red-700 dark:text-red-400'}">{rep.allValid ? "OK" : "FAIL"}</span
          >
          <span class="font-medium text-foreground">Bundle integrity</span>
          <span class="truncate text-faint">{rep.manifest.source}</span>
          <button class="ml-auto text-[12px] text-faint hover:text-foreground" onclick={() => (bm.lastIntegrityReport = null)}>Dismiss</button>
        </div>
        <ul class="mt-2 grid gap-x-6 gap-y-0.5 font-mono text-[11px] sm:grid-cols-2">
          {#each rep.results as r (r.name)}
            <li class={r.match ? "text-muted" : "text-red-600 dark:text-red-400"}>
              {r.match ? "✓" : "✗"} {r.name}
              {#if !r.match}<span class="block pl-3">expected {r.expectedSha256.slice(0, 12)}…, got {r.actualSha256.slice(0, 12)}…</span>{/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if target === "ms4x"}
    <div class="divide-y divide-divider rounded-xl border border-divider bg-surface shadow-card">
      <Step n={1} title="Probe" description="BSL handshake and a comms test.">
        {#snippet action()}
          <button class={BTN} disabled={!connected || bm.busy} onclick={handleProbe}>Probe</button>
        {/snippet}
        {#snippet result()}
          {#if probeSuccess === true}
            <p class="text-[12px] text-green-700 dark:text-green-400">✓ Handshake and comms test OK</p>
          {:else if probeSuccess === false}
            <p class="text-[12px] text-red-600 dark:text-red-400">✗ Probe failed</p>
          {/if}
        {/snippet}
      </Step>

      <Step n={2} title="Read" description="The full 512 KB flash to a .bin file.">
        {#snippet action()}
          <button class={BTN} disabled={!connected || bm.busy} onclick={handleRead}>Read flash</button>
        {/snippet}
        {#snippet result()}{@render readResult(lastRead, "Bootmode read")}{/snippet}
      </Step>

      <Step n={3} title="Write" description="Erase and write a 512 KB image.">
        {#snippet options()}
          <FileDrop
            accept=".bin,.ori"
            label="Drop the 512 KB image to flash"
            hint="exactly 524,288 bytes"
            name={writeFile?.name}
            size={writeFile?.size}
            onfile={setWriteFile}
            onclear={() => setWriteFile(null)}
          />
          {#if fromTune === "ms4x" && writeFile}
            <p class="text-[12px] text-muted">From Tune. Probe first, then write.</p>
          {/if}
          <ChecksumCheck file={writeFile} bind:fix={fixChecksums} bind:needsFix={checksumsNeedFix} />
          <div class={OPTS}>
            <label class="flex items-center gap-1.5">
              <input type="checkbox" bind:checked={skipVerify} class="accent-accent" />
              Skip readback verify
            </label>
          </div>
        {/snippet}
        {#snippet action()}
          <button
            class={BTN_DANGER}
            disabled={!connected || bm.busy || !writeFile || writeFile.size !== AM29F400B_TOTAL_BYTES}
            onclick={handleWrite}>Write flash</button
          >
        {/snippet}
        {#snippet result()}
          {#if checksumNote}<p class="text-[12px] text-muted">{checksumNote}</p>{/if}
          {#if writeVerified === true}
            <p class="text-[12px] text-green-700 dark:text-green-400">✓ Flash complete, verified</p>
          {:else if writeVerified === false}
            <p class="text-[12px] text-amber-700 dark:text-amber-400">⚠ Flash complete, not verified (skip verify was set)</p>
          {/if}
        {/snippet}
      </Step>
    </div>

    <p class="px-1 text-[12px] text-faint">
      Uses MiniMon with custom stubs. Flash chip: AM29F400B (512 KB, bottom boot, 11 sectors).
    </p>
    {:else}
    <Notice tone="info" title="Two adapters, one fresh power-up">
      The module's bus chip blocks the C165's replies, so the header cable only sends (on the module's I-Bus pin) and a
      second adapter receives: its RX on C165 pin 20 (TxD0) and GND, at 5 V. Before the first step: power off, short the
      boot pad, power on. The pad must stay shorted until the first step has started; after that, release it. Later steps
      reuse the running loader.
    </Notice>

    <div class="divide-y divide-divider rounded-xl border border-divider bg-surface shadow-card">
      <Step n={1} title="Receive port" description="The adapter on C165 pin 20.">
        {#snippet action()}
          <button class={BTN} disabled={bm.busy} onclick={chooseTvRxPort}>{tv.rxLabel ? "Change port…" : "Choose port…"}</button>
        {/snippet}
        {#snippet result()}
          {#if tv.rxLabel}<p class="text-[12px] text-muted">Receiving on {tv.rxLabel}{tv.running ? " · loader running" : ""}</p>{/if}
        {/snippet}
      </Step>

      <Step n={2} title="Probe" description="Wake the module, start the loader, check the flash shows.">
        {#snippet options()}
          <div class={OPTS}>
            <label class="flex items-center gap-1.5" title="AMD autoselect: writes command cycles only, no data">
              <input type="checkbox" bind:checked={tvWithId} class="accent-accent" />
              Read the flash chip ID
            </label>
          </div>
        {/snippet}
        {#snippet action()}
          <button class={BTN} disabled={!connected || bm.busy || !tv.rxLabel} onclick={handleTvProbe}>Probe</button>
        {/snippet}
        {#snippet result()}
          {#if tvProbeOk && tv.busState}
            {@const st = tv.busState}
            <p class="font-mono text-[12px] text-muted">
              SYSCON {hex4(st.syscon)} · BUSCON0 {hex4(st.buscon0)} · flash starts {[...st.head].map((b) => b.toString(16).padStart(2, "0")).join(" ")}
            </p>
            {#if st.head[0] !== 0xfa}<p class="text-[12px] text-amber-700 dark:text-amber-400">⚠ The flash doesn't start with a jump: check the module before reading.</p>{/if}
            {#if tv.flashId}
              <p class="text-[12px] {tv.flashId.isAm29f200bb ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}">
                {tv.flashId.isAm29f200bb
                  ? "✓ AMD AM29F200BB: writes reach the chip"
                  : `✗ Flash ID ${hex4(tv.flashId.manufacturer)}/${hex4(tv.flashId.device)}, not AM29F200BB: writing is blocked`}
              </p>
            {/if}
          {:else if tvProbeOk === false}
            <p class="text-[12px] text-red-600 dark:text-red-400">✗ Probe failed: power off, short the boot pad, power on, try again.</p>
          {/if}
        {/snippet}
      </Step>

      <Step n={3} title="Read" description="The 256 KB flash to a .bin, each block read twice. Save two reads before writing.">
        {#snippet action()}
          <button class={BTN} disabled={!connected || bm.busy || !tv.rxLabel} onclick={handleTvRead}>Read flash</button>
        {/snippet}
        {#snippet result()}{@render readResult(lastTvRead, "TV module read")}{/snippet}
      </Step>

      <Step n={4} title="Write" description="Erase, program and verify. Add a current read to write only the sectors that differ.">
        {#snippet options()}
          <FileDrop
            accept=".bin"
            label="Drop the 256 KB image to write"
            hint="exactly 262,144 bytes"
            name={tvImage?.name}
            size={tvImage?.size}
            onfile={(f) => setTvFile("image", f)}
            onclear={() => setTvFile("image", null)}
          />
          {#if fromTune === "tv" && tvImage}
            <p class="text-[12px] text-muted">From Tune. Add a current read below to write only the sectors that differ.</p>
          {/if}
          <FileDrop
            accept=".bin"
            label="Optional: a read of the flash as it is now"
            hint="only the sectors that differ get written"
            name={tvCurrent?.name}
            size={tvCurrent?.size}
            onfile={(f) => setTvFile("current", f)}
            onclear={() => setTvFile("current", null)}
          />
        {/snippet}
        {#snippet action()}
          <button
            class={BTN_DANGER}
            disabled={!connected || bm.busy || !tv.rxLabel || !tvImage || tvImage.size !== TV_FLASH_SIZE || (tvCurrent !== null && tvCurrent.size !== TV_FLASH_SIZE)}
            onclick={askTvWrite}>Write flash…</button
          >
        {/snippet}
        {#snippet result()}
          {#if tvResult}
            <p class="text-[12px] text-green-700 dark:text-green-400">
              ✓ Wrote sector{tvResult.sectors.length === 1 ? "" : "s"} {tvResult.sectors.join(", ") || "none"}{tvResult.verified ? ", verified" : ""}
            </p>
          {/if}
        {/snippet}
      </Step>
    </div>

    <p class="px-1 text-[12px] text-faint">
      Uses MiniMon (plain UART pair) with custom stubs in the C165's internal RAM. Flash chip: AM29F200BB (256 KB, bottom
      boot, 7 sectors).
    </p>
    {/if}
  {/if}
</ToolPage>

<Dialog
  bind:open={tvConfirm}
  title="Write the TV module's flash"
  description="Erases and reprograms flash in the module."
  dismissable={!bm.busy}
>
  {#if tvPlan && tvPlan.length === 0}
    <p class="text-muted">The image matches the current read: there's nothing to write.</p>
  {:else if tvPlan}
    <p class="text-muted">
      This erases and rewrites sector{tvPlan.length === 1 ? "" : "s"}
      <span class="font-mono text-foreground">{tvPlan.join(", ")}</span>
      ({tvPlan.reduce((n, i) => n + AM29F200BB_SECTORS[i]!.size, 0) / 1024} KB) of the AM29F200, then reads them back.
      It checks the flash chip ID first and stops before erasing anything if the chip doesn't answer.
    </p>
    <p class="mt-2 text-muted">
      Keep the module powered until it finishes. If it's interrupted, the module won't start, but the boot loader still
      works: rewrite it from your backup.
    </p>
    {#if bm.busy && bm.progress}
      <p class="mt-3 text-[12px] text-faint" role="status">
        {bm.progress.message}{bm.progress.fraction !== undefined ? ` · ${Math.round(bm.progress.fraction * 100)}%` : ""}
      </p>
    {/if}
  {/if}
  {#snippet footer()}
    <Button variant="ghost" disabled={bm.busy} onclick={() => (tvConfirm = false)}>{tvPlan?.length ? "Cancel" : "Close"}</Button>
    {#if tvPlan?.length}
      <Button variant="danger" disabled={bm.busy} onclick={handleTvWrite}>{bm.busy ? "Writing…" : "Write"}</Button>
    {/if}
  {/snippet}
</Dialog>
