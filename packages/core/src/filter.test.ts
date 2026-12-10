import { describe, expect, it } from 'vitest';
import {
  conditionHolds,
  evaluate,
  fieldValues,
  identityMatches,
  normaliseSenderId,
  REASON_CALL_NOT_LISTED,
  REASON_GROUP_NOT_ALLOWED,
  REASON_NO_MATCH,
  ruleMatches,
} from './filter.js';
import type { NormalisedMessage, Verdict } from './message.js';
import {
  RULE_FIELDS,
  RULE_OPERATORS,
  type Condition,
  type FilterSettings,
  type Group,
  type Identity,
  type Person,
  type Rule,
} from './settings.js';

// Every name, number and address here is made up.

function message(overrides: Partial<NormalisedMessage> = {}): NormalisedMessage {
  return {
    platform: 'whatsapp',
    account: '+15550100001',
    id: 'MSG-1',
    sender: { id: '+15550123456', name: 'Mom' },
    chat: { type: 'direct', id: '+15550123456' },
    kind: 'message',
    text: 'Are you coming Sunday?',
    receivedAt: 1765300000,
    ...overrides,
  };
}

const bankEmail = message({
  platform: 'email',
  account: 'owner@example.com',
  id: '<reminder-1@example-bank.com>',
  sender: { id: 'Billing@Example-Bank.com', name: 'Example Bank' },
  chat: { type: 'direct', id: 'billing@example-bank.com' },
  subject: 'Your invoice 2041',
  text: 'Payment Due on 12 December. This is your FINAL REMINDER.',
  labels: ['INBOX', 'Finance'],
});

const groupMessage = message({
  sender: { id: '+15550199999', name: 'Uncle Bo' },
  chat: { type: 'group', id: '120363000000000001@g.us', name: 'Family' },
  text: 'Photos from the weekend',
});

const mom: Person = {
  id: 'p-mom',
  name: 'Mom',
  identities: [
    { platform: 'whatsapp', kind: 'id', value: '+1 555 0123 456' },
    { platform: 'email', kind: 'id', value: 'Mom@Example.org' },
    { platform: 'linkedin', kind: 'name', value: 'Maria  Example' },
  ],
};

const familyGroup: Group = {
  platform: 'whatsapp',
  id: '120363000000000001@g.us',
  name: 'Family',
  allowed: true,
};

function rule(name: string, conditions: Condition[], extra: Partial<Rule> = {}): Rule {
  return { id: `r-${name}`, name, enabled: true, match: 'all', conditions, ...extra };
}

const paymentRule = rule('Payment reminders', [
  { field: 'platform', op: 'is', value: 'email' },
  { field: 'sender.id', op: 'endsWith', value: '@example-bank.com' },
  { field: 'text', op: 'containsAny', value: ['payment due', 'overdue', 'invoice'] },
]);

function settings(overrides: Partial<FilterSettings> = {}): FilterSettings {
  return { people: [], groups: [], rules: [], ...overrides };
}

describe('conditionHolds: every operator', () => {
  const cases: [name: string, condition: Condition, on: NormalisedMessage, expected: boolean][] = [
    // is
    ['is: equal', { field: 'platform', op: 'is', value: 'email' }, bankEmail, true],
    [
      'is: ignores case',
      { field: 'sender.name', op: 'is', value: 'EXAMPLE bank' },
      bankEmail,
      true,
    ],
    ['is: ignores outer spaces', { field: 'kind', op: 'is', value: ' message ' }, bankEmail, true],
    ['is: different', { field: 'platform', op: 'is', value: 'whatsapp' }, bankEmail, false],
    [
      'is: part of the value is not equal',
      { field: 'text', op: 'is', value: 'payment' },
      bankEmail,
      false,
    ],
    ['is: one of the labels', { field: 'labels', op: 'is', value: 'finance' }, bankEmail, true],
    ['is: absent field', { field: 'subject', op: 'is', value: 'hello' }, message(), false],
    // isNot
    ['isNot: different', { field: 'platform', op: 'isNot', value: 'whatsapp' }, bankEmail, true],
    ['isNot: equal', { field: 'platform', op: 'isNot', value: 'EMAIL' }, bankEmail, false],
    ['isNot: a label it has', { field: 'labels', op: 'isNot', value: 'finance' }, bankEmail, false],
    ['isNot: a label it lacks', { field: 'labels', op: 'isNot', value: 'spam' }, bankEmail, true],
    ['isNot: absent field', { field: 'subject', op: 'isNot', value: 'hello' }, message(), true],
    // in
    ['in: listed', { field: 'platform', op: 'in', value: ['linkedin', 'Email'] }, bankEmail, true],
    [
      'in: not listed',
      { field: 'platform', op: 'in', value: ['linkedin', 'facebook'] },
      bankEmail,
      false,
    ],
    [
      'in: a label is listed',
      { field: 'labels', op: 'in', value: ['work', 'finance'] },
      bankEmail,
      true,
    ],
    ['in: empty list', { field: 'platform', op: 'in', value: [] }, bankEmail, false],
    ['in: absent field', { field: 'chat.name', op: 'in', value: ['family'] }, message(), false],
    // contains
    ['contains: inside', { field: 'text', op: 'contains', value: 'payment due' }, bankEmail, true],
    [
      'contains: ignores case',
      { field: 'text', op: 'contains', value: 'final reminder' },
      bankEmail,
      true,
    ],
    ['contains: not inside', { field: 'text', op: 'contains', value: 'refund' }, bankEmail, false],
    [
      'contains: inside a label',
      { field: 'labels', op: 'contains', value: 'fin' },
      bankEmail,
      true,
    ],
    ['contains: empty value', { field: 'text', op: 'contains', value: '' }, bankEmail, false],
    ['contains: absent field', { field: 'subject', op: 'contains', value: 'a' }, message(), false],
    // containsAny
    [
      'containsAny: one inside',
      { field: 'text', op: 'containsAny', value: ['refund', 'FINAL reminder'] },
      bankEmail,
      true,
    ],
    [
      'containsAny: none inside',
      { field: 'text', op: 'containsAny', value: ['refund', 'receipt'] },
      bankEmail,
      false,
    ],
    ['containsAny: empty list', { field: 'text', op: 'containsAny', value: [] }, bankEmail, false],
    [
      'containsAny: only empty strings',
      { field: 'text', op: 'containsAny', value: [''] },
      bankEmail,
      false,
    ],
    // startsWith
    [
      'startsWith: start',
      { field: 'subject', op: 'startsWith', value: 'your invoice' },
      bankEmail,
      true,
    ],
    [
      'startsWith: middle',
      { field: 'subject', op: 'startsWith', value: 'invoice' },
      bankEmail,
      false,
    ],
    [
      'startsWith: absent field',
      { field: 'subject', op: 'startsWith', value: 'a' },
      message(),
      false,
    ],
    // endsWith
    [
      'endsWith: end',
      { field: 'sender.id', op: 'endsWith', value: '@example-bank.com' },
      bankEmail,
      true,
    ],
    [
      'endsWith: ignores case',
      { field: 'sender.id', op: 'endsWith', value: '@EXAMPLE-BANK.COM' },
      bankEmail,
      true,
    ],
    [
      'endsWith: other domain',
      { field: 'sender.id', op: 'endsWith', value: '@example.org' },
      bankEmail,
      false,
    ],
    // matches
    [
      'matches: pattern found',
      { field: 'text', op: 'matches', value: 'due on \\d+ \\w+' },
      bankEmail,
      true,
    ],
    [
      'matches: ignores case',
      { field: 'subject', op: 'matches', value: '^YOUR INVOICE \\d{4}$' },
      bankEmail,
      true,
    ],
    [
      'matches: pattern not found',
      { field: 'text', op: 'matches', value: '^invoice' },
      bankEmail,
      false,
    ],
    ['matches: any label', { field: 'labels', op: 'matches', value: '^fin' }, bankEmail, true],
    [
      'matches: bad pattern does not throw',
      { field: 'text', op: 'matches', value: '([a-z' },
      bankEmail,
      false,
    ],
    [
      'matches: bad quantifier does not throw',
      { field: 'text', op: 'matches', value: '*payment' },
      bankEmail,
      false,
    ],
    ['matches: absent field', { field: 'subject', op: 'matches', value: '.*' }, message(), false],
  ];

  it.each(cases)('%s', (_name, condition, on, expected) => {
    expect(conditionHolds(condition, on)).toBe(expected);
  });

  it('has a case for every operator', () => {
    const covered = new Set(cases.map(([, condition]) => condition.op));
    expect([...covered].sort()).toEqual([...RULE_OPERATORS].sort());
  });

  it('gives the same answer every time a pattern is used', () => {
    const condition: Condition = { field: 'text', op: 'matches', value: 'payment' };
    expect([1, 2, 3].map(() => conditionHolds(condition, bankEmail))).toEqual([true, true, true]);
  });

  it('does not throw on a stored condition of the wrong shape', () => {
    const broken = [
      { field: 'text', op: 'is', value: 42 },
      {
        field: 'text',
        op: 'in',
        value: 'payment due on 12 december. this is your final reminder.',
      },
      { field: 'text', op: 'containsAny', value: [1, null, 'reminder'] },
      { field: 'text', op: 'sounds like', value: 'x' },
      { field: 'nowhere', op: 'is', value: 'x' },
      { field: 'text', op: 'is' },
    ] as unknown as Condition[];
    expect(broken.map((condition) => conditionHolds(condition, bankEmail))).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe('fieldValues: every field', () => {
  const full = message({
    chat: { type: 'group', id: 'chat-1', name: 'Family' },
    subject: 'Hello',
    labels: ['A', 'B'],
  });
  const cases: [field: (typeof RULE_FIELDS)[number], on: NormalisedMessage, expected: string[]][] =
    [
      ['platform', full, ['whatsapp']],
      ['account', full, ['+15550100001']],
      ['sender.id', full, ['+15550123456']],
      ['sender.name', full, ['Mom']],
      ['chat.type', full, ['group']],
      ['chat.id', full, ['chat-1']],
      ['chat.name', full, ['Family']],
      ['chat.name', message(), []],
      ['kind', full, ['message']],
      ['subject', full, ['Hello']],
      ['subject', message(), []],
      ['text', full, ['Are you coming Sunday?']],
      ['labels', full, ['A', 'B']],
      ['labels', message(), []],
    ];

  it.each(cases)('%s', (field, on, expected) => {
    expect(fieldValues(on, field)).toEqual(expected);
  });

  it('has a case for every field', () => {
    expect([...new Set(cases.map(([field]) => field))].sort()).toEqual([...RULE_FIELDS].sort());
  });
});

describe('ruleMatches: all versus any', () => {
  const yes: Condition = { field: 'platform', op: 'is', value: 'email' };
  const no: Condition = { field: 'platform', op: 'is', value: 'whatsapp' };
  const cases: [name: string, r: Rule, expected: boolean][] = [
    ['all: every condition holds', rule('a', [yes, yes]), true],
    ['all: one does not hold', rule('a', [yes, no]), false],
    ['all: none holds', rule('a', [no, no]), false],
    ['any: every condition holds', rule('a', [yes, yes], { match: 'any' }), true],
    ['any: one holds', rule('a', [no, yes], { match: 'any' }), true],
    ['any: none holds', rule('a', [no, no], { match: 'any' }), false],
    ['all: no conditions matches nothing', rule('a', []), false],
    ['any: no conditions matches nothing', rule('a', [], { match: 'any' }), false],
    ['switched off matches nothing', rule('a', [yes], { enabled: false }), false],
    ['the design example', paymentRule, true],
  ];

  it.each(cases)('%s', (_name, r, expected) => {
    expect(ruleMatches(r, bankEmail)).toBe(expected);
  });
});

describe('identities', () => {
  const idCases: [platform: Identity['platform'], id: string, expected: string][] = [
    ['whatsapp', '+1 555 0123 456', '15550123456'],
    ['whatsapp', '15550123456@s.whatsapp.net', '15550123456'],
    ['whatsapp', '15550123456:12@s.whatsapp.net', '15550123456'],
    ['whatsapp', '(555) 0123-456', '5550123456'],
    ['email', ' Mom@Example.org ', 'mom@example.org'],
    ['instagram', 'Mom.Example', 'mom.example'],
  ];
  it.each(idCases)('normaliseSenderId(%s, %s)', (platform, id, expected) => {
    expect(normaliseSenderId(platform, id)).toBe(expected);
  });

  const cases: [name: string, identity: Identity, on: NormalisedMessage, expected: boolean][] = [
    [
      'whatsapp number written with spaces',
      { platform: 'whatsapp', kind: 'id', value: '+1 555 0123 456' },
      message(),
      true,
    ],
    [
      'whatsapp number against a jid',
      { platform: 'whatsapp', kind: 'id', value: '+15550123456' },
      message({ sender: { id: '15550123456@s.whatsapp.net', name: 'M' } }),
      true,
    ],
    [
      'another whatsapp number',
      { platform: 'whatsapp', kind: 'id', value: '+15550123457' },
      message(),
      false,
    ],
    [
      'the same value on another platform',
      { platform: 'instagram', kind: 'id', value: '+15550123456' },
      message(),
      false,
    ],
    [
      'email address in another case',
      { platform: 'email', kind: 'id', value: 'BILLING@example-bank.com' },
      bankEmail,
      true,
    ],
    [
      'display name, case and spacing ignored',
      { platform: 'linkedin', kind: 'name', value: 'maria  example' },
      message({ platform: 'linkedin', sender: { id: 'Maria Example', name: 'Maria Example' } }),
      true,
    ],
    [
      'display name is not compared with the id',
      { platform: 'whatsapp', kind: 'name', value: '+15550123456' },
      message(),
      false,
    ],
    [
      'an id is not compared with the display name',
      { platform: 'whatsapp', kind: 'id', value: 'Mom' },
      message(),
      false,
    ],
    [
      'an empty identity matches no one',
      { platform: 'whatsapp', kind: 'id', value: 'no digits' },
      message({ sender: { id: '', name: '' } }),
      false,
    ],
    [
      'an empty name matches no one',
      { platform: 'whatsapp', kind: 'name', value: ' ' },
      message({ sender: { id: 'x', name: '' } }),
      false,
    ],
  ];
  it.each(cases)('%s', (_name, identity, on, expected) => {
    expect(identityMatches(identity, on)).toBe(expected);
  });
});

describe('evaluate: every step, in order', () => {
  const stranger = message({
    sender: { id: '+15550177777', name: 'Unknown' },
    chat: { type: 'direct', id: '+15550177777' },
    text: 'Hello, is this still for sale?',
  });
  const momInGroup = { ...groupMessage, sender: { id: '+15550123456', name: 'Mom' } };
  const call = (from: NormalisedMessage): NormalisedMessage => ({
    ...from,
    kind: 'call',
    text: '',
  });
  const catchAll = rule('Everything', [{ field: 'text', op: 'matches', value: '.*' }]);
  const forSale = rule('For sale', [{ field: 'text', op: 'contains', value: 'for sale' }]);
  const blocked: Group = { ...familyGroup, allowed: false };

  const pass = (reason: string): Verdict => ({ pass: true, reason });
  const noPass = (reason: string): Verdict => ({ pass: false, reason });

  const cases: [name: string, on: NormalisedMessage, with_: FilterSettings, expected: Verdict][] = [
    // Step 1: group not allowed.
    [
      '1. group the backend has never seen',
      groupMessage,
      settings(),
      noPass(REASON_GROUP_NOT_ALLOWED),
    ],
    [
      '1. group that is not allowed',
      groupMessage,
      settings({ groups: [blocked] }),
      noPass(REASON_GROUP_NOT_ALLOWED),
    ],
    [
      '1. a listed person in a group that is not allowed still does not pass',
      momInGroup,
      settings({ groups: [blocked], people: [mom] }),
      noPass(REASON_GROUP_NOT_ALLOWED),
    ],
    [
      '1. a rule that would match in a group that is not allowed does not pass',
      groupMessage,
      settings({ rules: [catchAll] }),
      noPass(REASON_GROUP_NOT_ALLOWED),
    ],
    [
      '1. an allowed group with the same id on another platform does not count',
      groupMessage,
      settings({ groups: [{ ...familyGroup, platform: 'instagram' }] }),
      noPass(REASON_GROUP_NOT_ALLOWED),
    ],
    // Step 2: allowed group.
    [
      '2. allowed group: every message passes',
      groupMessage,
      settings({ groups: [familyGroup] }),
      pass('group: Family'),
    ],
    [
      '2. allowed group comes before people',
      momInGroup,
      settings({ groups: [familyGroup], people: [mom] }),
      pass('group: Family'),
    ],
    [
      '2. the group id is compared without case',
      { ...groupMessage, chat: { ...groupMessage.chat, id: '120363000000000001@G.US' } },
      settings({ groups: [familyGroup] }),
      pass('group: Family'),
    ],
    [
      '2. a group stored without a name is named by the message',
      groupMessage,
      settings({ groups: [{ ...familyGroup, name: '' }] }),
      pass('group: Family'),
    ],
    [
      '2. a group without any name is named by its id',
      { ...groupMessage, chat: { type: 'group', id: '120363000000000001@g.us' } },
      settings({ groups: [{ ...familyGroup, name: '' }] }),
      pass('group: 120363000000000001@g.us'),
    ],
    // Step 3: people.
    ['3. listed person', message(), settings({ people: [mom] }), pass('person: Mom')],
    [
      '3. people come before rules',
      message(),
      settings({ people: [mom], rules: [catchAll] }),
      pass('person: Mom'),
    ],
    [
      '3. the person is found by any identity',
      message({
        platform: 'email',
        sender: { id: 'mom@example.org', name: 'M. Example' },
        chat: { type: 'direct', id: 'mom@example.org' },
      }),
      settings({ people: [mom] }),
      pass('person: Mom'),
    ],
    [
      '3. the first listed person with a matching identity is named',
      message(),
      settings({
        people: [
          { id: 'p-other', name: 'Dad', identities: [] },
          { id: 'p-first', name: 'Mother', identities: mom.identities },
          mom,
        ],
      }),
      pass('person: Mother'),
    ],
    // Step 4: rules in order.
    [
      '4. a rule whose conditions hold',
      bankEmail,
      settings({ rules: [paymentRule] }),
      pass('rule: Payment reminders'),
    ],
    [
      '4. first match wins',
      stranger,
      settings({ rules: [forSale, catchAll] }),
      pass('rule: For sale'),
    ],
    [
      '4. the order is the owner’s',
      stranger,
      settings({ rules: [catchAll, forSale] }),
      pass('rule: Everything'),
    ],
    [
      '4. rules that do not match are passed over',
      stranger,
      settings({ rules: [paymentRule, forSale] }),
      pass('rule: For sale'),
    ],
    [
      '4. a rule that is switched off is passed over',
      stranger,
      settings({ rules: [{ ...catchAll, enabled: false }, forSale] }),
      pass('rule: For sale'),
    ],
    [
      '4. a rule with a bad pattern is passed over',
      stranger,
      settings({
        rules: [rule('Broken', [{ field: 'text', op: 'matches', value: '(' }]), forSale],
      }),
      pass('rule: For sale'),
    ],
    // Step 5: nothing matched.
    ['5. no settings at all', stranger, settings(), noPass(REASON_NO_MATCH)],
    [
      '5. people and rules that do not match',
      stranger,
      settings({ people: [mom], groups: [familyGroup], rules: [paymentRule] }),
      noPass(REASON_NO_MATCH),
    ],
    // Calls.
    [
      'call from a listed person',
      call(message()),
      settings({ people: [mom] }),
      pass('missed call: Mom'),
    ],
    [
      'call from someone else',
      call(stranger),
      settings({ people: [mom] }),
      noPass(REASON_CALL_NOT_LISTED),
    ],
    [
      'a rule never passes a call',
      call(stranger),
      settings({ rules: [rule('Calls', [{ field: 'kind', op: 'is', value: 'call' }])] }),
      noPass(REASON_CALL_NOT_LISTED),
    ],
    [
      'an allowed group does not pass a call from someone else',
      call(groupMessage),
      settings({ groups: [familyGroup] }),
      noPass(REASON_CALL_NOT_LISTED),
    ],
    [
      'a group call from a listed person passes, allowed group or not',
      call(momInGroup),
      settings({ people: [mom], groups: [blocked] }),
      pass('missed call: Mom'),
    ],
  ];

  it.each(cases)('%s', (_name, on, with_, expected) => {
    expect(evaluate(on, with_)).toEqual(expected);
  });

  it('does not change the message or the settings', () => {
    const on = structuredClone(bankEmail);
    const with_ = settings({ people: [mom], groups: [familyGroup], rules: [paymentRule] });
    const before = structuredClone({ on, with_ });
    evaluate(on, with_);
    expect({ on, with_ }).toEqual(before);
  });
});
