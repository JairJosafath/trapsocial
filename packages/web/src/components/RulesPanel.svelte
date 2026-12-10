<script lang="ts">
  import { STARTER_RULES, type Rule, type RuleInput } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import { ApiError, errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { describeRule } from '../lib/rules.js';
  import RuleEditor from './RuleEditor.svelte';

  let { app }: { app: App } = $props();

  let rules = $state<Rule[]>([]);
  let loaded = $state(false);
  let editing = $state<{ id: string | null; rule: RuleInput } | null>(null);
  let problem = $state('');

  // A starter rule is offered until a rule with its name exists.
  const starters = $derived(
    STARTER_RULES.filter((starter) => !rules.some((rule) => rule.name === starter.name)),
  );

  async function load() {
    try {
      rules = await app.api.listRules();
      loaded = true;
    } catch (error) {
      problem = errorText(error);
    }
  }

  onMount(() => {
    void load();
  });

  async function attempt(action: () => Promise<unknown>) {
    problem = '';
    try {
      await action();
    } catch (error) {
      problem = errorText(error);
    }
    await load();
  }

  const toInput = ({ name, enabled, match, conditions }: RuleInput): RuleInput => ({
    name,
    enabled,
    match,
    conditions,
  });

  function setEnabled(rule: Rule, enabled: boolean) {
    return attempt(() => app.api.updateRule(rule.id, { ...toInput(rule), enabled }));
  }

  function move(index: number, by: -1 | 1) {
    const ids = rules.map((rule) => rule.id);
    const other = index + by;
    const a = ids[index];
    const b = ids[other];
    if (a === undefined || b === undefined) return;
    ids[index] = b;
    ids[other] = a;
    return attempt(async () => {
      try {
        rules = await app.api.reorderRules(ids);
      } catch (error) {
        // Someone else changed the rules; the list is read again by `attempt`.
        if (!(error instanceof ApiError && error.code === 'conflict')) throw error;
      }
    });
  }

  async function save(input: RuleInput) {
    if (!editing) return;
    await (editing.id === null ? app.api.createRule(input) : app.api.updateRule(editing.id, input));
    editing = null;
    await load();
  }

  async function remove() {
    if (editing?.id == null) return;
    await app.api.deleteRule(editing.id);
    editing = null;
    await load();
  }
</script>

{#if editing}
  {#key editing}
    <RuleEditor
      {app}
      rule={editing.rule}
      isNew={editing.id === null}
      onsave={save}
      ondelete={remove}
      oncancel={() => (editing = null)}
    />
  {/key}
{:else}
  <p class="muted">
    A message that is not from one of your people or allowed groups passes when a rule matches it.
    Rules are tried from the top; the first match is the reason shown.
  </p>

  {#if rules.length > 0}
    <ul class="rows" aria-label="Rules">
      {#each rules as rule, index (rule.id)}
        <li>
          <div class="row">
            <input
              class="switch"
              type="checkbox"
              aria-label="{rule.name} switched on"
              checked={rule.enabled}
              onchange={(event) => setEnabled(rule, event.currentTarget.checked)}
            />
            <button
              class="grow"
              type="button"
              style="all: unset; flex: 1; min-width: 0; cursor: pointer"
              aria-label="Edit {rule.name}"
              onclick={() => (editing = { id: rule.id, rule: toInput(rule) })}
            >
              <strong>{rule.name}</strong>
              <span class="muted small clip" style="display: block">{describeRule(rule)}</span>
            </button>
            <button
              class="btn icon quiet"
              type="button"
              aria-label="Move {rule.name} up"
              disabled={index === 0}
              onclick={() => move(index, -1)}
            >
              ↑
            </button>
            <button
              class="btn icon quiet"
              type="button"
              aria-label="Move {rule.name} down"
              disabled={index === rules.length - 1}
              onclick={() => move(index, 1)}
            >
              ↓
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {:else if loaded}
    <p class="muted small">No rules yet.</p>
  {/if}

  {#if loaded && starters.length > 0}
    <h2 class="section-title">Starter rules</h2>
    <ul class="rows" aria-label="Starter rules">
      {#each starters as starter (starter.name)}
        <li>
          <label class="row">
            <input
              class="switch"
              type="checkbox"
              aria-label="{starter.name} switched on"
              checked={false}
              onchange={() => attempt(() => app.api.createRule({ ...starter, enabled: true }))}
            />
            <span class="grow">
              <strong>{starter.name}</strong>
              <span class="muted small" style="display: block">{describeRule(starter)}</span>
            </span>
          </label>
        </li>
      {/each}
    </ul>
    <p class="muted small">Switch one on to add it; then tap it to change or test it.</p>
  {/if}

  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}

  <button
    class="btn wide"
    type="button"
    onclick={() =>
      (editing = {
        id: null,
        rule: {
          name: '',
          enabled: true,
          match: 'all',
          conditions: [{ field: 'text', op: 'contains', value: '' }],
        },
      })}
  >
    Add a rule
  </button>
{/if}
