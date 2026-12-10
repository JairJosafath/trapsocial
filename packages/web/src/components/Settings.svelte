<script lang="ts">
  import { PRODUCT_NAME } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import type { App } from '../lib/app.svelte.js';
  import { hrefFor, type SettingsSection } from '../lib/routes.js';
  import { statusNotes } from '../lib/status.js';
  import GroupsPanel from './GroupsPanel.svelte';
  import MailPanel from './MailPanel.svelte';
  import NotificationsPanel from './NotificationsPanel.svelte';
  import PeoplePanel from './PeoplePanel.svelte';
  import RelayPanel from './RelayPanel.svelte';
  import RulesPanel from './RulesPanel.svelte';
  import SocialChecklist from './SocialChecklist.svelte';
  import WhatsAppPanel from './WhatsAppPanel.svelte';

  let {
    app,
    section,
    onsetup,
  }: {
    app: App;
    section: SettingsSection | undefined;
    onsetup: () => void;
  } = $props();

  const SECTIONS: Record<SettingsSection, { title: string; about: string }> = {
    people: { title: 'People', about: 'Who always gets through, and their identities' },
    groups: { title: 'Groups', about: 'Which group chats may notify' },
    rules: { title: 'Rules', about: 'What else passes, with the rule test' },
    connections: { title: 'Status and linking', about: 'The relay, WhatsApp and mail' },
    social: { title: 'LinkedIn, Facebook, Instagram', about: 'Message emails checklist' },
    notifications: { title: 'Notifications', about: 'For this phone' },
  };
  const ORDER: SettingsSection[] = [
    'people',
    'groups',
    'rules',
    'connections',
    'social',
    'notifications',
  ];

  const attention = $derived(
    new Set(
      statusNotes(app.status, app.statusFailed, app.notifications)
        .filter((note) => note.level === 'bad')
        .map((note) => note.href),
    ),
  );

  onMount(() => {
    void app.refreshStatus();
  });
</script>

{#if section}
  <header class="topbar">
    <a class="btn quiet" href={hrefFor({ name: 'settings' })} aria-label="Back to Settings">
      ‹ Settings
    </a>
    <h1>{SECTIONS[section].title}</h1>
  </header>
  <main class="content with-tabs">
    {#if section === 'people'}
      <PeoplePanel {app} />
    {:else if section === 'groups'}
      <GroupsPanel {app} />
    {:else if section === 'rules'}
      <RulesPanel {app} />
    {:else if section === 'connections'}
      <RelayPanel {app} />
      <WhatsAppPanel {app} />
      <MailPanel {app} />
    {:else if section === 'social'}
      <SocialChecklist {app} />
    {:else}
      <NotificationsPanel {app} />
    {/if}
  </main>
{:else}
  <header class="topbar"><h1>Settings</h1></header>
  <main class="content with-tabs">
    <ul class="rows" aria-label="Settings">
      {#each ORDER as name (name)}
        <li>
          <a class="row" href={hrefFor({ name: 'settings', section: name })}>
            <span class="grow">
              <strong>{SECTIONS[name].title}</strong>
              <span class="muted small" style="display: block">{SECTIONS[name].about}</span>
            </span>
            {#if attention.has(hrefFor({ name: 'settings', section: name }))}
              <span class="light bad"><span class="visually-hidden">Needs attention</span></span>
            {/if}
            <span class="chevron" aria-hidden="true">›</span>
          </a>
        </li>
      {/each}
    </ul>

    <ul class="rows">
      <li>
        <button class="row" type="button" onclick={onsetup}>
          <span class="grow">Walk through setup again</span>
          <span class="chevron" aria-hidden="true">›</span>
        </button>
      </li>
      <li>
        <button class="row" type="button" style="color: var(--bad)" onclick={() => app.signOut()}>
          Sign out of this phone
        </button>
      </li>
    </ul>

    <p class="muted small" style="text-align: center">
      {PRODUCT_NAME} only reads. It never sends, replies or marks anything as read.
    </p>
  </main>
{/if}
