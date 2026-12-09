<script lang="ts">
  /**
   * Write-step checksum panel: checks the chosen MS42/MS43 image as soon as it is picked and, when the checksums don't
   * match, offers to correct them before writing (on by default). Hidden for images that aren't MS42/MS43.
   * The view does the correction at write time with `correctChecksumsForWrite`.
   */
  import { Checkbox, Notice } from "@emdzej/bimmerz-ui";
  import { ms4xChecksumStatus, type Ms4xChecksumStatus } from "../../lib/ms4x-checksum-step";

  let {
    file,
    fix = $bindable(true),
    needsFix = $bindable(false),
  }: { file: File | null; fix?: boolean; needsFix?: boolean } = $props();

  let status: Ms4xChecksumStatus = $state(null);

  $effect(() => {
    const f = file;
    status = null;
    fix = true;
    if (!f) return;
    void f.arrayBuffer().then((ab) => {
      if (file === f) status = ms4xChecksumStatus(new Uint8Array(ab));
    });
  });

  $effect(() => {
    needsFix = status !== null && "report" in status && !status.report.allValid;
  });
</script>

{#if status}
  {#if "error" in status}
    <Notice tone="warning" title="Couldn't check the checksums">
      {status.error}. Check the image in Checksum before writing.
    </Notice>
  {:else if status.report.allValid}
    <Notice tone="success" title="{status.variant} checksums are correct">The ECU will accept this image.</Notice>
  {:else}
    <Notice tone="warning" title="{status.variant} checksums don't match">
      An image with wrong checksums won't start. This one was edited after its checksums were calculated.
    </Notice>
    <Checkbox bind:checked={fix} hint="Fixed in the data sent to the ECU; the file itself is not changed.">
      Correct the checksums before writing
    </Checkbox>
  {/if}
{/if}
