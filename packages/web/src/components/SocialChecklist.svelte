<script lang="ts">
  import { PLATFORM_LABELS } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import type { App } from '../lib/app.svelte.js';
  import {
    SOCIAL_PLATFORMS,
    loadSocial,
    saveSocial,
    type SocialPlatform,
  } from '../lib/onboarding.js';

  let { app }: { app: App } = $props();

  const HOW_TO: Record<SocialPlatform, string> = {
    linkedin:
      'In LinkedIn: Settings, then Notifications, then Messaging. Turn on Email for new messages.',
    facebook:
      'In Facebook: Settings and privacy, then Settings, then Notifications, then Email. Choose all notifications, so messages are included.',
    instagram:
      'In Instagram: Settings, then Notifications, then Email notifications. Turn on what it offers for messages.',
  };

  // The one `app` is made in main.ts and never replaced, so reading it once is right.
  // svelte-ignore state_referenced_locally
  let checklist = $state(loadSocial(app.store));

  const accounts = $derived(
    (app.status?.connections ?? [])
      .filter((connection) => connection.source === 'email')
      .map((connection) => connection.account),
  );

  onMount(() => {
    void app.refreshStatus();
  });

  function save() {
    saveSocial(app.store, checklist);
  }
</script>

<p class="muted">
  These three have no way to read your messages directly. They can email you when a message arrives,
  and SocialTrap reads that email. Turn the emails on in each app and say which of your linked mail
  accounts they go to.
</p>

{#if accounts.length === 0}
  <p class="note warn">Link a mail account first; then you can pick it here.</p>
{/if}

{#each SOCIAL_PLATFORMS as platform (platform)}
  <section class="card" aria-label={PLATFORM_LABELS[platform]}>
    <label class="row" style="padding: 0">
      <span class="grow"><strong>{PLATFORM_LABELS[platform]}</strong> message emails are on</span>
      <input class="switch" type="checkbox" bind:checked={checklist[platform].on} onchange={save} />
    </label>
    <p class="muted small">{HOW_TO[platform]}</p>
    <label class="field">
      <span>They go to</span>
      <select
        bind:value={checklist[platform].account}
        onchange={save}
        disabled={accounts.length === 0}
      >
        <option value="">Choose a mail account</option>
        {#each accounts as account (account)}
          <option value={account}>{account}</option>
        {/each}
        {#if checklist[platform].account && !accounts.includes(checklist[platform].account)}
          <option value={checklist[platform].account}>
            {checklist[platform].account} (not linked)
          </option>
        {/if}
      </select>
    </label>
  </section>
{/each}

<p class="muted small">
  It is not certain that Facebook and Instagram still send an email for every message. What arrives
  shows up under “Everything else” until a person or rule lets it pass.
</p>
