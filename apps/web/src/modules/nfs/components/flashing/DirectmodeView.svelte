<script lang="ts">
  import { onDestroy } from "svelte";
  import LineStatus, { lineProblem } from "./LineStatus.svelte";
  import ToolPage from "./ToolPage.svelte";
  import Step from "./Step.svelte";
  import RunStatus from "./RunStatus.svelte";
  import ChecksumCheck from "./ChecksumCheck.svelte";
  import { correctChecksumsForWrite } from "../../lib/ms4x-checksum-step";
  import { FileDrop, Segmented, Notice } from "@emdzej/bimmerz-ui";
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
  import { Button } from "@emdzej/bimmerz-ui";
  import { handoffFile, openInTune, takeForFlash } from "../../../../shared/image-handoff.svelte";

  const supported = isWebSerialSupported();
  /* Actions borrow the header cable's line on demand (no Connect button here); it goes back when the page is left. */
  const connected = $derived(lineProblem() === null);
  onDestroy(() => void releaseDirectmode());

  /* "" = auto-detect (0x0D dispatch key). BMS46 has no dispatch key,
     so it can only be reached by picking it here. */
  let variant: EcuVariant | "" = $state("");
  const forceVariant = $derived(variant === "" ? undefined : variant);
  const profile = $derived(forceVariant ? getProfile(forceVariant) : null);
  const readOnly = $derived(profile?.readOnly === true);
  const fixedBaud = $derived(profile?.baudSwitchSupported === false);
  const calAvailable = $derived(
    !profile || (profile.readCalibrationRegions ?? profile.calibrationRegions).length > 0,
  );
  let swapBytes = $state(false);

  let readMode: FlashMode = $state("full");
  let readBaud: number = $state(38400);
  let writeMode: FlashMode = $state("full");
  let writeBaud: number = $state(38400);
  let skipVerify = $state(false);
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
    await probeEcu(forceVariant);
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
  description="Raw DS2 over the K-line: IDENT, seed/key, erase, write, verify. MS42, MS43 and GS20 are detected automatically; BMS46 is read-only and has to be picked."
>
  {#snippet aside()}
    <label class="flex items-center gap-2 text-[13px] text-muted">
      ECU
      <select bind:value={variant} disabled={dm.busy} class="{SELECT} min-w-[10rem]">
        <option value="">Auto-detect</option>
        {#each ALL_VARIANTS as v (v)}
          <option value={v}>{v}{getProfile(v).readOnly ? " (read-only)" : ""}</option>
        {/each}
      </select>
    </label>
  {/snippet}

  {#if !supported}
    <Notice tone="error">
      Web Serial is not available in this browser. Use Chrome, Edge or Opera over HTTPS or localhost.
    </Notice>
  {:else}
    <LineStatus tool="Direct DS2" />
    {#if readOnly}
      <Notice tone="warning">
        <span class="font-medium">{variant} is read-only:</span> a full 256 KB dump at 9600 baud (about 6 min). Writing is off because
        there is no verified erase/program sequence for this ECU.
      </Notice>
    {/if}
    <RunStatus progress={dm.progress} error={dm.lastError} busy={dm.busy} />

    <div class="divide-y divide-divider rounded-xl border border-divider bg-surface shadow-card">
      <Step n={1} title="Identify" description="IDENT and ECU type detection.">
        {#snippet action()}
          <button class={BTN} disabled={!connected || dm.busy} onclick={handleProbe}>Probe ECU</button>
        {/snippet}
        {#snippet result()}
          {#if dm.probeResult}
            {@const id = dm.probeResult.ident}
            <dl class="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {#each [["Variant", dm.probeResult.variant], ["HW", id.hwNumber], ["SW", id.swNumber], ["BMW #", id.bmwNumber], ["SW date", id.swDate]] as [k, v] (k)}
                <div class="rounded-lg bg-elevated/60 px-3 py-2">
                  <dt class="text-[10px] font-semibold uppercase tracking-wider text-faint">{k}</dt>
                  <dd class="mt-0.5 truncate font-mono text-[13px] text-foreground">{v || "—"}</dd>
                </div>
              {/each}
            </dl>
          {/if}
        {/snippet}
      </Step>

      <Step n={2} title="Read" description="Dump the flash to a .bin file.">
        {#snippet options()}
          <div class={OPTS}>
            <Segmented label="Read range" bind:value={readMode} options={modes} />
            <label class="flex items-center gap-2">
              Baud
              <select bind:value={readBaud} disabled={fixedBaud} class={SELECT}>
                {#each BAUDS as b (b)}<option value={b}>{b}</option>{/each}
              </select>
            </label>
            <label class="flex items-center gap-1.5" title="Swap bytes in every 16-bit word (the layout some BMS46 tools expect)">
              <input type="checkbox" bind:checked={swapBytes} class="accent-accent" />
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
                Saved <span class="font-hex text-foreground">{lastRead.name}</span> ({lastRead.bytes.length.toLocaleString()} bytes)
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
            <Segmented label="Write range" bind:value={writeMode} options={modes} disabled={readOnly} />
            <label class="flex items-center gap-2">
              Baud
              <select bind:value={writeBaud} disabled={readOnly} class={SELECT}>
                {#each BAUDS as b (b)}<option value={b}>{b}</option>{/each}
              </select>
            </label>
            <label class="flex items-center gap-1.5">
              <input type="checkbox" bind:checked={skipVerify} disabled={readOnly} class="accent-accent" />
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
</ToolPage>
