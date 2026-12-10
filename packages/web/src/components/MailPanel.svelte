<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError, errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { OTHER_PROVIDER_HOW_TO, looksLikeAddress, providerFor } from '../lib/providers.js';
  import { commandProblem } from '../lib/status.js';
  import ConnectionRow from './ConnectionRow.svelte';

  let { app }: { app: App } = $props();

  let address = $state('');
  let password = $state('');
  let host = $state('');
  let port = $state(993);
  let username = $state('');
  let phase = $state<'idle' | 'waiting' | 'linked'>('idle');
  let linkedAddress = $state('');
  let problem = $state('');
  let unlinking = $state('');

  const accounts = $derived(
    (app.status?.connections ?? []).filter((connection) => connection.source === 'email'),
  );
  const now = $derived(app.status?.now ?? 0);
  const provider = $derived(providerFor(address));
  const showForm = $derived(phase !== 'linked');

  onMount(() => app.watchStatus());

  function relayProblem(error: unknown): string {
    return error instanceof ApiError && error.code === 'conflict'
      ? 'No relay is paired yet. Pair the relay first, then link your mail.'
      : errorText(error);
  }

  async function link(event: SubmitEvent) {
    event.preventDefault();
    problem = '';
    const cleanAddress = address.trim().toLowerCase();
    if (!looksLikeAddress(cleanAddress)) {
      problem = 'That does not look like an email address.';
      return;
    }
    const server = host.trim() === '' ? (provider?.host ?? '') : host.trim();
    if (server === '') {
      problem = 'Open Advanced and fill in your provider’s IMAP server.';
      return;
    }
    phase = 'waiting';
    try {
      const command = await app.runCommand({
        type: 'mail.link',
        payload: {
          address: cleanAddress,
          host: server,
          port: host.trim() ? port : (provider?.port ?? port),
          username: username.trim() || cleanAddress,
          password,
        },
      });
      problem = commandProblem(command);
      if (command.status === 'done') {
        linkedAddress = cleanAddress;
        address = password = host = username = '';
        port = 993;
        phase = 'linked';
        await app.refreshStatus();
        return;
      }
    } catch (error) {
      problem = relayProblem(error);
    }
    phase = 'idle';
  }

  async function unlink(account: string) {
    unlinking = account;
    problem = '';
    try {
      problem = commandProblem(
        await app.runCommand({ type: 'mail.unlink', payload: { address: account } }),
      );
      await app.refreshStatus();
    } catch (error) {
      problem = relayProblem(error);
    } finally {
      unlinking = '';
    }
  }
</script>

{#if accounts.length > 0}
  <section class="card" aria-label="Linked mail accounts">
    <h2>Linked mail accounts</h2>
    {#each accounts as account (account.account)}
      <ConnectionRow
        connection={account}
        {now}
        busy={unlinking === account.account}
        onunlink={() => unlink(account.account)}
      />
    {/each}
  </section>
{/if}

{#if phase === 'linked'}
  <p class="note ok" role="status">{linkedAddress} is linked.</p>
  <button class="btn wide" type="button" onclick={() => (phase = 'idle')}>
    Add another account
  </button>
{/if}

{#if showForm}
  <form class="card" onsubmit={link} aria-label="Link a mail account">
    <h2>{accounts.length > 0 ? 'Add another account' : 'Link a mail account'}</h2>
    <p class="muted small">
      SocialTrap only reads. The relay signs in to your mailbox with an app password, which you can
      take away again at any time. Nothing is ever sent from your account.
    </p>
    <label class="field">
      <span>Email address</span>
      <input
        type="email"
        autocomplete="email"
        autocapitalize="none"
        required
        bind:value={address}
        disabled={phase === 'waiting'}
      />
    </label>

    {#if looksLikeAddress(address)}
      <div class="note warn">
        <p>
          <strong>{provider ? `App password for ${provider.name}` : 'Another provider'}</strong>
        </p>
        <ol class="steps">
          {#each provider?.howTo ?? OTHER_PROVIDER_HOW_TO as step (step)}
            <li>{step}</li>
          {/each}
        </ol>
        {#if provider?.caution}
          <p style="margin-top: 6px">{provider.caution}</p>
        {/if}
      </div>
    {/if}

    <label class="field">
      <span>App password</span>
      <input
        type="password"
        autocomplete="off"
        required
        bind:value={password}
        disabled={phase === 'waiting'}
      />
    </label>

    <details open={looksLikeAddress(address) && !provider}>
      <summary class="btn quiet" style="padding: 0">Advanced: server and login name</summary>
      <div style="display: flex; flex-direction: column; gap: 10px; margin-top: 8px">
        <label class="field">
          <span>IMAP server</span>
          <input
            type="text"
            autocapitalize="none"
            autocorrect="off"
            placeholder={provider?.host ?? 'imap.example.com'}
            bind:value={host}
          />
        </label>
        <label class="field">
          <span>Port</span>
          <input type="number" inputmode="numeric" min="1" max="65535" bind:value={port} />
        </label>
        <label class="field">
          <span>Login name, if it is not the address</span>
          <input type="text" autocapitalize="none" autocorrect="off" bind:value={username} />
        </label>
      </div>
    </details>

    {#if phase === 'waiting'}
      <p class="note warn" role="status">Waiting: the relay is signing in to the mailbox…</p>
    {/if}
    {#if problem}
      <p class="note bad" role="alert">{problem}</p>
    {/if}

    <button class="btn primary wide" type="submit" disabled={phase === 'waiting'}>
      {phase === 'waiting' ? 'Linking…' : 'Link this account'}
    </button>
  </form>
{:else if problem}
  <p class="note bad" role="alert">{problem}</p>
{/if}
