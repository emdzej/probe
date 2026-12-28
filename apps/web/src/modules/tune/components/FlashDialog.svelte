<script lang="ts">
  /**
   * Tune → Flash: pick the Flash tool that will write this image, check the MS42/MS43/BMS46 checksums, and open Flash with
   * the image in that tool's write step. Nothing is written here: Flash's own write button (and its confirmation)
   * stays the only way to the car.
   */
  import { Button, Checkbox, Dialog, Notice, Segmented } from "@emdzej/forma-svelte";
  import {
    detectVariant,
    isBms46Image,
    isSwappedBms46Image,
    prepareBms46,
    prepareMs4xChecksums,
    verifyBms46,
    verifyMs4xChecksums,
    MS4X_EXPECTED_FILE_LENGTH,
  } from "@emdzej/probe-nfs-flash-data";
  import { openInFlash, type FlashTarget } from "../../../shared/image-handoff.svelte";
  import { app, writeBytes } from "../lib/state.svelte";

  let { open = $bindable(false) }: { open?: boolean } = $props();

  const TV_SIZE = 0x40000;

  const size = $derived(app.binary?.length ?? 0);
  const isMs4xSize = $derived(size === MS4X_EXPECTED_FILE_LENGTH);
  /* A full BMS46 image is as long as a TV module's: never offer the TV module's tool for it. */
  const isBms46 = $derived.by(() => {
    void app.binaryRev;
    return app.binary !== null && (isBms46Image(app.binary) || isSwappedBms46Image(app.binary));
  });
  const isTvSize = $derived(size === TV_SIZE && !isBms46);

  /** MS42/MS43/BMS46 detection and checksum state; recomputed whenever the image changes. */
  const ms4x = $derived.by((): { variant: string; report: { allValid: boolean } } | { error: string } | null => {
    void app.binaryRev;
    if (app.binary && isBms46) {
      try {
        return { variant: "BMS46", report: verifyBms46(app.binary) };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (!app.binary || !isMs4xSize) return null;
    const variant = detectVariant(app.binary);
    if (!variant) return null;
    try {
      return { variant, report: verifyMs4xChecksums(app.binary) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
  const checksumsBad = $derived(ms4x !== null && "report" in ms4x && !ms4x.report.allValid);

  const options = $derived<Array<{ value: FlashTarget; label: string; disabled?: boolean; title?: string }>>([
    { value: "directmode", label: "Direct DS2", title: "In the car, over the K-line" },
    {
      value: "bootmode-ms4x",
      label: "Bootmode MS42 / MS43",
      disabled: !isMs4xSize,
      title: isMs4xSize ? "On the bench, BOOT pin grounded" : "Needs a 512 KB image",
    },
    {
      value: "bootmode-tv",
      label: "Bootmode TV module",
      disabled: !isTvSize,
      title: isTvSize ? "On the bench, boot pad shorted" : isBms46 ? "This is a BMS46 image" : "Needs a TV module's 256 KB image",
    },
  ]);

  let target = $state<FlashTarget>("directmode");
  let fixChecksums = $state(true);
  let fixError: string | null = $state(null);

  /* Default to the tool the image fits when the dialog opens. */
  $effect(() => {
    if (!open) return;
    target = isTvSize ? "bootmode-tv" : "directmode";
    fixChecksums = true;
    fixError = null;
  });

  const DESCRIBE: Record<FlashTarget, string> = {
    directmode: "Writes the ECU in the car over the K-line cable (MS42, MS43, GS20, BMS46).",
    "bootmode-ms4x": "Writes an MS42/MS43 on the bench through the C167 boot loader, with the BOOT pin grounded.",
    "bootmode-tv": "Writes the TV tuner module on the bench through the C165 boot loader, with the boot pad shorted.",
  };

  function go(): void {
    if (!app.binary) return;
    if (checksumsBad && fixChecksums && target !== "bootmode-tv") {
      // Correct them in Tune's own copy, so what you flash is what you see (and can save).
      const fixed = app.binary.slice();
      try {
        // Both rewrite, re-verify and throw if still wrong.
        if (isBms46) prepareBms46(fixed);
        else prepareMs4xChecksums(fixed);
      } catch (err) {
        fixError = err instanceof Error ? err.message : String(err);
        return;
      }
      writeBytes(0, fixed);
    }
    open = false;
    openInFlash({ bytes: app.binary, name: app.filename || "tune.bin", origin: "Tune" }, target);
  }
</script>

<Dialog bind:open title="Flash this image" description="Opens Flash with this image ready in the write step. Nothing is written yet.">
  <p class="font-hex text-[13px] text-muted">
    {app.filename || "untitled"} · {size.toLocaleString()} bytes{#if app.dirty}{" · "}<span class="text-primary-hi">edited</span>{/if}
  </p>

  <div class="mt-4">
    <Segmented label="Flash with" bind:value={target} items={options} />
    <p class="mt-2 text-[13px] text-muted">{DESCRIBE[target]}</p>
  </div>

  {#if ms4x && target !== "bootmode-tv"}
    <div class="mt-4">
      {#if "error" in ms4x}
        <Notice tone="warn" title="Couldn't check the checksums">
          {ms4x.error}. Check the image in Flash → Checksum before writing.
        </Notice>
      {:else if ms4x.report.allValid}
        <Notice tone="ok" title="{ms4x.variant} checksums are correct">The ECU will accept this image.</Notice>
      {:else}
        <Notice tone="warn" title="{ms4x.variant} checksums don't match">
          An image with wrong checksums won't start. Your edits changed the data the checksums cover.
        </Notice>
        <Checkbox bind:checked={fixChecksums} class="mt-3" hint="Updates the checksums in this image, here in Tune too.">
          Correct the checksums first
        </Checkbox>
        {#if fixError}
          <Notice tone="danger" title="Couldn't correct the checksums" class="mt-3">{fixError}</Notice>
        {/if}
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    <Button kind="quiet" onclick={() => (open = false)}>Cancel</Button>
    <Button kind="primary" onclick={go}>Open in Flash</Button>
  {/snippet}
</Dialog>
