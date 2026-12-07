<script lang="ts">
  import { onDestroy } from "svelte";
  import LineStatus, { lineProblem } from "./LineStatus.svelte";
  import ToolPage from "./ToolPage.svelte";
  import Step from "./Step.svelte";
  import RunStatus from "./RunStatus.svelte";
  import FileDrop from "../../../../shared/FileDrop.svelte";
  import { BTN, BTN_DANGER, OPTS, SELECT } from "./styles";
  import {
    bm,
    releaseBootmode,
    probeBootmodeSession,
    readBootmodeFlash,
    writeBootmodeFlash,
    verifyBundleIntegrityWeb,
    isWebSerialSupported,
  } from "../../lib/bootmode-session.svelte";
  import {
    verifyMs4xChecksums,
    rewriteMs4xChecksums,
  } from "@emdzej/probe-nfs-flash-data";

  const AM29F400B_TOTAL_BYTES = 0x80000;

  const supported = isWebSerialSupported();
  /* Actions borrow the header cable's line on demand (no Connect button here); it goes back when the page is left. */
  const connected = $derived(lineProblem() === null);
  onDestroy(() => void releaseBootmode());

  let baudRate: number = $state(19200);
  let skipVerify = $state(false);
  let calculateChecksum = $state(false);
  let writeFile: File | null = $state(null);
  let probeSuccess: boolean | null = $state(null);
  let writeVerified: boolean | null = $state(null);

  const BAUDS = [9600, 19200, 38400, 57600, 115200];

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
  }

  async function handleWrite() {
    if (!writeFile) return;
    writeVerified = null;
    const buf = new Uint8Array(await writeFile.arrayBuffer());
    if (buf.length !== AM29F400B_TOTAL_BYTES) {
      bm.lastError = `image must be exactly ${AM29F400B_TOTAL_BYTES} bytes (got ${buf.length})`;
      return;
    }

    // Optional MS42/MS43 CRC-16 recompute before flashing.
    if (calculateChecksum) {
      try {
        const pre = verifyMs4xChecksums(buf);
        if (!pre.allValid) rewriteMs4xChecksums(buf);
      } catch (err) {
        bm.lastError = `--calculate-checksum failed: ${(err as Error).message}`;
        return;
      }
    }

    const result = await writeBootmodeFlash(baudRate, buf, { skipVerify });
    writeVerified = result ? result.verified : null;
  }

  function setWriteFile(file: File | null): void {
    writeFile = file;
    writeVerified = null;
    bm.lastError =
      file && file.size !== AM29F400B_TOTAL_BYTES
        ? `${file.name} is ${file.size.toLocaleString()} bytes; a bootmode image must be exactly ${AM29F400B_TOTAL_BYTES.toLocaleString()} (512 KB)`
        : null;
  }
</script>

<ToolPage
  eyebrow="Flash · K-line"
  title="C167 Bootmode"
  description="The Infineon C167 silicon bootstrap loader. Bypasses the BMW firmware: uploads a loader into RAM and drives the flash chip directly. Bench only, with the ECU's BOOT pin grounded."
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
    <div class="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-[13px] text-red-800 dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300">
      <span class="font-semibold">Web Serial unavailable.</span> Bootmode needs direct serial access: use Chrome, Edge or Opera.
    </div>
  {:else}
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
          <div class={OPTS}>
            <label class="flex items-center gap-1.5">
              <input type="checkbox" bind:checked={calculateChecksum} class="accent-accent" />
              Recompute MS4x CRC-16 first
            </label>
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
  {/if}
</ToolPage>
