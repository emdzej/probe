<script lang="ts">
  import { Badge, Button, FileDrop, Notice, Select } from "@emdzej/bimmerz-ui";
  import ToolPage from "./ToolPage.svelte";
  import { app } from "../../lib/state.svelte";
  import { CHECKSUM_ECUS, correctChecksums, correctedName, detectChecksumEcu, inspectChecksums } from "../../lib/checksum-file";

  let saved = $state<string | null>(null);
  let problem = $state<string | null>(null);

  const st = $derived(app.checksumState);
  /* What the file looks like, to warn when the picked ECU is another one. */
  const detected = $derived(st.bytes ? detectChecksumEcu(st.bytes) : null);
  const mismatch = $derived(!!st.ecu && !!detected && detected !== st.ecu);
  const wrong = $derived(st.report?.rows.filter((r) => !r.ok).length ?? 0);

  function clear() {
    app.checksumState = { ...st, fileName: null, fileSize: null, bytes: null, report: null };
    saved = null;
    problem = null;
  }

  async function loadFile(file: File): Promise<void> {
    clear();
    const bytes = new Uint8Array(await file.arrayBuffer());
    app.checksumState = { ...st, fileName: file.name, fileSize: bytes.length, bytes, report: null };
    inspect();
  }

  function inspect() {
    app.checksumState.report = null;
    saved = null;
    problem = null;
    if (!st.bytes) return;
    try {
      app.checksumState.report = inspectChecksums(st.bytes, st.ecu || undefined);
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
  }

  function saveCorrected() {
    if (!st.bytes || !st.fileName) return;
    problem = null;
    try {
      const out = correctChecksums(st.bytes, st.ecu || undefined);
      const name = correctedName(st.fileName);
      const url = URL.createObjectURL(new Blob([new Uint8Array(out)], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
      saved = name;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
  }

  const hex = (n: number, width: number) => n.toString(16).toUpperCase().padStart(width, "0");
</script>

<ToolPage
  eyebrow="Flash · BIN file"
  title="Checksum"
  description="Check and correct the checksums of a full image or a calibration file. Works with MS42, MS43, BMS46, MSS52, MSS54 and MSS54HP. No cable needed."
>
  {#snippet aside()}
    <label class="flex items-center gap-2 text-[12px] text-muted">
      ECU
      <Select size="sm" bind:value={app.checksumState.ecu} onchange={inspect}>
        <option value="">Auto-detect</option>
        {#each CHECKSUM_ECUS as e (e)}<option value={e}>{e}</option>{/each}
      </Select>
    </label>
  {/snippet}
  <FileDrop
    accept=".bin,.ori"
    label="Drop a full image or calibration file"
    hint=".bin"
    name={st.fileName}
    size={st.fileSize}
    onfile={(f) => void loadFile(f)}
    onclear={clear}
  />

  {#if problem}<Notice tone="error">{problem}</Notice>{/if}

  {#if mismatch}
    <Notice tone="warning" title="This file looks like {detected}">
      You picked {st.ecu}. Correcting it as the wrong ECU would damage the file.
    </Notice>
  {/if}

  {#if st.report}
    {@const report = st.report}
    <div class="flex flex-wrap items-center gap-2 text-[13px] text-muted">
      <Badge>{report.ecu}</Badge>
      <span>{report.content}</span>
      {#if report.ident}<span class="font-mono text-ink">{report.ident}</span>{/if}
      {#if report.allOk}
        <Badge tone="success">{report.rows.length === 1 ? "Checksum correct" : "All checksums correct"}</Badge>
      {:else}
        <Badge tone="error">{wrong} of {report.rows.length} wrong</Badge>
      {/if}
    </div>

    <div class="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
      <table class="w-full text-xs">
        <thead>
          <tr class="border-b border-line text-left text-faint">
            <th class="px-3 py-2 font-medium">Name</th>
            <th class="px-3 py-2 font-medium">Kind</th>
            <th class="px-3 py-2 font-medium">Covers (file offsets)</th>
            <th class="px-3 py-2 font-medium">Stored</th>
            <th class="px-3 py-2 font-medium">Computed</th>
            <th class="px-3 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {#each report.rows as r (r.name)}
            <tr class="border-b border-line/50 last:border-0">
              <td class="whitespace-nowrap px-3 py-2 text-ink">{r.name}</td>
              <td class="px-3 py-2 text-muted">{r.kind}</td>
              <td class="px-3 py-2 font-mono text-muted">
                {r.ranges.map((x) => `${hex(x.start, 5)}–${hex(x.end, 5)}`).join(", ")}
              </td>
              <td class="px-3 py-2 font-mono text-ink">{hex(r.stored, r.bytes * 2)}</td>
              <td class="px-3 py-2 font-mono text-ink">{hex(r.computed, r.bytes * 2)}</td>
              <td class="px-3 py-2"><Badge tone={r.ok ? "success" : "error"}>{r.ok ? "OK" : "Wrong"}</Badge></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    {#if report.note}<Notice tone="info">{report.note}</Notice>{/if}

    {#if !report.allOk}
      <div class="flex flex-wrap items-center gap-3">
        <Button variant="primary" onclick={saveCorrected}>Correct and save</Button>
        <span class="text-[12px] text-muted">
          {#if saved}Saved <span class="font-mono text-ink">{saved}</span>.{:else}Saves a corrected copy. Your file isn't changed.{/if}
        </span>
      </div>
    {/if}
  {/if}
</ToolPage>
