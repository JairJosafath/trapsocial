/**
 * The filter engine (design 5.5): a pure function from a message and the
 * owner's settings to a verdict. No I/O, and it never throws on stored data:
 * a rule with a bad regular expression or a value of the wrong shape simply
 * does not match.
 */
import type { NormalisedMessage, Platform, Verdict } from './message.js';
import type {
  Condition,
  FilterSettings,
  Group,
  Identity,
  Person,
  RuleField,
  RuleInput,
} from './settings.js';

/** The reasons of verdicts that do not pass. */
export const REASON_GROUP_NOT_ALLOWED = 'group not allowed';
export const REASON_CALL_NOT_LISTED = 'call from someone not on the list';
export const REASON_NO_MATCH = 'no match';

/** How text is compared: case ignored, surrounding white space ignored. */
function fold(text: string): string {
  return text.trim().toLowerCase();
}

/** A name with case and the amount of white space ignored. */
function foldName(name: string): string {
  return fold(name).replace(/\s+/g, ' ');
}

/**
 * Brings a sender id to the form identities are compared in. WhatsApp numbers
 * are compared by their digits, so `+1 555 0123 456`, `15550123456` and
 * `15550123456@s.whatsapp.net` are the same sender. Everything else is
 * compared as text, ignoring case.
 */
export function normaliseSenderId(platform: Platform, id: string): string {
  if (platform === 'whatsapp') {
    const beforeServer = id.split('@')[0] ?? '';
    const beforeDevice = beforeServer.split(':')[0] ?? '';
    return beforeDevice.replace(/\D/g, '');
  }
  return fold(id);
}

/** Whether an identity describes the sender of a message. */
export function identityMatches(identity: Identity, message: NormalisedMessage): boolean {
  if (identity.platform !== message.platform) return false;
  if (identity.kind === 'name') {
    const wanted = foldName(identity.value);
    return wanted !== '' && wanted === foldName(message.sender.name);
  }
  const wanted = normaliseSenderId(identity.platform, identity.value);
  return wanted !== '' && wanted === normaliseSenderId(message.platform, message.sender.id);
}

/** The first person on the list with an identity that matches the sender. */
export function findPerson(
  message: NormalisedMessage,
  people: readonly Person[],
): Person | undefined {
  return people.find((person) =>
    person.identities.some((identity) => identityMatches(identity, message)),
  );
}

/** The stored group a group message was sent in, allowed or not. */
export function findGroup(message: NormalisedMessage, groups: readonly Group[]): Group | undefined {
  const chatId = fold(message.chat.id);
  return groups.find((group) => group.platform === message.platform && fold(group.id) === chatId);
}

/** The values a condition on `field` looks at; none when the field is absent. */
export function fieldValues(message: NormalisedMessage, field: RuleField): string[] {
  switch (field) {
    case 'platform':
      return [message.platform];
    case 'account':
      return [message.account];
    case 'sender.id':
      return [message.sender.id];
    case 'sender.name':
      return [message.sender.name];
    case 'chat.type':
      return [message.chat.type];
    case 'chat.id':
      return [message.chat.id];
    case 'chat.name':
      return message.chat.name === undefined ? [] : [message.chat.name];
    case 'kind':
      return [message.kind];
    case 'subject':
      return message.subject === undefined ? [] : [message.subject];
    case 'text':
      return [message.text];
    case 'labels':
      return message.labels ?? [];
  }
}

/**
 * A condition's value as a list of non-empty strings. Rules are stored JSON,
 * so nothing about the value's shape is taken on trust.
 */
function wanted(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [value];
  return list.filter((item): item is string => typeof item === 'string' && item !== '');
}

/** Compiles a rule's regular expression; `undefined` when it is not valid. */
export function compilePattern(pattern: string): RegExp | undefined {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return undefined;
  }
}

/**
 * Whether one condition holds for a message.
 *
 * A field can have several values (`labels`) or none (`subject` outside
 * email). Every operator except `isNot` holds when at least one value
 * satisfies it, so none of them holds for an absent field. `isNot` holds when
 * no value equals the wanted one, so it does hold for an absent field.
 */
export function conditionHolds(condition: Condition, message: NormalisedMessage): boolean {
  // Stored rules are JSON: an unknown field or operator must not throw.
  const values = (fieldValues(message, condition.field) as string[] | undefined) ?? [];
  const targets = wanted(condition.value);
  if (targets.length === 0) return false;

  switch (condition.op) {
    case 'is':
    case 'in': {
      const folded = targets.map(fold);
      return values.some((value) => folded.includes(fold(value)));
    }
    case 'isNot': {
      const folded = targets.map(fold);
      return !values.some((value) => folded.includes(fold(value)));
    }
    case 'contains':
    case 'containsAny': {
      const folded = targets.map((target) => target.toLowerCase());
      return values.some((value) => {
        const text = value.toLowerCase();
        return folded.some((target) => text.includes(target));
      });
    }
    case 'startsWith': {
      const folded = targets.map((target) => target.toLowerCase());
      return values.some((value) => {
        const text = value.toLowerCase();
        return folded.some((target) => text.startsWith(target));
      });
    }
    case 'endsWith': {
      const folded = targets.map((target) => target.toLowerCase());
      return values.some((value) => {
        const text = value.toLowerCase();
        return folded.some((target) => text.endsWith(target));
      });
    }
    case 'matches': {
      const patterns = targets
        .map(compilePattern)
        .filter((pattern): pattern is RegExp => pattern !== undefined);
      return values.some((value) => patterns.some((pattern) => pattern.test(value)));
    }
    default:
      return false;
  }
}

/**
 * Whether a rule's conditions hold for a message: all of them or any of them,
 * as the rule says. A rule that is switched off or has no conditions matches
 * nothing. This is also what the rule test in the app runs over stored
 * messages.
 */
export function ruleMatches(rule: RuleInput, message: NormalisedMessage): boolean {
  if (!rule.enabled || rule.conditions.length === 0) return false;
  const holds = (condition: Condition): boolean => conditionHolds(condition, message);
  return rule.match === 'any' ? rule.conditions.some(holds) : rule.conditions.every(holds);
}

function pass(reason: string): Verdict {
  return { pass: true, reason };
}

function noPass(reason: string): Verdict {
  return { pass: false, reason };
}

/**
 * Decides whether a message notifies. In order, first match wins:
 *
 * 0. A call passes only when it comes from a listed person, as
 *    `missed call: <name>`. Groups and rules do not apply to calls.
 * 1. A group message in a group that is not allowed does not pass.
 * 2. A group message in an allowed group passes: `group: <name>`.
 * 3. The sender matches an identity of a listed person: `person: <name>`.
 * 4. The first rule, in the owner's order, whose conditions hold:
 *    `rule: <name>`.
 * 5. Nothing matched: no pass.
 */
export function evaluate(message: NormalisedMessage, settings: FilterSettings): Verdict {
  if (message.kind === 'call') {
    const caller = findPerson(message, settings.people);
    return caller ? pass(`missed call: ${caller.name}`) : noPass(REASON_CALL_NOT_LISTED);
  }

  if (message.chat.type === 'group') {
    const group = findGroup(message, settings.groups);
    if (!group?.allowed) return noPass(REASON_GROUP_NOT_ALLOWED);
    const names = [group.name, message.chat.name ?? ''];
    return pass(`group: ${names.find((name) => name !== '') ?? message.chat.id}`);
  }

  const person = findPerson(message, settings.people);
  if (person) return pass(`person: ${person.name}`);

  const rule = settings.rules.find((candidate) => ruleMatches(candidate, message));
  if (rule) return pass(`rule: ${rule.name}`);

  return noPass(REASON_NO_MATCH);
}
