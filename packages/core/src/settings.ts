/**
 * The owner's settings: people, groups and rules (design 5.5). Together they
 * are everything the filter engine needs besides the message.
 */
import type { Platform } from './message.js';

/** `id`: compared with `sender.id`. `name`: compared with `sender.name`. */
export const IDENTITY_KINDS = ['id', 'name'] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];

/**
 * One way a person shows up as a sender: a WhatsApp number, an email address,
 * an Instagram account (`kind: 'id'`), or the display name LinkedIn and
 * Facebook put in their notification emails (`kind: 'name'`).
 */
export interface Identity {
  platform: Platform;
  kind: IdentityKind;
  value: string;
}

/** What the app sends to create or change a person. */
export interface PersonInput {
  name: string;
  identities: Identity[];
}

export interface Person extends PersonInput {
  /** Given by the backend. */
  id: string;
}

/**
 * A group chat the backend knows of. Groups are never created by hand: they
 * appear when the relay lists them or when a message from one arrives, and
 * start as not allowed.
 */
export interface Group {
  platform: Platform;
  /** The platform's chat id, equal to `chat.id` of the group's messages. */
  id: string;
  name: string;
  allowed: boolean;
}

export const RULE_FIELDS = [
  'platform',
  'account',
  'sender.id',
  'sender.name',
  'chat.type',
  'chat.id',
  'chat.name',
  'kind',
  'subject',
  'text',
  'labels',
] as const;

/** A field of the message a condition can look at. */
export type RuleField = (typeof RULE_FIELDS)[number];

/** Operators whose `value` is one string. */
export const TEXT_OPERATORS = [
  'is',
  'isNot',
  'contains',
  'startsWith',
  'endsWith',
  'matches',
] as const;
export type TextOperator = (typeof TEXT_OPERATORS)[number];

/** Operators whose `value` is a list of strings. */
export const LIST_OPERATORS = ['in', 'containsAny'] as const;
export type ListOperator = (typeof LIST_OPERATORS)[number];

export const RULE_OPERATORS = [...TEXT_OPERATORS, ...LIST_OPERATORS] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];

export type Condition =
  | { field: RuleField; op: TextOperator; value: string }
  | { field: RuleField; op: ListOperator; value: string[] };

export const RULE_MATCH_MODES = ['all', 'any'] as const;
/** Whether all conditions must hold, or any one of them. */
export type RuleMatchMode = (typeof RULE_MATCH_MODES)[number];

/** What the app sends to create or change a rule, and to test one. */
export interface RuleInput {
  name: string;
  /** A rule that is switched off is kept but never matches. */
  enabled: boolean;
  match: RuleMatchMode;
  conditions: Condition[];
}

export interface Rule extends RuleInput {
  /** Given by the backend. */
  id: string;
}

/** Everything the filter engine reads. */
export interface FilterSettings {
  people: readonly Person[];
  groups: readonly Group[];
  /** In the order the owner arranged them; the first match wins. */
  rules: readonly Rule[];
}
