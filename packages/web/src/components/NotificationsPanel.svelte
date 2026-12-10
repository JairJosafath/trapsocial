<script lang="ts">
  import { errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { isIos, isStandalone } from '../lib/platform.js';

  let { app }: { app: App } = $props();

  let busy = $state(false);
  let problem = $state('');
  let sent = $state(false);

  async function test() {
    busy = true;
    problem = '';
    sent = false;
    try {
      await app.sendTestNotification();
      sent = true;
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }

  async function turnOn() {
    busy = true;
    problem = '';
    sent = false;
    try {
      const result = await app.enableNotifications();
      // Onboarding step 3: ask the permission, then prove it works.
      if (result === 'on') await test();
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }

  async function turnOff() {
    busy = true;
    await app.disableNotifications();
    sent = false;
    busy = false;
  }
</script>

<section class="card" aria-label="Notifications for this phone">
  <div class="row" style="padding: 0">
    <span
      class="light"
      class:ok={app.notifications === 'on'}
      class:bad={app.notifications === 'lapsed' || app.notifications === 'blocked'}
    ></span>
    <h2 class="grow" data-testid="notifications-state">
      {#if app.notifications === 'on'}
        Notifications are on
      {:else if app.notifications === 'lapsed'}
        Notifications stopped working
      {:else if app.notifications === 'blocked'}
        Notifications are blocked
      {:else if app.notifications === 'unsupported'}
        Notifications are not available here
      {:else}
        Notifications are off
      {/if}
    </h2>
  </div>

  {#if app.notifications === 'unsupported'}
    <p class="muted">
      {#if isIos() && !isStandalone()}
        On an iPhone, notifications only work when SocialTrap is opened from the Home Screen. Add it
        to the Home Screen first, then turn them on there.
      {:else}
        This browser cannot receive notifications. On an iPhone you need iOS 16.4 or later.
      {/if}
    </p>
  {:else if app.notifications === 'blocked'}
    <p class="muted">
      You answered “Don’t Allow”. To change that, open the iPhone’s Settings, then Notifications,
      then SocialTrap, and allow notifications. Then come back here.
    </p>
  {:else if app.notifications === 'on'}
    <p class="muted">
      A message that passes your filters shows as “Sender · Platform”. Tapping it opens the message.
      The icon’s badge counts passed messages you have not seen.
    </p>
    <div class="actions">
      <button class="btn" type="button" onclick={test} disabled={busy}>
        Send a test notification
      </button>
      <button class="btn quiet" type="button" onclick={turnOff} disabled={busy}>Turn off</button>
    </div>
  {:else}
    <p class="muted">
      {#if app.notifications === 'lapsed'}
        This phone lost its subscription, so nothing can reach it. Turn notifications on again.
      {:else}
        Your iPhone will ask whether SocialTrap may send notifications. Only messages that pass your
        filters notify.
      {/if}
    </p>
    <button class="btn primary wide" type="button" onclick={turnOn} disabled={busy}>
      {busy ? 'Turning on…' : 'Turn on notifications'}
    </button>
  {/if}

  {#if sent}
    <p class="note ok" role="status">
      A test notification is on its way. It should show within a few seconds.
    </p>
  {/if}
  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}
</section>
