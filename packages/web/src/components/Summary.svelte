<script lang="ts">
  import { onMount } from 'svelte';
  import type { App } from '../lib/app.svelte.js';
  import { sourceLabel } from '../lib/format.js';
  import { LIGHT_WORDS, connectionLight, connectionProblem, type Light } from '../lib/status.js';

  let { app }: { app: App } = $props();

  onMount(() => app.watchStatus());

  interface Line {
    name: string;
    light: Light;
    words: string;
  }

  const lines = $derived.by((): Line[] => {
    const status = app.status;
    const result: Line[] = [
      {
        name: 'Notifications on this phone',
        light: app.notifications === 'on' ? 'ok' : app.notifications === 'lapsed' ? 'bad' : 'off',
        words: app.notifications === 'on' ? 'On' : 'Off',
      },
    ];
    if (!status) return result;
    result.push({
      name: 'Relay',
      light: status.relay.online ? 'ok' : status.relay.paired ? 'bad' : 'off',
      words: status.relay.online ? 'Online' : status.relay.paired ? 'Offline' : 'Not paired',
    });
    for (const connection of status.connections) {
      const light = connectionLight(connection);
      result.push({
        name: `${sourceLabel(connection.source)} · ${connection.account}`,
        light,
        words: connectionProblem(connection) || LIGHT_WORDS[light],
      });
    }
    if (!status.connections.some((connection) => connection.source === 'whatsapp')) {
      result.push({ name: 'WhatsApp', light: 'off', words: 'Not linked' });
    }
    if (!status.connections.some((connection) => connection.source === 'email')) {
      result.push({ name: 'Email', light: 'off', words: 'Not linked' });
    }
    return result;
  });
</script>

<ul class="rows" aria-label="Summary">
  {#each lines as line (line.name)}
    <li>
      <div class="row">
        <span class="light {line.light === 'off' ? '' : line.light}"></span>
        <span class="grow clip">{line.name}</span>
        <span class="muted small">{line.words}</span>
      </div>
    </li>
  {/each}
</ul>
<p class="muted">
  Whatever you skipped is in Settings. From here on, SocialTrap stays quiet unless a message passes
  your filters.
</p>
