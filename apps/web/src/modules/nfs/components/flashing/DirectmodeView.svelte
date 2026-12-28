<script lang="ts">
  import { onDestroy } from "svelte";
  import LineStatus, { lineProblem } from "./LineStatus.svelte";
  import ToolPage from "./ToolPage.svelte";
  import Step from "./Step.svelte";
  import RunStatus from "./RunStatus.svelte";
  import ChecksumCheck from "./ChecksumCheck.svelte";
  import { correctChecksumsForWrite } from "../../lib/ms4x-checksum-step";
  import { FileDrop, Segmented, Notice } from "@emdzej/forma-svelte";
    import { BTN, BTN_DANGER, OPTS, SELECT } from "./styles";
  import {
    dm,
    releaseDirectmode,
    probeEcu,
    readEcuFlash,
    writeEcuFlash,
    isWebSerialSupported,
  } from "../../lib/directmode-session.svelte";
  import { ALL_VARIANTS, getProfile, type EcuVariant, type FlashMode } from "@emdzej/probe-nfs-directmode";
  import { BMS46_FULL_LENGTH, BMS46_PARTIAL_LENGTH, isBms46Image } from "@emdzej/probe-nfs-flash-data";
  import { Button } from "@emdzej/forma-svelte";
  import { handoffFile, openInTune, takeForFlash } from "../../../../shared/image-handoff.svelte";
  import Mss5xSteps from "./Mss5xSteps.svelte";
  import { identify as identifyMss5x, mss } from "../../lib/mss5x-session.svelte";

  const supported = isWebSerialSupported();
  /* Actions borrow the header cable's line on demand (no Connect button here); it goes back when the page is left. */
  const connected = $derived(lineProblem() === null);
  onDestroy(() => void releaseDirectmode());

  /* "" = auto-detect: the IDENT hardware number (BMW's D_0012 rule: BMS46, MSS5x), the 0x0D dispatch key (MS42,
     MS43, GS20), then the MSS5x ZIF. Anything else = manual override. "mss5x" = the MSS52 / MSS54 / MSS54HP flow. */
  let variant = $state<EcuVariant | "" | "mss5x">("");
  const forceVariant = $derived(variant === "" || variant === "mss5x" ? undefined : variant);
  /* MS4x steps, or the MSS5x steps when one was picked or auto-detect found one. */
  const family = $derived(
    variant === "mss5x" || (variant === "" && mss.ecu !== null && dm.probeResult === null) ? "mss5x" : "ms4x",
  );
  /* The picked variant, else what auto-detect found (so a detected BMS46 gets its limits too). */
  const profile = $derived(
    forceVariant
      ? getProfile(forceVariant)
      : dm.probeResult && (ALL_VARIANTS as readonly string[]).includes(dm.probeResult.variant)
        ? getProfile(dm.probeResult.variant as EcuVariant)
        : null,
  );
  const readOnly = $derived(profile?.readOnly === true);
  const calAvailable = $derived(
    !profile || (profile.readCalibrationRegions ?? profile.calibrationRegions).length > 0,
  );
  let swapBytes = $state(false);

  let readMode: FlashMode = $state("full");
  let readBaud: number = $state(38400);
  let writeMode: FlashMode = $state("full");
  let writeBaud: number = $state(38400);
  let skipVerify = $state(false);
  /* The picked image can tell before the ECU has been probed. */
  let bms46File = $state(false);
  $effect(() => {
    const f = writeFile;
    bms46File = false;
    if (f && (f.size === BMS46_FULL_LENGTH || f.size === BMS46_PARTIAL_LENGTH)) {
      void f.arrayBuffer().then((ab) => writeFile === f && (bms46File = isBms46Image(new Uint8Array(ab))));
    }
  });
  const bms46 = $derived(profile ? profile.variant === "BMS46" : bms46File);
  const fixedBaud = $derived((profile ?? (bms46 ? getProfile("BMS46") : null))?.baudSwitchSupported === false);
  /* A full BMS46 write also clears its adaptations and EWS code, so a calibration write is the default there. */
  $effect(() => {
    if (bms46) writeMode = "calibration";
  });
  let writeFile: File | null = $state(null);
  /* MS42/MS43 checksums: corrected before writing when they don't match (ChecksumCheck shows the state). */
  let fixChecksums = $state(true);
  let checksumsNeedFix = $state(false);
  let checksumNote: string | null = $state(null);
  /* An image sent from Tune lands in the write step. */
  const fromTune = takeForFlash("directmode");
  if (fromTune) writeFile = handoffFile(fromTune);
  let writeFromTune = $state(fromTune !== null);
  /* The last read, kept so it can go to Tune without a round trip through the file system. */
  let lastRead: { bytes: Uint8Array; name: string } | null = $state(null);

  async function handleProbe() {
    mss.ecu = null;
    const found = await probeEcu(forceVariant);
    if (found || variant !== "") return;
    /* No MS4x profile matched: an MSS52 / MSS54 / MSS54HP answers the same address. Both checks only read. */
    const ms4xError = dm.lastError;
    if (await identifyMss5x()) dm.lastError = null;
    else if (ms4xError?.includes("MSS5x flow")) dm.lastError = `Found an MSS52 / MSS54 / MSS54HP, but reading its identification failed: ${mss.error}`;
    else dm.lastError = ms4xError;
  }

  async function handleRead() {
    const image = await readEcuFlash(
      calAvailable ? readMode : "full",
      fixedBaud ? 9600 : readBaud,
      { forceVariant, swapBytes },
    );
    if (!image) return;
    /* TS 5.7 tightened the BlobPart shape — `Uint8Array<ArrayBufferLike>`
       (the modern Uint8Array return type) no longer assigns to the
       narrower ArrayBufferView<ArrayBuffer>. Copy the underlying
       buffer slice into a plain ArrayBuffer for the Blob ctor. */
    const ab = new ArrayBuffer(image.byteLength);
    new Uint8Array(ab).set(image);
    const blob = new Blob([ab], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const name = forceVariant ?? dm.probeResult?.variant ?? "ecu";
    a.download = `${name}_${calAvailable ? readMode : "full"}${swapBytes ? "_swapped" : ""}.bin`;
    a.click();
    URL.revokeObjectURL(url);
    lastRead = { bytes: image, name: a.download };
  }

  async function handleWrite() {
    if (!writeFile) return;
    const buf = new Uint8Array(await writeFile.arrayBuffer());
    checksumNote = null;
    if (checksumsNeedFix && fixChecksums) {
      try {
        checksumNote = correctChecksumsForWrite(buf);
      } catch (err) {
        dm.lastError = `Checksums couldn't be corrected, nothing was written: ${(err as Error).message}`;
        return;
      }
    }
    await writeEcuFlash(buf, writeMode, { skipVerify, writeBaud, forceVariant });
  }

  const BAUDS = [9600, 19200, 38400, 62500, 125000];
  const modes = $derived<Array<{ value: FlashMode; label: string; disabled?: boolean; title?: string }>>([
    { value: "full", label: "Full flash" },
    { value: "calibration", label: "Calibration", disabled: !calAvailable, title: calAvailable ? undefined : "No calibration regions for this ECU" },
  ]);
</script>

<ToolPage
  eyebrow="Flash · K-line"
  title="Direct DS2"
  description="Raw DS2 over the K-line: IDENT, seed/key, erase, write, verify. MS42, MS43, GS20, BMS46 and the M engines' MSS52, MSS54 and MSS54HP (CSL included) are detected automatically; pick one to override."
>
  {#snippet aside()}
    <label class="flex items-center gap-2 text-[13px] text-muted">
      ECU
      <select
        bind:value={variant}
        disabled={dm.busy || mss.busy}
        onchange={() => variant !== "mss5x" && (mss.ecu = null)}
        class="{SELECT} min-w-[10rem]"
      >
        <option value="">Auto-detect</option>
        {#each ALL_VARIANTS as v (v)}
          <option value={v}>{v}{getProfile(v).readOnly ? " (read-only)" : ""}</option>
        {/each}
        <option value="mss5x">MSS52 / MSS54 / MSS54HP</option>
      </select>
    </label>
  {/snippet}

  {#if !supported}
    <Notice tone="danger">
      Web Serial is not available in this browser. Use Chrome, Edge or Opera over HTTPS or localhost.
    </Notice>
  {:else}
    <LineStatus tool="Direct DS2" />
    {#if family === "mss5x"}
      <Mss5xSteps />
    {:else}
    {#if readOnly}
      <Notice tone="warn">
        <span class="font-medium">{profile?.variant} is read-only:</span> there is no verified erase/program sequence for this ECU.
      </Notice>
    {/if}
    {#if bms46}
      <Notice tone="warn" title="BMS46: ignition on, engine off">
        Writing is new and hasn't been tried on a real car yet: read a full backup first. A calibration write takes about 2 minutes, a full
        one about 11, and the ECU can take up to 10 seconds after ignition on to unlock. A full write also clears the adaptations, the fault
        memory and the stored EWS code, so the engine may need an EWS alignment before it starts. If a write is interrupted, write the same
        image again: the ECU waits for it.
      </Notice>
    {/if}
    <RunStatus progress={dm.progress} error={dm.lastError} busy={dm.busy} />

    <div class="divide-y divide-line rounded-xl border border-line bg-surface shadow-card">
      <Step n={1} title="Identify" description="IDENT and ECU type detection.">
        {#snippet action()}
          <button class={BTN} disabled={!connected || dm.busy} onclick={handleProbe}>Probe ECU</button>
        {/snippet}
        {#snippet result()}
          {#if dm.probeResult}
            {@const id = dm.probeResult.ident}
            <dl class="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {#each [["Variant", dm.probeResult.variant], ["HW", id.hwNumber], ["SW", id.swNumber], ["BMW #", id.bmwNumber], ["SW date", id.swDate]] as [k, v] (k)}
                <div class="rounded-lg bg-sunk/60 px-3 py-2">
                  <dt class="text-[10px] font-semibold uppercase tracking-wider text-faint">{k}</dt>
                  <dd class="mt-0.5 truncate font-mono text-[13px] text-ink">{v || "—"}</dd>
                </div>
              {/each}
            </dl>
          {/if}
        {/snippet}
      </Step>

      <Step n={2} title="Read" description="Dump the flash to a .bin file.">
        {#snippet options()}
          <div class={OPTS}>
            <Segmented label="Read range" bind:value={readMode} items={modes} />
            <label class="flex items-center gap-2">
              Baud
              {#if fixedBaud}<span class="font-mono text-[13px] text-ink">9600</span>{:else}<select bind:value={readBaud} class={SELECT}>
                {#each BAUDS as b (b)}<option value={b}>{b}</option>{/each}
              </select>{/if}
            </label>
            <label class="flex items-center gap-1.5" title="Swap bytes in every 16-bit word (the layout some BMS46 tools expect)">
              <input type="checkbox" bind:checked={swapBytes} class="accent-primary" />
              Swap bytes
            </label>
          </div>
        {/snippet}
        {#snippet action()}
          <button class={BTN} disabled={!connected || dm.busy} onclick={handleRead}>Read flash</button>
        {/snippet}
        {#snippet result()}
          {#if lastRead}
            <div class="flex flex-wrap items-center gap-3">
              <p class="text-[12px] text-muted">
                Saved <span class="font-hex text-ink">{lastRead.name}</span> ({lastRead.bytes.length.toLocaleString()} bytes)
              </p>
              <Button size="sm" onclick={() => lastRead && openInTune({ ...lastRead, origin: "Direct DS2 read" })}>Open in Tune</Button>
            </div>
          {/if}
        {/snippet}
      </Step>

      <Step n={3} title="Write" description="Erase and program a .bin over DS2.">
        {#snippet options()}
          <FileDrop
            accept=".bin,.ori"
            label="Drop the image to flash"
            hint=".bin"
            name={writeFile?.name}
            size={writeFile?.size}
            disabled={readOnly}
            onfile={(f) => ((writeFile = f), (writeFromTune = false), (checksumNote = null))}
            onclear={() => ((writeFile = null), (writeFromTune = false), (checksumNote = null))}
          />
          <ChecksumCheck file={writeFile} bind:fix={fixChecksums} bind:needsFix={checksumsNeedFix} />
          {#if writeFromTune && writeFile}
            <p class="text-[12px] text-muted">From Tune. Pick the write range and baud, then write.</p>
          {/if}
          <div class={OPTS}>
            <Segmented label="Write range" bind:value={writeMode} items={modes} disabled={readOnly} />
            <label class="flex items-center gap-2">
              Baud
              {#if fixedBaud}<span class="font-mono text-[13px] text-ink">9600</span>{:else}<select bind:value={writeBaud} disabled={readOnly} class={SELECT}>
                {#each BAUDS as b (b)}<option value={b}>{b}</option>{/each}
              </select>{/if}
            </label>
            <label class="flex items-center gap-1.5">
              <input type="checkbox" bind:checked={skipVerify} disabled={readOnly} class="accent-primary" />
              Skip verify
            </label>
          </div>
        {/snippet}
        {#snippet action()}
          <button class={BTN_DANGER} disabled={!connected || dm.busy || !writeFile || readOnly} onclick={handleWrite}>
            Write flash
          </button>
        {/snippet}
        {#snippet result()}
          {#if checksumNote}<p class="text-[12px] text-muted">{checksumNote}</p>{/if}
        {/snippet}
      </Step>
    </div>
    {/if}
  {/if}
</ToolPage>
