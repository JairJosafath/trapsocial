/**
 * Checks of what arrives over HTTP before it is stored: envelopes, people and
 * rules. Pure, and they never throw. The limits here are part of the contract
 * in `docs/api.md`.
 */
import { ENVELOPE_SOURCES, type Envelope } from './envelope.js';
import { compilePattern, normaliseSenderId } from './filter.js';
import { PLATFORMS } from './message.js';
import {
  IDENTITY_KINDS,
  LIST_OPERATORS,
  RULE_FIELDS,
  RULE_MATCH_MODES,
  TEXT_OPERATORS,
  type Condition,
  type Identity,
  type PersonInput,
  type RuleInput,
} from './settings.js';

export const LIMITS = {
  /** Characters in an envelope id. */
  envelopeId: 200,
  /** Characters in the name of a person or a rule. */
  name: 100,
  /** Identities of one person. */
  identities: 50,
  /** Conditions of one rule. */
  conditions: 20,
  /** Strings in the value of `in` and `containsAny`. */
  listValues: 50,
  /** Characters in one condition value or identity value. */
  value: 500,
} as const;

/** The value in its checked form, or what is wrong with it. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; problems: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(options: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}

function finish<T>(value: T | undefined, problems: string[]): Parsed<T> {
  return value === undefined || problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

function parseName(value: unknown, problems: string[]): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    problems.push('name must be a non-empty string');
    return undefined;
  }
  if (value.trim().length > LIMITS.name) {
    problems.push(`name must be at most ${String(LIMITS.name)} characters`);
    return undefined;
  }
  return value.trim();
}

function isValueString(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= LIMITS.value;
}

/** Checks an envelope sent to ingest. `raw` may be any JSON value. */
export function parseEnvelope(input: unknown): Parsed<Envelope> {
  if (!isRecord(input)) return { ok: false, problems: ['envelope must be an object'] };
  const problems: string[] = [];
  const { id, source, account, receivedAt, raw } = input;

  if (typeof id !== 'string' || id === '' || id.length > LIMITS.envelopeId) {
    problems.push(`id must be a string of 1 to ${String(LIMITS.envelopeId)} characters`);
  }
  if (!isOneOf(ENVELOPE_SOURCES, source)) {
    problems.push(`source must be one of ${ENVELOPE_SOURCES.join(', ')}`);
  }
  if (typeof account !== 'string' || account === '') {
    problems.push('account must be a non-empty string');
  }
  if (typeof receivedAt !== 'number' || !Number.isFinite(receivedAt) || receivedAt <= 0) {
    problems.push('receivedAt must be a time in seconds since the Unix epoch');
  }
  if (raw === undefined) problems.push('raw is missing');

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    value: { id, source, account, receivedAt, raw } as Envelope,
  };
}

function parseIdentity(input: unknown, where: string, problems: string[]): Identity | undefined {
  if (!isRecord(input)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const { platform, kind, value } = input;
  let ok = true;
  if (!isOneOf(PLATFORMS, platform)) {
    problems.push(`${where}.platform must be one of ${PLATFORMS.join(', ')}`);
    ok = false;
  }
  if (!isOneOf(IDENTITY_KINDS, kind)) {
    problems.push(`${where}.kind must be one of ${IDENTITY_KINDS.join(', ')}`);
    ok = false;
  }
  if (!isValueString(value) || value.trim() === '') {
    problems.push(`${where}.value must be a string of 1 to ${String(LIMITS.value)} characters`);
    ok = false;
  }
  if (!ok || !isOneOf(PLATFORMS, platform) || !isOneOf(IDENTITY_KINDS, kind)) return undefined;
  const text = (value as string).trim();
  if (kind === 'id' && normaliseSenderId(platform, text) === '') {
    problems.push(`${where}.value is not a usable ${platform} id`);
    return undefined;
  }
  return { platform, kind, value: text };
}

/** Checks a person the app wants to create or change. */
export function parsePersonInput(input: unknown): Parsed<PersonInput> {
  if (!isRecord(input)) return { ok: false, problems: ['person must be an object'] };
  const problems: string[] = [];
  const name = parseName(input['name'], problems);

  const identities: Identity[] = [];
  const list = input['identities'];
  if (!Array.isArray(list)) {
    problems.push('identities must be a list');
  } else if (list.length > LIMITS.identities) {
    problems.push(`identities must have at most ${String(LIMITS.identities)} entries`);
  } else {
    list.forEach((item: unknown, index) => {
      const identity = parseIdentity(item, `identities[${String(index)}]`, problems);
      if (identity) identities.push(identity);
    });
  }

  return finish(name === undefined ? undefined : { name, identities }, problems);
}

function parseCondition(input: unknown, where: string, problems: string[]): Condition | undefined {
  if (!isRecord(input)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const { field, op, value } = input;
  if (!isOneOf(RULE_FIELDS, field)) {
    problems.push(`${where}.field must be one of ${RULE_FIELDS.join(', ')}`);
    return undefined;
  }

  if (isOneOf(LIST_OPERATORS, op)) {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > LIMITS.listValues ||
      !value.every(isValueString)
    ) {
      problems.push(
        `${where}.value must be a list of 1 to ${String(LIMITS.listValues)} non-empty strings for ${op}`,
      );
      return undefined;
    }
    return { field, op, value: [...value] };
  }

  if (isOneOf(TEXT_OPERATORS, op)) {
    if (!isValueString(value)) {
      problems.push(
        `${where}.value must be a string of 1 to ${String(LIMITS.value)} characters for ${op}`,
      );
      return undefined;
    }
    if (op === 'matches' && compilePattern(value) === undefined) {
      problems.push(`${where}.value is not a valid regular expression`);
      return undefined;
    }
    return { field, op, value };
  }

  problems.push(`${where}.op must be one of ${[...TEXT_OPERATORS, ...LIST_OPERATORS].join(', ')}`);
  return undefined;
}

/**
 * Checks a rule the app wants to create, change or test. `enabled` may be
 * left out and is then `true`.
 */
export function parseRuleInput(input: unknown): Parsed<RuleInput> {
  if (!isRecord(input)) return { ok: false, problems: ['rule must be an object'] };
  const problems: string[] = [];
  const name = parseName(input['name'], problems);

  const enabled = input['enabled'] ?? true;
  if (typeof enabled !== 'boolean') problems.push('enabled must be true or false');

  const match = input['match'];
  if (!isOneOf(RULE_MATCH_MODES, match)) {
    problems.push(`match must be one of ${RULE_MATCH_MODES.join(', ')}`);
  }

  const conditions: Condition[] = [];
  const list = input['conditions'];
  if (!Array.isArray(list) || list.length === 0 || list.length > LIMITS.conditions) {
    problems.push(`conditions must be a list of 1 to ${String(LIMITS.conditions)} conditions`);
  } else {
    list.forEach((item: unknown, index) => {
      const condition = parseCondition(item, `conditions[${String(index)}]`, problems);
      if (condition) conditions.push(condition);
    });
  }

  if (name === undefined || typeof enabled !== 'boolean' || !isOneOf(RULE_MATCH_MODES, match)) {
    return { ok: false, problems };
  }
  return finish({ name, enabled, match, conditions }, problems);
}
