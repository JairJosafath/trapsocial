/** The owner's people, groups and rules in the table. */
import { randomBytes } from 'node:crypto';
import type {
  FilterSettings,
  Group,
  Person,
  PersonInput,
  Platform,
  Rule,
  RuleInput,
} from '@socialtrap/core';
import type { Deps } from './deps.js';
import { conflict, notFound } from './http.js';
import { all, type Item } from './table.js';

const newId = (prefix: string): string => `${prefix}-${randomBytes(8).toString('hex')}`;
const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

// --- people ----------------------------------------------------------------

const PERSON = 'PERSON';
type PersonItem = Item & PersonInput;

const toPerson = (item: PersonItem): Person => ({
  id: item.sk,
  name: item.name,
  identities: item.identities,
});

export async function listPeople(deps: Deps): Promise<Person[]> {
  return ((await all(deps.table, PERSON)) as PersonItem[]).map(toPerson).sort(byName);
}

export async function createPerson(deps: Deps, input: PersonInput): Promise<Person> {
  const id = newId('p');
  await deps.table.put({ pk: PERSON, sk: id, name: input.name, identities: input.identities });
  return { id, ...input };
}

export async function updatePerson(deps: Deps, id: string, input: PersonInput): Promise<Person> {
  const found = await deps.table.update(
    { pk: PERSON, sk: id },
    { name: input.name, identities: input.identities },
  );
  if (!found) throw notFound('person');
  return { id, ...input };
}

export async function deletePerson(deps: Deps, id: string): Promise<void> {
  if (!(await deps.table.get({ pk: PERSON, sk: id }))) throw notFound('person');
  await deps.table.delete({ pk: PERSON, sk: id });
}

// --- groups ----------------------------------------------------------------

const GROUP = 'GROUP';
type GroupItem = Item & Group;
const groupKey = (platform: string, id: string) => ({ pk: GROUP, sk: `${platform}#${id}` });

const toGroup = (item: GroupItem): Group => ({
  platform: item.platform,
  id: item.id,
  name: item.name,
  allowed: item.allowed,
});

export async function listGroups(deps: Deps): Promise<Group[]> {
  return ((await all(deps.table, GROUP)) as GroupItem[]).map(toGroup).sort(byName);
}

export async function setGroupAllowed(
  deps: Deps,
  platform: string,
  id: string,
  allowed: boolean,
): Promise<Group> {
  const key = groupKey(platform, id);
  if (!(await deps.table.update(key, { allowed }))) throw notFound('group');
  const item = (await deps.table.get(key)) as GroupItem | undefined;
  if (!item) throw notFound('group');
  return toGroup(item);
}

/**
 * Makes sure the backend knows a group: adds it, not allowed, when it is
 * new, and keeps its name up to date. `name` may be absent when a message
 * does not carry it; the id then stands in until a name is known.
 */
export async function noteGroup(
  deps: Deps,
  platform: Platform,
  id: string,
  name: string | undefined,
): Promise<Group> {
  const key = groupKey(platform, id);
  const fresh: Group = { platform, id, name: name ?? id, allowed: false };
  if (await deps.table.put({ ...key, ...fresh }, { ifAbsent: true })) return fresh;
  const existing = (await deps.table.get(key)) as GroupItem | undefined;
  if (!existing) return fresh;
  const group = toGroup(existing);
  if (name !== undefined && name !== group.name) {
    await deps.table.update(key, { name });
    group.name = name;
  }
  return group;
}

// --- rules -----------------------------------------------------------------

const RULE = 'RULE';
const ORDER_KEY = { pk: 'META', sk: 'RULE_ORDER' } as const;
type RuleItem = Item & RuleInput;

const toRule = (item: RuleItem): Rule => ({
  id: item.sk,
  name: item.name,
  enabled: item.enabled,
  match: item.match,
  conditions: item.conditions,
});

async function ruleOrder(deps: Deps): Promise<string[]> {
  const item = await deps.table.get(ORDER_KEY);
  return Array.isArray(item?.['ids']) ? (item['ids'] as string[]) : [];
}

/** The rules in the owner's order; a rule the order does not name comes last. */
export async function listRules(deps: Deps): Promise<Rule[]> {
  const [items, order] = await Promise.all([all(deps.table, RULE), ruleOrder(deps)]);
  const place = new Map(order.map((id, index) => [id, index]));
  return (items as RuleItem[])
    .map(toRule)
    .sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity));
}

export async function createRule(deps: Deps, input: RuleInput): Promise<Rule> {
  const id = newId('r');
  await deps.table.put({ pk: RULE, sk: id, ...input });
  // Written as the full list, so a rule the order missed is put in its place too.
  const ids = (await listRules(deps)).map((rule) => rule.id);
  await deps.table.put({ ...ORDER_KEY, ids });
  return { id, ...input };
}

export async function updateRule(deps: Deps, id: string, input: RuleInput): Promise<Rule> {
  if (!(await deps.table.update({ pk: RULE, sk: id }, { ...input }))) throw notFound('rule');
  return { id, ...input };
}

export async function deleteRule(deps: Deps, id: string): Promise<void> {
  if (!(await deps.table.get({ pk: RULE, sk: id }))) throw notFound('rule');
  await deps.table.delete({ pk: RULE, sk: id });
  const ids = (await ruleOrder(deps)).filter((other) => other !== id);
  await deps.table.put({ ...ORDER_KEY, ids });
}

export async function reorderRules(deps: Deps, ids: string[]): Promise<Rule[]> {
  const rules = await listRules(deps);
  const known = new Set(rules.map((rule) => rule.id));
  if (
    ids.length !== known.size ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => known.has(id))
  ) {
    throw conflict('ids must hold the id of every rule exactly once. Read the rules again.');
  }
  await deps.table.put({ ...ORDER_KEY, ids });
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Everything the filter engine reads, as ingest needs it. */
export async function loadFilterSettings(deps: Deps): Promise<FilterSettings> {
  const [people, groups, rules] = await Promise.all([
    listPeople(deps),
    listGroups(deps),
    listRules(deps),
  ]);
  return { people, groups, rules };
}
