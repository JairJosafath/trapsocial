<script lang="ts">
  import { PLATFORM_LABELS, type StoredMessage } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import { ApiError, errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { fullTime, openLabel } from '../lib/format.js';
  import { hrefFor } from '../lib/routes.js';

  let { app, messageKey }: { app: App; messageKey: string } = $props();

  let message = $state<StoredMessage | null>(null);
  let problem = $state('');

  const back = $derived(hrefFor({ name: message && !message.verdict.pass ? 'other' : 'passed' }));

  onMount(async () => {
    try {
      const loaded = await app.api.getMessage(messageKey);
      message = loaded;
      // Opening a message does not mark it seen by itself (docs/api.md): the app says so.
      if (!loaded.seen) {
        const { unseenPassed } = await app.api.markSeen({ keys: [loaded.key] });
        app.setUnseen(unseenPassed);
      }
    } catch (error) {
      problem =
        error instanceof ApiError && error.code === 'notFound'
          ? 'This message is no longer kept. Messages are deleted after 90 days.'
          : errorText(error);
    }
  });
</script>

<header class="topbar">
  <a class="btn quiet" href={back} aria-label="Back to the list">‹ Back</a>
  <h1>{message ? PLATFORM_LABELS[message.platform] : 'Message'}</h1>
</header>

<main class="content">
  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {:else if message}
    <article class="card" aria-label="Message">
      <div>
        <h2>{message.sender.name || message.sender.id}</h2>
        {#if message.sender.name && message.sender.name !== message.sender.id}
          <p class="muted small">{message.sender.id}</p>
        {/if}
        {#if message.chat.type === 'group'}
          <p class="muted small">in {message.chat.name ?? message.chat.id}</p>
        {/if}
        <p class="muted small">
          {fullTime(message.receivedAt)} · to {message.account}
        </p>
      </div>
      {#if message.subject}
        <p><strong>{message.subject}</strong></p>
      {/if}
      <p class="message-text">{message.kind === 'call' ? 'Missed call' : message.text}</p>
      {#if message.labels && message.labels.length > 0}
        <p class="muted small">Labels: {message.labels.join(', ')}</p>
      {/if}
    </article>

    <p class="reason" data-testid="verdict">
      {message.verdict.pass ? 'Passed' : 'Did not pass'}: {message.verdict.reason}
    </p>

    {#if message.openLink}
      <a class="btn primary wide" href={message.openLink} rel="noopener noreferrer">
        {openLabel(message.platform)}
      </a>
    {:else}
      <p class="muted small">
        This message came without a link to its conversation. Open
        {PLATFORM_LABELS[message.platform]} to answer it.
      </p>
    {/if}
  {:else}
    <p class="empty">Loading…</p>
  {/if}
</main>
