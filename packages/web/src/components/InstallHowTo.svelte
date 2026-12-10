<script lang="ts">
  import { isIos } from '../lib/platform.js';

  const ios = isIos();
</script>

<section class="card">
  <p>
    SocialTrap lives on your Home Screen like an app. That is also what lets it send you
    notifications: on an iPhone, a website in a Safari tab cannot.
  </p>
  <ol class="steps">
    {#if ios}
      <li>Tap the Share button in Safari’s toolbar (the square with the arrow pointing up).</li>
      <li>Scroll down and tap “Add to Home Screen”, then “Add”.</li>
      <li>Close Safari and open SocialTrap from your Home Screen. Setup continues there.</li>
    {:else}
      <li>Open this page in Safari on your iPhone.</li>
      <li>Tap the Share button, then “Add to Home Screen”, then “Add”.</li>
      <li>Open SocialTrap from your Home Screen. Setup continues there.</li>
    {/if}
  </ol>
  <p class="muted small">
    Signing in happens after this step on purpose: the Home Screen app does not share a sign-in with
    Safari.
  </p>
</section>
