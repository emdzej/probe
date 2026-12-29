<script lang="ts">
  /**
   * Offline BIN tune editor — mirrors `nfsx tune read | apply`.
   *
   * Load an MS42 / MS43 firmware BIN. The read side surfaces every
   * field the CLI's `read` feature exposes (VIN, immo status, ISN,
   * ECU number, software version, full UIF). The apply side lets the
   * user rewrite the VIN or virginize (0xFF-fill) the immobilizer
   * region. Every apply recomputes CRC-16 + add-32 checksums and
   * offers a download of the patched BIN.
   *
   * Zero-hardware — everything runs client-side against a Uint8Array
   * copy of the file.
   */
  import { FileDrop, Button, Notice } from "@emdzej/forma-svelte";
  import { Select } from "@emdzej/bimmerz-ui";
  import { field } from "../../../../shared/field";
  import {
    detectVariant,
    resolveLayout,
    readVin,
    writeVin,
    readImmoStatus,
    readIsn,
    readEcuNumber,
    readSoftwareVersion,
    readUif,
    virginize,
    rewriteMs4xChecksums,
    verifyMs4xChecksums,
    MS4X_EXPECTED_FILE_LENGTH,
    TuneError,
    type Ms4xEcuVariant,
    type FirmwareLayout,
    type UifRow,
    type ImmoStatus,
  } from "@emdzej/probe-nfs-flash-data";

  interface TuneState {
    fileName: string | null;
    fileSize: number | null;
    variant: Ms4xEcuVariant | null;
    layout: FirmwareLayout | null;
    // Snapshots of the currently-loaded buffer's fields.
    vin: string;
    immo: ImmoStatus | null;
    isnHex: string;
    ecuNumber: string;
    softwareVersion: string;
    uif: UifRow[];
    // The mutable working buffer + a flag for whether it's been
    // modified since load (drives the Download button's dirty state).
    buffer: Uint8Array | null;
    dirty: boolean;
    error: string | null;
    // Editable-VIN input state — held separately so we can validate
    // before writing.
    newVin: string;
    showUif: boolean;
  }

  const initial: TuneState = {
    fileName: null,
    fileSize: null,
    variant: null,
    layout: null,
    vin: "",
    immo: null,
    isnHex: "",
    ecuNumber: "",
    softwareVersion: "",
    uif: [],
    buffer: null,
    dirty: false,
    error: null,
    newVin: "",
    showUif: false,
  };

  let s: TuneState = $state({ ...initial });

  /** The ECU the user picked; "" = recognise it from the file. Kept when another file is loaded. */
  let picked = $state<Ms4xEcuVariant | "">("");
  const detected = $derived(s.buffer ? detectVariant(s.buffer) : null);

  const canApplyVin = $derived(
    s.buffer !== null &&
      s.layout !== null &&
      /^[A-Z0-9]{17}$/i.test(s.newVin) &&
      s.newVin.toUpperCase() !== s.vin.toUpperCase(),
  );

  const canVirginize = $derived(
    s.buffer !== null && s.layout !== null && s.immo !== null && !s.immo.virgin,
  );

  function reset(): void {
    s = { ...initial };
  }

  function refreshFieldsFromBuffer(): void {
    if (!s.buffer || !s.layout) return;
    s.vin = readVin(s.buffer, s.layout);
    s.newVin = s.vin;
    s.immo = readImmoStatus(s.buffer, s.layout);
    const isnBytes = readIsn(s.buffer, s.layout);
    s.isnHex = Array.from(isnBytes, (b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    s.ecuNumber = readEcuNumber(s.buffer, s.layout);
    s.softwareVersion = readSoftwareVersion(s.buffer, s.layout);
    s.uif = readUif(s.buffer, s.layout);
  }

  async function loadFile(file: File): Promise<void> {
    reset();
    const buf = new Uint8Array(await file.arrayBuffer());
    s.fileName = file.name;
    s.fileSize = buf.length;
    if (buf.length !== MS4X_EXPECTED_FILE_LENGTH) {
      s.error = `Patches need a full 512 KB image. This file is ${buf.length.toLocaleString("en")} bytes.`;
      return;
    }
    s.buffer = buf;
    readAs();
  }

  /** Read the loaded image as the picked ECU, or as the one it's recognised as. */
  function readAs(): void {
    if (!s.buffer) return;
    s.variant = null;
    s.layout = null;
    s.error = null;
    try {
      const variant = picked || detectVariant(s.buffer);
      if (!variant) {
        s.error = "PROBE can't tell whether this is an MS42 or an MS43 image. Pick the ECU above.";
        return;
      }
      // Every patch ends with a checksum rewrite, so an image whose checksums can't be read isn't patched at all.
      verifyMs4xChecksums(s.buffer, { variant });
      s.layout = resolveLayout(s.buffer, variant);
      s.variant = variant;
      refreshFieldsFromBuffer();
    } catch (err) {
      s.layout = null;
      s.variant = null;
      const why = err instanceof Error ? err.message : String(err);
      s.error = picked ? `This file can't be read as ${picked}: ${why}` : why;
    }
  }

  function applyVinChange(): void {
    if (!s.buffer || !s.layout) return;
    try {
      writeVin(s.buffer, s.layout, s.newVin);
      rewriteMs4xChecksums(s.buffer, { variant: s.variant ?? undefined });
      s.dirty = true;
      s.error = null;
      refreshFieldsFromBuffer();
    } catch (err) {
      s.error =
        err instanceof TuneError || err instanceof Error
          ? err.message
          : String(err);
    }
  }

  function applyVirginize(): void {
    if (!s.buffer || !s.layout) return;
    try {
      virginize(s.buffer, s.layout);
      rewriteMs4xChecksums(s.buffer, { variant: s.variant ?? undefined });
      s.dirty = true;
      s.error = null;
      refreshFieldsFromBuffer();
    } catch (err) {
      s.error = err instanceof Error ? err.message : String(err);
    }
  }

  function download(): void {
    if (!s.buffer || !s.fileName) return;
    // TS 5.7 tightened BlobPart — copy into a fresh ArrayBuffer so
    // Uint8Array<ArrayBufferLike> narrows to ArrayBufferView<ArrayBuffer>.
    const ab = new ArrayBuffer(s.buffer.byteLength);
    new Uint8Array(ab).set(s.buffer);
    const blob = new Blob([ab], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = derivePatchedName(s.fileName);
    a.click();
    URL.revokeObjectURL(url);
  }

  function derivePatchedName(name: string): string {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return `${name}.patched.bin`;
    return `${name.slice(0, dot)}.patched${name.slice(dot)}`;
  }
</script>

<div class="mx-auto max-w-3xl px-8 py-7">
  <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Flash · BIN file</p>
  <div class="mt-1 flex flex-wrap items-center justify-between gap-3">
    <h2 class="text-2xl font-semibold tracking-tight text-ink">Patches</h2>
    <label class="flex items-center gap-2 text-[12px] text-muted">
      ECU
      <Select
        size="sm"
        bind:value={picked}
        onchange={readAs}
        disabled={s.dirty}
        title={s.dirty ? "Download or clear the patched file first" : undefined}
      >
        <option value="">Auto-detect</option>
        <option value="MS42">MS42</option>
        <option value="MS43">MS43</option>
      </Select>
    </label>
  </div>
  <p class="mt-1.5 text-[13px] leading-relaxed text-muted">
    Read firmware fields (VIN, immobilizer, ISN, ECU #, software version,
    full UIF), rewrite the VIN, or virginize immobilizer data. All offline
    — nothing leaves the browser. Every apply recomputes CRC-16 + add-32
    checksums automatically.
  </p>

  <div class="mt-5">
    <FileDrop
      accept=".bin,.ori"
      label="Drop an MS42 / MS43 image"
      hint="512 KB .bin"
      name={s.fileName}
      size={s.fileSize}
      onfile={(f) => void loadFile(f)}
      onclear={reset}
    />
  </div>

  {#if s.fileName && (s.variant || s.dirty)}
    <div class="mt-3 flex flex-wrap items-center gap-2">
      {#if s.variant}
        <span class="rounded-md bg-sunk px-2 py-0.5 font-mono text-xs font-medium text-ink">{s.variant}</span>
      {/if}
      {#if s.dirty}
        <span class="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          modified, not saved
        </span>
        <Button kind="primary"
          class="ml-auto"
          onclick={download}
          >
          Download patched .bin
        </Button>
      {/if}
    </div>
  {/if}

  {#if s.error}
    <Notice tone="danger" class="mt-4">
      {s.error}
    </Notice>
  {/if}

  {#if picked && detected && detected !== picked}
    <Notice tone="warn" title="This file looks like {detected}" class="mt-4">
      You picked {picked}. Patching it as the wrong ECU would damage the file.
    </Notice>
  {/if}

  {#if s.buffer && s.layout}
    <!-- ── Fields (read) ─────────────────────────────────────────── -->
    <div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="rounded-sm border border-line bg-surface p-3">
        <div class="text-xs font-semibold uppercase tracking-wider text-faint">VIN</div>
        <div class="mt-1 font-mono text-sm text-ink">{s.vin || "(empty)"}</div>
      </div>
      <div class="rounded-sm border border-line bg-surface p-3">
        <div class="text-xs font-semibold uppercase tracking-wider text-faint">Immobilizer</div>
        <div class="mt-1 text-sm">
          {#if s.immo?.virgin}
            <span class="rounded-sm bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950/40 dark:text-green-300">
              virgin
            </span>
            <span class="ml-2 text-xs text-faint">no EWS pairing data</span>
          {:else}
            <span class="rounded-sm bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
              paired
            </span>
            <span class="ml-2 font-mono text-xs text-ink">ISN: {s.isnHex}</span>
          {/if}
        </div>
      </div>
      <div class="rounded-sm border border-line bg-surface p-3">
        <div class="text-xs font-semibold uppercase tracking-wider text-faint">ECU number</div>
        <div class="mt-1 font-mono text-sm text-ink">{s.ecuNumber || "(empty)"}</div>
      </div>
      <div class="rounded-sm border border-line bg-surface p-3">
        <div class="text-xs font-semibold uppercase tracking-wider text-faint">Software version</div>
        <div class="mt-1 font-mono text-sm text-ink">{s.softwareVersion || "(empty)"}</div>
      </div>
    </div>

    <!-- ── UIF table (expandable) ────────────────────────────────── -->
    <div class="mt-4 rounded-sm border border-line bg-surface">
      <button
        class="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider text-faint hover:bg-sunk"
        onclick={() => (s.showUif = !s.showUif)}
      >
        <span>UIF table — 14 rows</span>
        <span>{s.showUif ? "▾" : "▸"}</span>
      </button>
      {#if s.showUif}
        <table class="w-full text-xs">
          <thead>
            <tr class="border-t border-line text-left text-faint">
              <th class="px-2 py-1 font-medium">#</th>
              <th class="px-2 py-1 font-medium">VIN</th>
              <th class="px-2 py-1 font-medium">Date</th>
              <th class="px-2 py-1 font-medium">Soft</th>
              <th class="px-2 py-1 font-medium">Serv</th>
            </tr>
          </thead>
          <tbody>
            {#each s.uif as row (row.index)}
              <tr class="border-t border-line/50">
                <td class="px-2 py-1 text-muted">{row.index}</td>
                <td class="px-2 py-1 font-mono text-ink">{row.vin || "—"}</td>
                <td class="px-2 py-1 font-mono text-muted">
                  {Array.from(row.date, (b) => b.toString(16).padStart(2, "0")).join(" ")}
                </td>
                <td class="px-2 py-1 font-mono text-muted">
                  {Array.from(row.soft, (b) => b.toString(16).padStart(2, "0")).join(" ")}
                </td>
                <td class="px-2 py-1 font-mono text-muted">
                  {Array.from(row.serv, (b) => b.toString(16).padStart(2, "0")).join(" ")}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>

    <!-- ── Apply (write) ─────────────────────────────────────────── -->
    <div class="mt-6 grid gap-4 sm:grid-cols-2">
      <div class="rounded-sm border border-line bg-surface p-4">
        <h3 class="text-sm font-semibold text-ink">Rewrite VIN</h3>
        <p class="mt-1 text-xs text-faint">
          Writes the new VIN to all {s.layout.uifRows} UIF rows. Checksums are
          recomputed automatically. 17 chars, [A-Z0-9] only.
        </p>
        <input
          type="text"
          maxlength="17"
          class="{field} mt-2 w-full font-mono"
          bind:value={s.newVin}
          onchange={(e) => (s.newVin = (e.currentTarget as HTMLInputElement).value.toUpperCase())}
          placeholder="WBAXX00000AA00000"
        />
        <Button size="sm"
          class="mt-2 w-full"
          disabled={!canApplyVin}
          onclick={applyVinChange}
          >
          Apply VIN
        </Button>
      </div>
      <div class="rounded-sm border border-line bg-surface p-4">
        <h3 class="text-sm font-semibold text-ink">Virginize</h3>
        <p class="mt-1 text-xs text-faint">
          0xFF-fills the immobilizer region ({s.layout.immoClearSize} bytes @
          0x{s.layout.immoClearOffset.toString(16).toUpperCase()}). Clears ISN
          + EWS pairing so the DME can re-pair via INPA.
        </p>
        <Button size="sm"
          class="mt-2 w-full"
          disabled={!canVirginize}
          onclick={applyVirginize}
          >
          {s.immo?.virgin ? "Already virgin" : "Clear immobilizer"}
        </Button>
      </div>
    </div>
  {/if}
</div>
