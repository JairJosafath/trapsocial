<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Inbox from './components/Inbox.svelte';
  import MessageDetail from './components/MessageDetail.svelte';
  import Onboarding from './components/Onboarding.svelte';
  import Settings from './components/Settings.svelte';
  import SignIn from './components/SignIn.svelte';
  import TabBar from './components/TabBar.svelte';
  import type { App } from './lib/app.svelte.js';
  import { loadOnboarding, saveOnboarding, type OnboardingState } from './lib/onboarding.js';
  import { parseHash } from './lib/routes.js';

  let { app }: { app: App } = $props();

  let route = $state(parseHash(window.location.hash));
  // The one `app` is made in main.ts and never replaced, so reading it once is right.
  // svelte-ignore state_referenced_locally
  let onboarding = $state<OnboardingState>(loadOnboarding(app.store));

  function setOnboarding(next: OnboardingState) {
    onboarding = next;
    saveOnboarding(app.store, next);
  }

  /** What the app does every time it is opened or comes back to the front. */
  function opened() {
    if (!app.signedIn) return;
    void app.refreshStatus();
    void app.checkNotifications();
  }

  onMount(() => {
    const onHash = () => {
      route = parseHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') opened();
    };
    window.addEventListener('hashchange', onHash);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('hashchange', onHash);
      document.removeEventListener('visibilitychange', onVisible);
    };
  });

  // Runs when the owner signs in, and only then: what `opened` reads and
  // writes along the way must not make it run again.
  $effect(() => {
    if (app.signedIn) untrack(opened);
  });
</script>

{#if app.demo}
  <p class="demo" data-testid="demo-banner">
    Demo: made-up data, nothing is sent anywhere. The password is “demo”.
  </p>
{/if}

{#if !onboarding.finished}
  <Onboarding {app} progress={onboarding} onchange={setOnboarding} />
{:else if !app.signedIn}
  <div class="screen">
    <header class="setup-head"><h1>Sign in</h1></header>
    <main class="content"><SignIn {app} /></main>
  </div>
{:else}
  <div class="screen">
    {#if route.name === 'message'}
      {#key route.key}
        <MessageDetail {app} messageKey={route.key} />
      {/key}
    {:else if route.name === 'settings'}
      <Settings
        {app}
        section={route.section}
        onsetup={() => {
          setOnboarding({ step: 'notifications', finished: false });
        }}
      />
    {:else}
      {#key route.name}
        <Inbox {app} list={route.name} />
      {/key}
    {/if}
  </div>
  {#if route.name !== 'message'}
    <TabBar current={route.name} unseen={app.unseenPassed} />
  {/if}
{/if}
