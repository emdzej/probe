<script lang="ts">
  /**
   * Modal for the script-driven connect flow.
   *
   * Watches the provider's `inputDialog` for a `type === 'connect'`
   * payload — set by `UIProvider.ensureConnected()`, which the
   * dispatcher's `INPAapiInit` awaits. When the dialog appears:
   *
   *   1. We render a modal explaining what's happening — current
   *      interface, current connection state — with a Connect
   *      button (the user gesture Web Serial requires for
   *      `requestPort()` lives here) and a Skip button.
   *   2. Watching `connection.phase`: as soon as it becomes
   *      "connected", auto-resolve via `ui.submitInput(undefined)` —
   *      the dispatcher continues to `provider.init()` which will
   *      pull the freshly-built transport from `getActiveTransport`
   *      and open the cable.
   *   3. Skip resolves via `ui.cancelInput()`; the dispatcher's
   *      `provider.init()` then fails the connect step naturally
   *      (transport callback returns null), the script continues,
   *      and subsequent jobs will emit `job:error` until the user
   *      reconnects manually from Settings.
   */
  import { Button, Badge, Dialog, Notice } from "@emdzej/bimmerz-ui";

  import type { UIProvider, InputDialog } from "@emdzej/probe-inpa-ui-provider-core";
  import { app } from "../lib/state.svelte";
  import { connection, connect, disconnect } from "../lib/connection.svelte";
  import { ConnectButton } from "@emdzej/probe-ediabas-web-ui";

  type Props = { ui: UIProvider };
  const { ui }: Props = $props();

  let dialog = $state<InputDialog | null>(null);
  // Two modes: 'connect' (initial; show settings) and 'connect-error'
  // (post-failure; show retry/continue/stop). Mode is derived from
  // the dialog type so the same modal handles both.
  const isErrorDialog = $derived(dialog?.type === "connect-error");

  $effect(() => {
    const refresh = () => {
      const next = ui.getInputDialog();
      dialog =
        next && (next.type === "connect" || next.type === "connect-error")
          ? { ...next }
          : null;
    };
    refresh();
    return ui.onStateChange(refresh);
  });

  // Once the connection flips to `connected` while the *connect*
  // modal is open, auto-resolve so the dispatcher can finish
  // `INPAapiInit`. Skipped for the error variant — the user has to
  // pick retry/continue/stop explicitly there.
  $effect(() => {
    if (dialog?.type === "connect" && connection.phase === "connected") {
      ui.submitInput(undefined);
    }
  });

  function doConnect(): void {
    // `connect()` from connection.svelte runs the Web Serial port
    // picker inside this click's user-gesture chain. The phase
    // watcher above auto-closes the modal once it succeeds.
    void connect();
  }

  function skip(): void {
    ui.cancelInput();
  }

  function openSettings(): void {
    app.showSettings = true;
  }

  // Error-mode actions. Each resolves the dialog with the matching
  // string; the dispatcher's INPAapiInit loop reads it and decides
  // whether to retry the init, continue with a broken connection,
  // or throw to halt the script.
  function retry(): void {
    ui.submitInput("retry");
  }
  function continueAnyway(): void {
    ui.submitInput("continue");
  }
  function stopScript(): void {
    ui.submitInput("stop");
  }
</script>

{#if dialog}
  <!-- The script waits on this answer: no Escape, no backdrop click. -->
  <Dialog
    open
    size="sm"
    dismissable={false}
    title={isErrorDialog ? "EDIABAS connection failed" : "EDIABAS connection"}
    description={isErrorDialog
      ? "The script's INPAapiInit couldn't open the link."
      : "The script is starting the diagnostic link. The browser only opens a serial port after a click, so press Connect."}
  >
    {#if isErrorDialog}
      <div class="space-y-3 text-muted">
        <Notice tone="error">{dialog.text}</Notice>
        <p class="text-xs text-faint">
          <span class="text-muted">Retry</span> opens the connection again so you can change settings first.
          <span class="text-muted">Continue</span> lets the script go on; its <code>INPAapiJob</code> calls fail until
          you reconnect. <span class="text-muted">Stop</span> ends the script.
        </p>
      </div>
    {:else}
      <div class="space-y-3 text-muted">
        <div class="flex items-center justify-between">
          <span>Connection</span>
          <span class="font-mono text-foreground">
            {#if app.config.mode === "client"}
              {#if app.config.connectionMethod === "connect"}
                Bimmerz Connect
              {:else}
                {app.config.serverUrl ?? "(server URL not set)"}
              {/if}
            {:else}
              {app.config.interface}
            {/if}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span>Status</span>
          <Badge
            tone={connection.phase === "connected"
              ? "success"
              : connection.phase === "connecting"
                ? "warning"
                : connection.phase === "error"
                  ? "error"
                  : "neutral"}>{connection.message}</Badge
          >
        </div>
        {#if connection.errorMessage}
          <Notice tone="error">{connection.errorMessage}</Notice>
        {/if}
      </div>
    {/if}
    {#snippet footer()}
      {#if isErrorDialog}
        <Button variant="ghost" class="mr-auto text-rose-700 hover:text-rose-800 dark:text-rose-400" onclick={stopScript}>Stop script</Button>
        <Button variant="ghost" onclick={continueAnyway}>Continue</Button>
        <Button variant="primary" onclick={retry}>Retry</Button>
      {:else}
        <Button size="sm" class="mr-auto" onclick={openSettings}>Settings…</Button>
        <Button variant="ghost" onclick={skip}>Skip</Button>
        <ConnectButton
          phase={connection.phase}
          message={connection.message}
          errorMessage={connection.errorMessage ?? undefined}
          onconnect={doConnect}
          ondisconnect={disconnect}
        />
      {/if}
    {/snippet}
  </Dialog>
{/if}
