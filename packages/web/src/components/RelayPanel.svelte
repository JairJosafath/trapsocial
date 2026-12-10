<script lang="ts">
  import type { RelayPairingResponse } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import { errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { ago } from '../lib/format.js';

  let { app }: { app: App } = $props();

  let pairing = $state<RelayPairingResponse | null>(null);
  let busy = $state(false);
  let problem = $state('');
  let wasPaired = $state(false);

  const relay = $derived(app.status?.relay);
  const now = $derived(app.status?.now ?? 0);
  // For a first pairing the code has done its work once the relay is heard from.
  const waiting = $derived(pairing !== null && (wasPaired || relay?.online !== true));
  const expired = $derived(pairing !== null && now > pairing.expiresAt);

  onMount(() => app.watchStatus());

  async function showCode() {
    busy = true;
    problem = '';
    try {
      wasPaired = relay?.paired === true;
      pairing = await app.api.createRelayPairing();
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }
</script>

<section class="card" aria-label="Relay">
  <div class="row" style="padding: 0">
    <span class="light" class:ok={relay?.online} class:bad={relay?.paired && !relay.online}></span>
    <h2 class="grow" data-testid="relay-state">
      {#if !relay}
        Checking the relay…
      {:else if relay.online}
        The relay is online
      {:else if relay.paired}
        The relay is offline
      {:else}
        No relay is paired yet
      {/if}
    </h2>
  </div>

  {#if relay?.paired}
    <p class="muted small">
      {#if relay.lastHeartbeatAt !== undefined}
        Last heard from {ago(relay.lastHeartbeatAt, now)}.
      {:else}
        It has not been heard from yet.
      {/if}
      {#if relay.version}Version {relay.version}.{/if}
      {#if relay.queued}{relay.queued} waiting to be sent.{/if}
    </p>
    {#if !relay.online}
      <p class="muted">
        Check that the Raspberry Pi has power and internet. Messages it received are kept on the Pi
        and sent when it is back.
      </p>
    {/if}
  {:else if relay}
    <p class="muted">
      The relay is the program on your Raspberry Pi that listens to WhatsApp and your mail. Install
      it with the setup guide; when it asks for a pairing code, show one here and type it on the Pi.
    </p>
  {/if}

  {#if pairing && waiting}
    <p class="label">Pairing code</p>
    <p class="code" data-testid="relay-code">{pairing.code}</p>
    <p class="muted small" role="status">
      {#if expired}
        This code has expired. Ask for a new one.
      {:else}
        Type it on the Pi. It works once, for ten minutes.
        {wasPaired ? '' : 'Waiting for the relay…'}
      {/if}
    </p>
    {#if wasPaired}
      <button class="btn quiet" type="button" onclick={() => (pairing = null)}>
        Hide the code
      </button>
    {/if}
  {/if}

  {#if relay && (!pairing || expired || !waiting)}
    <div class="actions">
      <button
        class="btn"
        class:primary={!relay.paired}
        type="button"
        onclick={showCode}
        disabled={busy}
      >
        {relay.paired ? 'Pair a relay again' : 'Show a pairing code'}
      </button>
    </div>
    {#if relay.paired}
      <p class="muted small">Pairing again replaces the relay that is paired now.</p>
    {/if}
  {/if}

  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}
</section>
