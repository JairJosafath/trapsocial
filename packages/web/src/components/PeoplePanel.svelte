<script lang="ts">
  import { parsePersonInput, type Identity, type Person } from '@socialtrap/core';
  import { onMount } from 'svelte';
  import { errorText } from '../lib/api.js';
  import type { App } from '../lib/app.svelte.js';
  import { IDENTITY_CHOICES, choiceKey, describeIdentity } from '../lib/rules.js';

  let { app }: { app: App } = $props();

  interface Draft {
    id: string | null;
    name: string;
    identities: Identity[];
  }

  let people = $state<Person[]>([]);
  let loaded = $state(false);
  let draft = $state<Draft | null>(null);
  let busy = $state(false);
  let problem = $state('');

  const blank = (): Identity => ({ platform: 'whatsapp', kind: 'id', value: '' });

  async function load() {
    try {
      people = await app.api.listPeople();
      loaded = true;
    } catch (error) {
      problem = errorText(error);
    }
  }

  onMount(() => {
    void load();
  });

  function edit(person: Person | null) {
    problem = '';
    draft = person
      ? {
          id: person.id,
          name: person.name,
          identities: person.identities.map((identity) => ({ ...identity })),
        }
      : { id: null, name: '', identities: [blank()] };
  }

  /** The offered kinds of identity, plus any this person already has that are not among them. */
  function choices(identity: Identity) {
    const known = IDENTITY_CHOICES.map((choice) => ({
      key: choiceKey(choice),
      label: choice.label,
    }));
    const key = choiceKey(identity);
    return known.some((choice) => choice.key === key)
      ? known
      : [...known, { key, label: `${identity.platform} ${identity.kind}` }];
  }

  function setChoice(identity: Identity, key: string) {
    const [platform, kind] = key.split(':');
    identity.platform = platform as Identity['platform'];
    identity.kind = kind as Identity['kind'];
  }

  function hint(identity: Identity): string {
    return IDENTITY_CHOICES.find((choice) => choiceKey(choice) === choiceKey(identity))?.hint ?? '';
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!draft) return;
    const parsed = parsePersonInput({
      name: draft.name,
      identities: draft.identities.filter((identity) => identity.value.trim() !== ''),
    });
    if (!parsed.ok) {
      problem = `${parsed.problems.join('; ')}.`;
      return;
    }
    busy = true;
    problem = '';
    try {
      await (draft.id === null
        ? app.api.createPerson(parsed.value)
        : app.api.updatePerson(draft.id, parsed.value));
      draft = null;
      await load();
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (draft?.id == null) return;
    busy = true;
    try {
      await app.api.deletePerson(draft.id);
      draft = null;
      await load();
    } catch (error) {
      problem = errorText(error);
    } finally {
      busy = false;
    }
  }
</script>

{#if draft}
  <form
    class="card"
    onsubmit={save}
    aria-label={draft.id === null ? 'Add a person' : 'Edit a person'}
  >
    <h2>{draft.id === null ? 'Add a person' : 'Edit a person'}</h2>
    <label class="field">
      <span>Name</span>
      <input type="text" autocomplete="off" required bind:value={draft.name} />
    </label>

    <p class="label">How this person reaches you</p>
    {#each draft.identities as identity, index (index)}
      <div class="identity">
        <label class="field">
          <span class="visually-hidden">Kind of identity {index + 1}</span>
          <select
            value={choiceKey(identity)}
            onchange={(event) => {
              setChoice(identity, event.currentTarget.value);
            }}
          >
            {#each choices(identity) as choice (choice.key)}
              <option value={choice.key}>{choice.label}</option>
            {/each}
          </select>
        </label>
        <button
          class="btn icon quiet danger"
          type="button"
          aria-label="Remove identity {index + 1}"
          onclick={() => draft?.identities.splice(index, 1)}
        >
          ✕
        </button>
        <label class="field" style="grid-column: 1 / 3">
          <span class="visually-hidden">Identity {index + 1}</span>
          <input
            type="text"
            autocapitalize="none"
            autocorrect="off"
            placeholder={hint(identity)}
            bind:value={identity.value}
          />
        </label>
      </div>
    {/each}
    <button class="btn quiet" type="button" onclick={() => draft?.identities.push(blank())}>
      + Add another identity
    </button>

    {#if problem}
      <p class="note bad" role="alert">{problem}</p>
    {/if}
    <div class="actions">
      <button class="btn primary" type="submit" disabled={busy}>Save</button>
      <button class="btn" type="button" onclick={() => (draft = null)}>Cancel</button>
      {#if draft.id !== null}
        <button class="btn quiet danger" type="button" onclick={remove} disabled={busy}>
          Delete
        </button>
      {/if}
    </div>
  </form>
{:else}
  <p class="muted">
    Messages and missed calls from these people always pass, on every platform you list for them.
  </p>
  {#if people.length > 0}
    <ul class="rows" aria-label="People">
      {#each people as person (person.id)}
        <li>
          <button
            class="row"
            type="button"
            onclick={() => {
              edit(person);
            }}
          >
            <span class="grow">
              <strong>{person.name}</strong>
              <span class="muted small clip" style="display: block">
                {person.identities.map(describeIdentity).join(' · ') || 'No identities yet'}
              </span>
            </span>
            <span class="chevron" aria-hidden="true">›</span>
          </button>
        </li>
      {/each}
    </ul>
  {:else if loaded}
    <p class="empty">Nobody yet.</p>
  {/if}
  {#if problem}
    <p class="note bad" role="alert">{problem}</p>
  {/if}
  <button
    class="btn wide"
    class:primary={people.length === 0}
    type="button"
    onclick={() => {
      edit(null);
    }}
  >
    Add a person
  </button>
{/if}
