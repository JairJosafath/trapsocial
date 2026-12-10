/** Rules as the rule editor shows and edits them. */
import {
  LIST_OPERATORS,
  type Condition,
  type Identity,
  type RuleField,
  type RuleInput,
  type RuleOperator,
} from '@socialtrap/core';

export const FIELD_LABELS: Record<RuleField, string> = {
  platform: 'Platform',
  account: 'Account',
  'sender.id': 'Sender number or address',
  'sender.name': 'Sender name',
  'chat.type': 'Chat type',
  'chat.id': 'Chat id',
  'chat.name': 'Chat name',
  kind: 'Kind',
  subject: 'Subject',
  text: 'Text',
  labels: 'Label',
};

export const OPERATOR_LABELS: Record<RuleOperator, string> = {
  is: 'is',
  isNot: 'is not',
  contains: 'contains',
  startsWith: 'starts with',
  endsWith: 'ends with',
  matches: 'matches the pattern',
  in: 'is one of',
  containsAny: 'contains any of',
};

/** What to type for fields that only take a few values. */
export const FIELD_HINTS: Partial<Record<RuleField, string>> = {
  platform: 'whatsapp, email, instagram, linkedin or facebook',
  'chat.type': 'direct or group',
  kind: 'message or call',
};

export function isListOperator(op: RuleOperator): boolean {
  return (LIST_OPERATORS as readonly string[]).includes(op);
}

/** A condition while it is being typed: the value is always one string. */
export interface ConditionDraft {
  field: RuleField;
  op: RuleOperator;
  value: string;
}

export function toDraft(condition: Condition): ConditionDraft {
  return {
    field: condition.field,
    op: condition.op,
    value: Array.isArray(condition.value) ? condition.value.join(', ') : condition.value,
  };
}

/** For the list operators the typed value is split at commas. */
export function fromDraft(draft: ConditionDraft): Condition {
  if (isListOperator(draft.op)) {
    const value = draft.value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    return { field: draft.field, op: draft.op, value } as Condition;
  }
  return { field: draft.field, op: draft.op, value: draft.value } as Condition;
}

function describeCondition(condition: Condition): string {
  const value = Array.isArray(condition.value) ? condition.value.join(', ') : condition.value;
  return `${FIELD_LABELS[condition.field]} ${OPERATOR_LABELS[condition.op]} ${value}`;
}

/** `Platform is email and Text contains any of invoice, overdue`. */
export function describeRule(rule: Pick<RuleInput, 'match' | 'conditions'>): string {
  if (rule.conditions.length === 0) return 'No conditions: it never matches.';
  return rule.conditions.map(describeCondition).join(rule.match === 'all' ? ' and ' : ' or ');
}

/** The ways a person can show up, as the people editor offers them. */
export const IDENTITY_CHOICES = [
  { platform: 'whatsapp', kind: 'id', label: 'WhatsApp number', hint: '+15550100101' },
  { platform: 'email', kind: 'id', label: 'Email address', hint: 'name@example.com' },
  { platform: 'instagram', kind: 'id', label: 'Instagram account', hint: 'account name' },
  { platform: 'linkedin', kind: 'name', label: 'LinkedIn name', hint: 'as LinkedIn shows it' },
  { platform: 'facebook', kind: 'name', label: 'Facebook name', hint: 'as Facebook shows it' },
] as const satisfies readonly (Pick<Identity, 'platform' | 'kind'> & {
  label: string;
  hint: string;
})[];

export function choiceKey(identity: Pick<Identity, 'platform' | 'kind'>): string {
  return `${identity.platform}:${identity.kind}`;
}

export function describeIdentity(identity: Identity): string {
  const choice = IDENTITY_CHOICES.find(
    (known) => known.platform === identity.platform && known.kind === identity.kind,
  );
  return `${choice?.label ?? `${identity.platform} ${identity.kind}`}: ${identity.value}`;
}
