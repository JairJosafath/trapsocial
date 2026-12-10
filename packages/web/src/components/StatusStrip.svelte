<script lang="ts">
  import type { App } from '../lib/app.svelte.js';
  import { hrefFor } from '../lib/routes.js';
  import { statusNotes, statusSummary } from '../lib/status.js';

  let { app }: { app: App } = $props();

  const notes = $derived(statusNotes(app.status, app.statusFailed, app.notifications));
  const summary = $derived(app.status ? statusSummary(app.status) : '');
</script>

<section class="strip" aria-label="Status">
  {#each notes as note (note.text)}
    <a class="note {note.level}" href={note.href}>{note.text}</a>
  {/each}
  {#if summary && notes.every((note) => note.level !== 'bad')}
    <a class="quiet-line" href={hrefFor({ name: 'settings', section: 'connections' })}>
      <span class="light ok"></span>
      <span>{summary}</span>
    </a>
  {/if}
</section>
