<script lang="ts">
  /**
   * Modal overlay for INPA's interactive prompts.
   *
   * The provider exposes a single `inputDialog` field that's set to one
   * of five shapes:
   *   - "message" — informational box with just an OK button
   *   - "text"    — free-form text input
   *   - "number"  — numeric input with min/max
   *   - "hex"     — hex string with min/max
   *   - "digital" — boolean toggle (trueText / falseText)
   *
   * Submit calls `ui.submitInput(value)` which resolves the script's
   * pending Promise; Cancel calls `ui.cancelInput()`. Without us the
   * script blocks indefinitely on variant-mismatch / version-mismatch
   * messageboxes — same behaviour the Node TUI handles.
   */

  import type { UIProvider, InputDialog } from "@emdzej/probe-inpa-ui-provider-core";

  type Props = { ui: UIProvider };
  const { ui }: Props = $props();

  let dialog = $state<InputDialog | null>(null);
  let inputValue = $state<string>("");
  let digitalValue = $state<boolean>(false);

  $effect(() => {
    const provider = ui;
    const refresh = () => {
      const next = provider.getInputDialog();
      // scriptselect is handled by ScriptSelectDialog (richer UI —
      // tree + entries); connect / connect-error are handled by
      // ConnectDialog; toggle-list is handled by TogglelistDialog
      // (multi-select list + free-text "Set:" field). Skip them
      // here so we don't render two modals on top of each other.
      if (
        next &&
        (next.type === "scriptselect" ||
          next.type === "connect" ||
          next.type === "connect-error" ||
          next.type === "toggle-list")
      ) {
        dialog = null;
        return;
      }
      dialog = next ? { ...next } : null;
      // Reset transient input state on each new dialog.
      if (next) {
        inputValue = typeof next.value === "string" ? next.value : String(next.value ?? "");
        digitalValue = next.type === "digital" ? Boolean(next.value) : false;
      }
    };
    refresh();
    return provider.onStateChange(refresh);
  });

  function submit() {
    if (!dialog) return;
    switch (dialog.type) {
      case "message":
        ui.submitInput(undefined);
        break;
      case "number":
      case "hex": {
        const parsed = dialog.type === "hex"
          ? parseInt(inputValue, 16)
          : Number(inputValue);
        ui.submitInput(Number.isFinite(parsed) ? parsed : 0);
        break;
      }
      case "digital":
        ui.submitInput(digitalValue);
        break;
      case "text":
      default:
        ui.submitInput(inputValue);
        break;
    }
  }

  function cancel() {
    if (!dialog) return;
    ui.cancelInput();
  }

  // Keyboard: Enter submits, Escape cancels. Captured at window level
  // so the user doesn't need to focus the modal to press Enter.
  $effect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        submit();
        e.preventDefault();
      } else if (e.key === "Escape") {
        cancel();
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

{#if dialog}
  <div
    class="fixed inset-0 z-40 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-[2px] dark:bg-black/60"
    role="dialog"
    aria-modal="true"
  >
    <div class="w-full max-w-md rounded-2xl border border-divider bg-surface shadow-lift">
      <header class="border-b border-divider px-5 py-3.5 text-[15px] font-semibold text-foreground">
        {dialog.title || "INPA"}
      </header>
      <section class="space-y-3 px-4 py-3 text-sm text-foreground">
        <p class="whitespace-pre-wrap">{dialog.text}</p>

        {#if dialog.type === "text" || dialog.type === "number" || dialog.type === "hex"}
          <!-- svelte-ignore a11y_autofocus — autofocus is the right
               UX for a transient prompt the user just triggered. -->
          <input
            type={dialog.type === "number" ? "number" : "text"}
            class="w-full rounded-md border border-divider bg-base px-2 py-1 text-foreground outline-none focus:ring-1 focus:ring-accent"
            bind:value={inputValue}
            autofocus
          />
          {#if dialog.type === "number" || dialog.type === "hex"}
            <p class="text-xs text-faint">
              min: {dialog.min ?? "—"} · max: {dialog.max ?? "—"}
            </p>
          {/if}
        {:else if dialog.type === "digital"}
          <label class="flex items-center gap-2">
            <input type="checkbox" bind:checked={digitalValue} />
            <span>{digitalValue ? (dialog.trueText ?? "true") : (dialog.falseText ?? "false")}</span>
          </label>
        {/if}
      </section>
      <footer class="flex justify-end gap-2 border-t border-divider bg-elevated/40 px-5 py-3">
        {#if dialog.type !== "message"}
          <button
            type="button"
            class="rounded-lg px-3 py-1.5 text-sm text-muted hover:bg-elevated hover:text-foreground"
            onclick={cancel}
          >
            Cancel
          </button>
        {/if}
        <button
          type="button"
          class="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-accent-muted"
          onclick={submit}
        >
          OK
        </button>
      </footer>
    </div>
  </div>
{/if}
