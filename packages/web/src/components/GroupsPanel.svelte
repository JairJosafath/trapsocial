<script lang="ts">
  import { PLATFORM_LABELS, type Group } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import { ApiError, errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { commandProblem } from '../lib/status.js';

  let { app }: { app: App } = $props();

  let groups = $state<Group[]>([]);
  let loaded = $state(false);
  let fetching = $state(false);
  let problem = $state('');

  async function load() {
    try {
      groups = await app.api.listGroups();
      loaded = true;
    } catch (error) {
      problem = errorText(error);
    }
  }

  /** Asks the relay which WhatsApp groups exist, so they can be allowed before they speak. */
  async function fetchGroups(quiet = false) {
    fetching = true;
    problem = '';
    try {
      const command = await app.runCommand({ type: 'whatsapp.listGroups', payload: {} });
      if (command.status === 'failed' && command.error?.code === 'notLinked') {
        if (!quiet) problem = 'WhatsApp is not linked yet. Link it first.';
      } else if (!quiet) {
        problem = commandProblem(command);
      }
      await load();
    } catch (error) {
      if (!quiet) {
        problem =
          error instanceof ApiError && error.code === 'conflict'
            ? 'No relay is paired yet.'
            : errorText(error);
      }
    } finally {
      fetching = false;
    }
  }

  onMount(async () => {
    await load();
    if (groups.length === 0) await fetchGroups(true);
  });

  async function toggle(group: Group, allowed: boolean) {
    problem = '';
    try {
      const updated = await app.api.updateGroup(group, allowed);
      groups = groups.map((known) =>
        known.platform === group.platform && known.id === group.id ? updated : known,
      );
    } catch (error) {
      problem = errorText(error);
      await load();
    }
  }
</script>

<p class="muted">
  A group is silent until you switch it on here, also for messages from your people. In a group that
  is on, every message passes.
</p>

{#if groups.length > 0}
  <ul class="rows" aria-label="Groups">
    {#each groups as group (`${group.platform}:${group.id}`)}
      <li>
        <label class="row">
          <span class="grow">
            <strong>{group.name}</strong>
            <span class="muted small" style="display: block">
              {PLATFORM_LABELS[group.platform]}
            </span>
          </span>
          <input
            class="switch"
            type="checkbox"
            checked={group.allowed}
            onchange={(event) => toggle(group, event.currentTarget.checked)}
          />
        </label>
      </li>
    {/each}
  </ul>
{:else if loaded && !fetching}
  <p class="empty">No groups are known yet. They appear once WhatsApp is linked.</p>
{/if}

{#if problem}
  <p class="note bad" role="alert">{problem}</p>
{/if}

<button class="btn wide" type="button" onclick={() => fetchGroups()} disabled={fetching}>
  {fetching ? 'Asking WhatsApp for your groups…' : 'Fetch my groups from WhatsApp'}
</button>
