<script lang="ts">
  import type { ConnectionReport } from '@socialtrap/core';
  import { ago } from '../lib/format.js';
  import { LIGHT_WORDS, connectionLight, connectionProblem } from '../lib/status.js';

  let {
    connection,
    now,
    busy = false,
    onunlink,
  }: {
    connection: ConnectionReport;
    now: number;
    busy?: boolean;
    onunlink?: () => void;
  } = $props();

  let confirming = $state(false);
  const light = $derived(connectionLight(connection));
</script>

<div class="row" style="padding: 0; align-items: flex-start" data-testid="connection">
  <span class="light {light}" style="margin-top: 7px"></span>
  <div class="grow">
    <p class="clip"><strong>{connection.account}</strong></p>
    <p class="muted small">
      {LIGHT_WORDS[light]}
      {#if connection.state === 'connected'}
        since {ago(connection.since, now)}
        ·
        {connection.lastItemAt !== undefined
          ? `last message ${ago(connection.lastItemAt, now)}`
          : 'nothing received yet'}
      {/if}
    </p>
    {#if connection.state === 'failed'}
      <p class="note bad">{connectionProblem(connection)}</p>
    {/if}
    {#if confirming}
      <div class="actions" style="margin-top: 6px">
        <button
          class="btn danger"
          type="button"
          disabled={busy}
          onclick={() => {
            confirming = false;
            onunlink?.();
          }}
        >
          Yes, unlink
        </button>
        <button class="btn quiet" type="button" onclick={() => (confirming = false)}>Keep</button>
      </div>
    {/if}
  </div>
  {#if onunlink && !confirming}
    <button
      class="btn quiet danger"
      type="button"
      disabled={busy}
      onclick={() => (confirming = true)}
    >
      Unlink
    </button>
  {/if}
</div>
