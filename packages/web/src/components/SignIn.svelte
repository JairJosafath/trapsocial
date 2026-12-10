<script lang="ts">
  import { ApiError, errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';

  let { app }: { app: App } = $props();

  let password = $state('');
  let busy = $state(false);
  let problem = $state('');

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    problem = '';
    try {
      await app.signIn(password);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthorized') {
        problem = 'That is not the password.';
      } else if (error instanceof ApiError && error.code === 'conflict') {
        // docs/api.md, "What the backend adds": 409 until a password exists.
        problem = 'No password has been set yet. Set one as the backend’s setup guide says.';
      } else {
        problem = errorText(error);
      }
    } finally {
      busy = false;
    }
  }
</script>

<form class="card" onsubmit={submit}>
  <p class="muted">
    There is one account: yours. The password is the one that was set when the backend was deployed.
  </p>
  <label class="field">
    <span>Password</span>
    <input type="password" autocomplete="current-password" required bind:value={password} />
  </label>
  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}
  <button class="btn primary wide" type="submit" disabled={busy || password === ''}>
    {busy ? 'Signing in…' : 'Sign in'}
  </button>
</form>
