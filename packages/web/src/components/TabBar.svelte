<script lang="ts">
  import { hrefFor, type Route } from '../lib/routes.js';

  let { current, unseen }: { current: Route['name']; unseen: number } = $props();
</script>

<nav class="tabbar" aria-label="Screens">
  <a href={hrefFor({ name: 'passed' })} aria-current={current === 'passed' ? 'page' : undefined}>
    <span class="tab-icon">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path d="M4 13l2-8h12l2 8v6H4v-6z" stroke-linejoin="round" />
        <path d="M4 13h5a3 3 0 006 0h5" stroke-linejoin="round" />
      </svg>
      {#if unseen > 0}
        <span class="count" data-testid="unseen-count">{unseen}</span>
      {/if}
    </span>
    Passed
  </a>
  <a href={hrefFor({ name: 'other' })} aria-current={current === 'other' ? 'page' : undefined}>
    <span class="tab-icon">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path d="M4 7h16M4 12h16M4 17h10" stroke-linecap="round" />
      </svg>
    </span>
    Everything else
  </a>
  <a
    href={hrefFor({ name: 'settings' })}
    aria-current={current === 'settings' ? 'page' : undefined}
  >
    <span class="tab-icon">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="3" />
        <path
          d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"
          stroke-linecap="round"
        />
      </svg>
    </span>
    Settings
  </a>
</nav>
