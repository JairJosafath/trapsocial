import { describe, expect, it } from 'vitest';
import { COMMAND_TYPES, ROUTES, type CommandRequest, type CommandView } from './api.js';
import type { Envelope } from './envelope.js';
import { evaluate, ruleMatches } from './filter.js';
import type { NormalisedMessage } from './message.js';
import { normalise, normalisers, type Normaliser } from './normalise.js';
import { notificationFor, NOTIFICATION_BODY_LENGTH } from './notification.js';
import { STARTER_RULES } from './starter-rules.js';
import { LIMITS, parseEnvelope, parsePersonInput, parseRuleInput } from './validate.js';

// Every name, number and address here is made up.

const envelope: Envelope = {
  id: 'whatsapp:+15550100001:MSG-1',
  source: 'whatsapp',
  account: '+15550100001',
  receivedAt: 1765300000,
  raw: { key: { remoteJid: '15550123456@s.whatsapp.net' } },
};

const normalised: NormalisedMessage = {
  platform: 'whatsapp',
  account: '+15550100001',
  id: 'MSG-1',
  sender: { id: '+15550123456', name: 'Mom' },
  chat: { type: 'direct', id: '+15550123456' },
  kind: 'message',
  text: 'Are you coming Sunday?',
  receivedAt: 1765300000,
};

describe('normaliser registry', () => {
  it('has the email and WhatsApp normalisers, and none for the bridge trial', () => {
    expect(Object.keys(normalisers)).toEqual(['email', 'whatsapp']);
    expect(normalise({ ...envelope, source: 'matrix' })).toEqual({
      outcome: 'unsupported',
      source: 'matrix',
    });
  });

  it('uses the normaliser registered for the envelope source', () => {
    const whatsapp: Normaliser = () => ({ outcome: 'message', message: normalised });
    const email: Normaliser = () => ({ outcome: 'skipped', reason: 'fromOwner' });
    const registry = { whatsapp, email };
    expect(normalise(envelope, registry)).toEqual({ outcome: 'message', message: normalised });
    expect(normalise({ ...envelope, source: 'email' }, registry)).toEqual({
      outcome: 'skipped',
      reason: 'fromOwner',
    });
    expect(normalise({ ...envelope, source: 'matrix' }, registry)).toEqual({
      outcome: 'unsupported',
      source: 'matrix',
    });
  });

  it('reports a normaliser that throws as invalid', () => {
    const whatsapp: Normaliser = () => {
      throw new Error('no key');
    };
    expect(normalise(envelope, { whatsapp })).toEqual({
      outcome: 'invalid',
      problem: 'normaliser failed: no key',
    });
  });

  it('does not take a source name for a normaliser', () => {
    const odd = { ...envelope, source: 'toString' } as unknown as Envelope;
    expect(normalise(odd)).toEqual({ outcome: 'unsupported', source: 'toString' });
  });
});

describe('parseEnvelope', () => {
  it('accepts the envelope of the design plus an id', () => {
    expect(parseEnvelope(envelope)).toEqual({ ok: true, value: envelope });
  });

  it('accepts any JSON as raw, also null', () => {
    expect(parseEnvelope({ ...envelope, raw: null }).ok).toBe(true);
  });

  it('drops fields it does not know', () => {
    expect(parseEnvelope({ ...envelope, extra: 1 })).toEqual({ ok: true, value: envelope });
  });

  const bad: [name: string, input: unknown][] = [
    ['not an object', 'envelope'],
    ['a list', [envelope]],
    ['no id', { ...envelope, id: undefined }],
    ['empty id', { ...envelope, id: '' }],
    ['id too long', { ...envelope, id: 'x'.repeat(LIMITS.envelopeId + 1) }],
    ['unknown source', { ...envelope, source: 'telegram' }],
    ['empty account', { ...envelope, account: '' }],
    ['time as text', { ...envelope, receivedAt: '1765300000' }],
    ['time not finite', { ...envelope, receivedAt: Number.NaN }],
    ['no raw', { id: 'a', source: 'email', account: 'owner@example.com', receivedAt: 1 }],
  ];
  it.each(bad)('rejects %s', (_name, input) => {
    const parsed = parseEnvelope(input);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? [] : parsed.problems).not.toHaveLength(0);
  });

  it('names every problem', () => {
    const parsed = parseEnvelope({});
    expect(parsed.ok ? [] : parsed.problems).toHaveLength(5);
  });
});

describe('parsePersonInput', () => {
  it('accepts a person and trims names and values', () => {
    expect(
      parsePersonInput({
        name: ' Mom ',
        identities: [
          { platform: 'whatsapp', kind: 'id', value: ' +1 555 0123 456 ' },
          { platform: 'linkedin', kind: 'name', value: 'Maria Example' },
        ],
        id: 'ignored',
      }),
    ).toEqual({
      ok: true,
      value: {
        name: 'Mom',
        identities: [
          { platform: 'whatsapp', kind: 'id', value: '+1 555 0123 456' },
          { platform: 'linkedin', kind: 'name', value: 'Maria Example' },
        ],
      },
    });
  });

  it('accepts a person without identities', () => {
    expect(parsePersonInput({ name: 'Dad', identities: [] }).ok).toBe(true);
  });

  const bad: [name: string, input: unknown][] = [
    ['not an object', null],
    ['no name', { identities: [] }],
    ['blank name', { name: '  ', identities: [] }],
    ['name too long', { name: 'x'.repeat(LIMITS.name + 1), identities: [] }],
    ['identities not a list', { name: 'Mom', identities: {} }],
    ['identity not an object', { name: 'Mom', identities: ['+15550123456'] }],
    [
      'unknown platform',
      { name: 'Mom', identities: [{ platform: 'sms', kind: 'id', value: '1' }] },
    ],
    ['unknown kind', { name: 'Mom', identities: [{ platform: 'email', kind: 'x', value: '1' }] }],
    ['blank value', { name: 'Mom', identities: [{ platform: 'email', kind: 'id', value: ' ' }] }],
    [
      'a WhatsApp id without digits',
      { name: 'Mom', identities: [{ platform: 'whatsapp', kind: 'id', value: 'Mom' }] },
    ],
    [
      'too many identities',
      {
        name: 'Mom',
        identities: Array.from({ length: LIMITS.identities + 1 }, (_, n) => ({
          platform: 'email',
          kind: 'id',
          value: `mom${String(n)}@example.org`,
        })),
      },
    ],
  ];
  it.each(bad)('rejects %s', (_name, input) => {
    expect(parsePersonInput(input).ok).toBe(false);
  });
});

describe('parseRuleInput', () => {
  const good = {
    name: 'Payment reminders',
    match: 'all',
    conditions: [
      { field: 'platform', op: 'is', value: 'email' },
      { field: 'text', op: 'containsAny', value: ['payment due', 'overdue'] },
    ],
  };

  it('accepts the rule of the design; enabled is true when left out', () => {
    expect(parseRuleInput(good)).toEqual({ ok: true, value: { ...good, enabled: true } });
  });

  it('keeps enabled: false', () => {
    const parsed = parseRuleInput({ ...good, enabled: false });
    expect(parsed.ok && parsed.value.enabled).toBe(false);
  });

  const bad: [name: string, input: unknown][] = [
    ['not an object', 'rule'],
    ['no name', { ...good, name: '' }],
    ['unknown match', { ...good, match: 'some' }],
    ['enabled as text', { ...good, enabled: 'yes' }],
    ['no conditions', { ...good, conditions: [] }],
    ['conditions not a list', { ...good, conditions: {} }],
    [
      'too many conditions',
      {
        ...good,
        conditions: Array.from({ length: LIMITS.conditions + 1 }, () => good.conditions[0]),
      },
    ],
    ['condition not an object', { ...good, conditions: ['text'] }],
    ['unknown field', { ...good, conditions: [{ field: 'body', op: 'is', value: 'x' }] }],
    ['unknown operator', { ...good, conditions: [{ field: 'text', op: 'like', value: 'x' }] }],
    ['empty value', { ...good, conditions: [{ field: 'text', op: 'contains', value: '' }] }],
    [
      'a list for a text operator',
      { ...good, conditions: [{ field: 'text', op: 'is', value: ['x'] }] },
    ],
    [
      'text for a list operator',
      { ...good, conditions: [{ field: 'text', op: 'in', value: 'x' }] },
    ],
    ['an empty list', { ...good, conditions: [{ field: 'text', op: 'in', value: [] }] }],
    [
      'a list with an empty string',
      { ...good, conditions: [{ field: 'text', op: 'in', value: [''] }] },
    ],
    [
      'a bad regular expression',
      { ...good, conditions: [{ field: 'text', op: 'matches', value: '(' }] },
    ],
  ];
  it.each(bad)('rejects %s', (_name, input) => {
    const parsed = parseRuleInput(input);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? [] : parsed.problems).not.toHaveLength(0);
  });
});

describe('starter rules', () => {
  it.each(STARTER_RULES.map((rule) => [rule.name, rule] as const))(
    '%s is a valid rule and starts switched off',
    (_name, rule) => {
      expect(parseRuleInput(rule)).toEqual({ ok: true, value: rule });
      expect(rule.enabled).toBe(false);
    },
  );

  it('match what they are named after, once switched on', () => {
    const email: NormalisedMessage = {
      ...normalised,
      platform: 'email',
      account: 'owner@example.com',
      sender: { id: 'no-reply@shop.example', name: 'Example Shop' },
      chat: { type: 'direct', id: 'no-reply@shop.example' },
    };
    const cases: [rule: string, on: NormalisedMessage][] = [
      ['Payment reminders', { ...email, subject: 'Reminder', text: 'Your invoice is overdue.' }],
      ['Sign-in codes', { ...email, subject: 'Hi', text: 'Your verification code is 482913.' }],
      ['Sign-in codes', { ...normalised, text: 'Use security code: 0042 to sign in' }],
      ['Deliveries today', { ...email, subject: 'Your parcel is out for delivery', text: '' }],
    ];
    for (const [name, on] of cases) {
      const rules = STARTER_RULES.map((rule, n) => ({ ...rule, enabled: true, id: String(n) }));
      expect(evaluate(on, { people: [], groups: [], rules })).toEqual({
        pass: true,
        reason: `rule: ${name}`,
      });
    }
    const chat = { ...normalised, text: 'See you at eight' };
    expect(STARTER_RULES.some((rule) => ruleMatches({ ...rule, enabled: true }, chat))).toBe(false);
  });
});

describe('notificationFor', () => {
  const cases: [name: string, on: NormalisedMessage, title: string, body: string][] = [
    ['direct message', normalised, 'Mom · WhatsApp', 'Are you coming Sunday?'],
    [
      'group message',
      { ...normalised, chat: { type: 'group', id: 'g', name: 'Family' } },
      'Mom in Family · WhatsApp',
      'Are you coming Sunday?',
    ],
    ['call', { ...normalised, kind: 'call', text: '' }, 'Mom · WhatsApp', 'Missed call'],
    [
      'email with a subject',
      {
        ...normalised,
        platform: 'email',
        subject: 'Invoice 2041',
        text: 'Payment due\n12 December',
      },
      'Mom · Email',
      'Invoice 2041: Payment due 12 December',
    ],
    [
      'sender without a name',
      { ...normalised, sender: { id: '+15550123456', name: '' } },
      '+15550123456 · WhatsApp',
      'Are you coming Sunday?',
    ],
  ];
  it.each(cases)('%s', (_name, on, title, body) => {
    expect(notificationFor(on)).toEqual({ title, body });
  });

  it('cuts a long text', () => {
    const { body } = notificationFor({ ...normalised, text: 'word '.repeat(100) });
    expect(body).toHaveLength(NOTIFICATION_BODY_LENGTH);
    expect(body.endsWith('word…')).toBe(true);
  });
});

describe('the HTTP contract', () => {
  it('has one route per method and path', () => {
    const routes = Object.values(ROUTES);
    expect(new Set(routes).size).toBe(routes.length);
    for (const route of routes) {
      expect(route).toMatch(/^(GET|POST|PUT|DELETE) \/(auth|app|relay)\/[a-z/:-]+$/i);
    }
  });

  it('types a command and its view by the command type', () => {
    const request: CommandRequest = {
      type: 'whatsapp.pair',
      payload: { phoneNumber: '+15550100001' },
    };
    const view: CommandView = {
      id: 'c-1',
      type: 'whatsapp.pair',
      status: 'done',
      createdAt: 1765300000,
      expiresAt: 1765300600,
      result: { pairingCode: 'ABCD-1234' },
    };
    expect(COMMAND_TYPES).toContain(request.type);
    expect(COMMAND_TYPES).toContain(view.type);
  });
});
