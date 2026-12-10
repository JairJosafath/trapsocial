<script lang="ts">
  import {
    RULE_FIELDS,
    RULE_OPERATORS,
    RULE_TEST,
    parseRuleInput,
    type RuleInput,
    type TestRuleResponse,
  } from '@socialtrap/core';
  import { errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { listTime, previewLine, senderLine } from '../lib/format.js';
  import {
    FIELD_HINTS,
    FIELD_LABELS,
    OPERATOR_LABELS,
    fromDraft,
    isListOperator,
    toDraft,
    type ConditionDraft,
  } from '../lib/rules.js';

  let {
    app,
    rule,
    isNew,
    onsave,
    ondelete,
    oncancel,
  }: {
    app: App;
    rule: RuleInput;
    isNew: boolean;
    onsave: (rule: RuleInput) => Promise<void>;
    ondelete: () => Promise<void>;
    oncancel: () => void;
  } = $props();

  // The editor works on a copy; nothing changes until Save.
  // svelte-ignore state_referenced_locally
  let name = $state(rule.name);
  // svelte-ignore state_referenced_locally
  let enabled = $state(rule.enabled);
  // svelte-ignore state_referenced_locally
  let match = $state(rule.match);
  // svelte-ignore state_referenced_locally
  let conditions = $state<ConditionDraft[]>(rule.conditions.map(toDraft));
  let days = $state<number>(RULE_TEST.defaultDays);
  let result = $state<TestRuleResponse | null>(null);
  let busy = $state(false);
  let problem = $state('');

  const now = $derived(app.status?.now ?? Math.floor(Date.now() / 1000));

  function checked(): RuleInput | null {
    const parsed = parseRuleInput({ name, enabled, match, conditions: conditions.map(fromDraft) });
    if (!parsed.ok) {
      problem = `${parsed.problems.join('; ')}.`;
      return null;
    }
    problem = '';
    return parsed.value;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const input = checked();
    if (!input) return;
    busy = true;
    try {
      await onsave(input);
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }

  async function test() {
    const input = checked();
    if (!input) return;
    busy = true;
    try {
      result = await app.api.testRule({ rule: input, days });
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }

  async function remove() {
    busy = true;
    try {
      await ondelete();
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }
</script>

<form class="card" onsubmit={save} aria-label={isNew ? 'Add a rule' : 'Edit a rule'}>
  <h2>{isNew ? 'Add a rule' : 'Edit a rule'}</h2>
  <label class="field">
    <span>Name</span>
    <input type="text" autocomplete="off" required bind:value={name} />
  </label>
  <label class="row" style="padding: 0">
    <span class="grow">Switched on</span>
    <input class="switch" type="checkbox" bind:checked={enabled} />
  </label>
  <label class="field">
    <span>A message passes when</span>
    <select bind:value={match}>
      <option value="all">all of these hold</option>
      <option value="any">any one of these holds</option>
    </select>
  </label>

  {#each conditions as condition, index (index)}
    <div class="condition">
      <label class="field">
        <span class="visually-hidden">Field of condition {index + 1}</span>
        <select bind:value={condition.field}>
          {#each RULE_FIELDS as field (field)}
            <option value={field}>{FIELD_LABELS[field]}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span class="visually-hidden">Operator of condition {index + 1}</span>
        <select bind:value={condition.op}>
          {#each RULE_OPERATORS as op (op)}
            <option value={op}>{OPERATOR_LABELS[op]}</option>
          {/each}
        </select>
      </label>
      <button
        class="btn icon quiet danger"
        type="button"
        aria-label="Remove condition {index + 1}"
        onclick={() => conditions.splice(index, 1)}
      >
        ✕
      </button>
      <label class="field value">
        <span class="visually-hidden">Value of condition {index + 1}</span>
        <input
          type="text"
          autocapitalize="none"
          autocorrect="off"
          placeholder={isListOperator(condition.op)
            ? 'several, separated by commas'
            : (FIELD_HINTS[condition.field] ?? 'not case-sensitive')}
          bind:value={condition.value}
        />
      </label>
    </div>
  {/each}
  <button
    class="btn quiet"
    type="button"
    onclick={() => conditions.push({ field: 'text', op: 'contains', value: '' })}
  >
    + Add a condition
  </button>

  <div class="note warn">
    <p><strong>Test this rule</strong></p>
    <p class="small">See which of your stored messages its conditions describe. Nothing changes.</p>
    <div class="actions" style="margin-top: 8px; align-items: flex-end">
      <label class="field" style="flex: 1">
        <span>Look back</span>
        <select bind:value={days}>
          <option value={1}>1 day</option>
          <option value={7}>7 days</option>
          <option value={RULE_TEST.maxDays}>{RULE_TEST.maxDays} days</option>
        </select>
      </label>
      <button class="btn" type="button" onclick={test} disabled={busy}>Test</button>
    </div>
  </div>

  {#if result}
    <section aria-label="Test result">
      <p role="status">
        <strong>{result.matched} of {result.scanned}</strong> messages match.
      </p>
      {#if result.messages.length > 0}
        <ul class="messages" style="margin: 8px -16px 0">
          {#each result.messages as message (message.key)}
            <li>
              <div class="message-row">
                <span class="dot"></span>
                <span class="who clip">{senderLine(message)}</span>
                <span class="when">{listTime(message.receivedAt, now)}</span>
                <span class="preview">{previewLine(message)}</span>
                <span class="reason">
                  {#if !message.verdict.pass}
                    This rule would add it
                  {:else if message.verdict.reason === `rule: ${name.trim()}`}
                    Notified by this rule
                  {:else}
                    Notified anyway ({message.verdict.reason})
                  {/if}
                </span>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}

  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}
  <div class="actions">
    <button class="btn primary" type="submit" disabled={busy}>Save</button>
    <button class="btn" type="button" onclick={oncancel}>Cancel</button>
    {#if !isNew}
      <button class="btn quiet danger" type="button" onclick={remove} disabled={busy}>
        Delete
      </button>
    {/if}
  </div>
</form>
