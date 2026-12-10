<script lang="ts">
  import type { App } from '../lib/app.svelte.js';
  import {
    STEPS,
    STEP_TITLES,
    effectiveStep,
    isSkippable,
    nextStep,
    previousStep,
    stepNumber,
    type OnboardingState,
    type Step,
  } from '../lib/onboarding.js';
  import { isStandalone } from '../lib/platform.js';
  import GroupsPanel from './GroupsPanel.svelte';
  import InstallHowTo from './InstallHowTo.svelte';
  import MailPanel from './MailPanel.svelte';
  import NotificationsPanel from './NotificationsPanel.svelte';
  import PeoplePanel from './PeoplePanel.svelte';
  import RelayPanel from './RelayPanel.svelte';
  import RulesPanel from './RulesPanel.svelte';
  import SignIn from './SignIn.svelte';
  import SocialChecklist from './SocialChecklist.svelte';
  import Summary from './Summary.svelte';
  import WhatsAppPanel from './WhatsAppPanel.svelte';

  let {
    app,
    progress,
    onchange,
  }: {
    app: App;
    progress: OnboardingState;
    onchange: (next: OnboardingState) => void;
  } = $props();

  const standalone = isStandalone();
  const step = $derived(effectiveStep(progress, { signedIn: app.signedIn, standalone }));
  const first = $derived(standalone ? 'signIn' : 'install');
  // Going back to "Sign in" while signed in would only bounce forward again.
  const canGoBack = $derived(step !== first && step !== 'notifications');

  const INTRO: Partial<Record<Step, string>> = {
    notifications: 'So a message that passes your filters reaches you, and nothing else does.',
    relay: 'The Raspberry Pi at home that listens for you.',
    email: 'Link each mailbox you want watched. You can add more later.',
    whatsapp: 'Link WhatsApp with a pairing code.',
    people: 'Whoever is listed here always gets through.',
    groups: 'Choose which WhatsApp groups may notify you.',
    rules: 'For everything else: what a message must look like to pass.',
    done: 'You are set up.',
  };

  function go(to: Step) {
    onchange({ step: to, finished: false });
    window.scrollTo(0, 0);
  }
</script>

<div class="screen">
  <header class="setup-head">
    <p class="muted small" data-testid="step-count">
      Step {stepNumber(step)} of {STEPS.length}
    </p>
    <div
      class="progress"
      role="progressbar"
      aria-label="Setup progress"
      aria-valuemin="1"
      aria-valuemax={STEPS.length}
      aria-valuenow={stepNumber(step)}
    >
      <div style="width: {(stepNumber(step) / STEPS.length) * 100}%"></div>
    </div>
    <h1>{STEP_TITLES[step]}</h1>
    {#if INTRO[step]}
      <p class="muted">{INTRO[step]}</p>
    {/if}
  </header>

  <main class="content">
    {#if step === 'install'}
      <InstallHowTo />
    {:else if step === 'signIn'}
      <SignIn {app} />
    {:else if step === 'notifications'}
      <NotificationsPanel {app} />
    {:else if step === 'relay'}
      <RelayPanel {app} />
    {:else if step === 'email'}
      <MailPanel {app} />
    {:else if step === 'social'}
      <SocialChecklist {app} />
    {:else if step === 'whatsapp'}
      <WhatsAppPanel {app} />
    {:else if step === 'people'}
      <PeoplePanel {app} />
    {:else if step === 'groups'}
      <GroupsPanel {app} />
    {:else if step === 'rules'}
      <RulesPanel {app} />
    {:else}
      <Summary {app} />
    {/if}
  </main>

  {#if step !== 'signIn'}
    <footer class="setup-foot">
      {#if canGoBack}
        <button
          class="btn quiet"
          type="button"
          onclick={() => {
            go(previousStep(step));
          }}
        >
          Back
        </button>
      {/if}
      <span class="spacer"></span>
      {#if step === 'install'}
        <button
          class="btn"
          type="button"
          onclick={() => {
            go('signIn');
          }}
        >
          Continue in the browser
        </button>
      {:else if step === 'done'}
        <button
          class="btn primary"
          type="button"
          onclick={() => {
            onchange({ step: 'done', finished: true });
            window.location.hash = '#/passed';
          }}
        >
          Open my inbox
        </button>
      {:else}
        {#if isSkippable(step)}
          <button
            class="btn quiet"
            type="button"
            onclick={() => {
              go(nextStep(step));
            }}
          >
            Skip for now
          </button>
        {/if}
        <button
          class="btn primary"
          type="button"
          onclick={() => {
            go(nextStep(step));
          }}
        >
          {#if step === 'notifications' && app.notifications !== 'on'}
            Continue without
          {:else if step === 'relay' && app.status?.relay.online !== true}
            Continue anyway
          {:else}
            Continue
          {/if}
        </button>
      {/if}
    </footer>
  {/if}
</div>
