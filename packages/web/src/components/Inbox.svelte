<script lang="ts">
  import type { MessageList, MessageListItem } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import { errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { listTime, previewLine, senderLine } from '../lib/format.js';
  import { hrefFor } from '../lib/routes.js';
  import StatusStrip from './StatusStrip.svelte';

  let { app, list }: { app: App; list: MessageList } = $props();

  let messages = $state<MessageListItem[]>([]);
  let cursor = $state<string | undefined>(undefined);
  let loaded = $state(false);
  let busy = $state(false);
  let problem = $state('');

  const now = $derived(app.status?.now ?? Math.floor(Date.now() / 1000));

  async function load(more = false) {
    busy = true;
    problem = '';
    try {
      const page = await app.api.listMessages({
        list,
        ...(more && cursor !== undefined ? { cursor } : {}),
      });
      messages = more ? [...messages, ...page.messages] : page.messages;
      cursor = page.nextCursor;
      app.setUnseen(page.unseenPassed);
      loaded = true;
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }

  async function markAllSeen() {
    try {
      const { unseenPassed } = await app.api.markSeen({ allPassed: true });
      app.setUnseen(unseenPassed);
      messages = messages.map((message) => ({ ...message, seen: true }));
    } catch (error) {
      problem = errorText(error);
    }
  }

  onMount(() => {
    void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  });
</script>

<header class="topbar">
  <h1>{list === 'passed' ? 'Passed' : 'Everything else'}</h1>
  {#if list === 'passed' && app.unseenPassed > 0}
    <button class="btn quiet" type="button" onclick={markAllSeen}>Mark all seen</button>
  {/if}
  <button class="btn quiet" type="button" onclick={() => load()} disabled={busy}>Refresh</button>
</header>

<main class="content flush with-tabs">
  <StatusStrip {app} />

  {#if problem}
    <p class="note bad" role="alert" style="margin: 0 16px 10px">{problem}</p>
  {/if}

  {#if messages.length > 0}
    <ul class="messages" aria-label={list === 'passed' ? 'Passed messages' : 'Other messages'}>
      {#each messages as message (message.key)}
        <li>
          <a class="message-row" href={hrefFor({ name: 'message', key: message.key })}>
            <span class="dot" class:unseen={list === 'passed' && !message.seen}>
              {#if list === 'passed' && !message.seen}
                <span class="visually-hidden">Not seen yet</span>
              {/if}
            </span>
            <span class="who clip">{senderLine(message)}</span>
            <span class="when">{listTime(message.receivedAt, now)}</span>
            <span class="preview">{previewLine(message)}{message.textTruncated ? '…' : ''}</span>
            <span class="reason">{message.verdict.reason}</span>
          </a>
        </li>
      {/each}
    </ul>
    {#if cursor !== undefined}
      <div style="padding: 16px">
        <button class="btn wide" type="button" onclick={() => load(true)} disabled={busy}>
          Older messages
        </button>
      </div>
    {/if}
  {:else if loaded}
    <p class="empty">
      {#if list === 'passed'}
        Nothing has passed your filters yet. Messages from your people, your allowed groups and your
        rules show up here.
      {:else}
        Nothing here yet. Everything that does not pass your filters is kept here, quietly.
      {/if}
    </p>
  {:else if !problem}
    <p class="empty">Loading…</p>
  {/if}
</main>
