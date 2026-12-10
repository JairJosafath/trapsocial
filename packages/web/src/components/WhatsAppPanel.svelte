<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError, errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { toInternationalNumber } from '../lib/providers.js';
  import { commandProblem } from '../lib/status.js';
  import ConnectionRow from './ConnectionRow.svelte';

  let { app }: { app: App } = $props();

  let phone = $state('');
  let code = $state('');
  let busy = $state(false);
  let problem = $state('');

  const connection = $derived(
    (app.status?.connections ?? []).find((known) => known.source === 'whatsapp'),
  );
  const now = $derived(app.status?.now ?? 0);
  const linked = $derived(connection?.state === 'connected');

  onMount(() => app.watchStatus());

  function relayProblem(error: unknown): string {
    return error instanceof ApiError && error.code === 'conflict'
      ? 'No relay is paired yet. Pair the relay first, then link WhatsApp.'
      : errorText(error);
  }

  async function pair(event: SubmitEvent) {
    event.preventDefault();
    problem = '';
    const phoneNumber = toInternationalNumber(phone);
    if (phoneNumber === undefined) {
      problem = 'Type your number with its country code, for example +31 6 12345678.';
      return;
    }
    busy = true;
    code = '';
    try {
      const command = await app.runCommand({ type: 'whatsapp.pair', payload: { phoneNumber } });
      problem = commandProblem(command);
      if (command.status === 'done' && command.result) code = command.result.pairingCode;
      await app.refreshStatus();
    } catch (error) {
      problem = relayProblem(error);
    } finally {
      busy = false;
    }
  }

  async function unlink() {
    busy = true;
    problem = '';
    code = '';
    try {
      problem = commandProblem(await app.runCommand({ type: 'whatsapp.unlink', payload: {} }));
      await app.refreshStatus();
    } catch (error) {
      problem = relayProblem(error);
    } finally {
      busy = false;
    }
  }
</script>

<section class="card" aria-label="WhatsApp">
  <div class="row" style="padding: 0">
    <span
      class="light"
      class:ok={linked}
      class:wait={connection?.state === 'connecting'}
      class:bad={connection?.state === 'failed'}
    ></span>
    <h2 class="grow" data-testid="whatsapp-state">
      {#if linked}
        WhatsApp is linked
      {:else if connection?.state === 'failed'}
        WhatsApp needs to be linked again
      {:else if code || connection?.state === 'connecting'}
        Waiting for WhatsApp…
      {:else}
        WhatsApp is not linked
      {/if}
    </h2>
  </div>

  {#if connection && (linked || connection.state === 'failed')}
    <ConnectionRow {connection} {now} {busy} onunlink={unlink} />
  {/if}

  {#if !linked}
    {#if code}
      <p class="label">Pairing code</p>
      <p class="code" data-testid="whatsapp-code">{code}</p>
      <ol class="steps">
        <li>Open WhatsApp on this phone.</li>
        <li>Go to Settings, then Linked devices, then Link a device.</li>
        <li>Choose “Link with phone number instead” and type the code above.</li>
      </ol>
      <p class="muted small" role="status">
        Waiting for WhatsApp to confirm. This screen updates by itself. The code works for a few
        minutes.
      </p>
    {:else}
      <p class="muted small">
        SocialTrap becomes a linked device of your WhatsApp, like WhatsApp Web. It only reads:
        nothing is ever sent through it. You get a code to type into WhatsApp, so no second screen
        is needed.
      </p>
    {/if}

    <form onsubmit={pair} style="display: flex; flex-direction: column; gap: 10px">
      <label class="field">
        <span>Your WhatsApp number, with country code</span>
        <input
          type="tel"
          autocomplete="tel"
          inputmode="tel"
          placeholder="+31 6 12345678"
          bind:value={phone}
          disabled={busy}
        />
      </label>
      <button class="btn wide" class:primary={!code} type="submit" disabled={busy}>
        {#if busy}
          Asking the relay…
        {:else if code || connection}
          Ask for a new code
        {:else}
          Get a pairing code
        {/if}
      </button>
    </form>
  {/if}

  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}
</section>
