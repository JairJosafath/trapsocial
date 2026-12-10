import {
  STARTER_RULES,
  type Condition,
  type ConnectionReport,
  type StatusResponse,
} from '@socialtrap/core';
import { describe, expect, it } from 'vitest';
import { ago, listTime, openLabel, previewLine, senderLine } from './format.js';
import {
  STEPS,
  effectiveStep,
  isSkippable,
  loadOnboarding,
  loadSocial,
  nextStep,
  previousStep,
  saveOnboarding,
  saveSocial,
} from './onboarding.js';
import {
  MAIL_PROVIDERS,
  looksLikeAddress,
  providerFor,
  toInternationalNumber,
} from './providers.js';
import { base64UrlToBytes, toRequest } from './push.js';
import { SETTINGS_SECTIONS, hrefFor, parseHash, type Route } from './routes.js';
import { describeIdentity, describeRule, fromDraft, toDraft } from './rules.js';
import { commandProblem, connectionProblem, statusNotes, statusSummary } from './status.js';
import { notificationFor, parsePush, targetHash } from './sw-logic.js';
import { memoryStore } from './testing.js';

describe('routes', () => {
  const routes: Route[] = [
    { name: 'passed' },
    { name: 'other' },
    { name: 'message', key: 'email~a@b.example~<1/2>' },
    { name: 'settings' },
    ...SETTINGS_SECTIONS.map((section): Route => ({ name: 'settings', section })),
  ];

  it.each(routes)('round-trips $name through the hash', (route) => {
    expect(parseHash(hrefFor(route))).toEqual(route);
  });

  it('falls back to Passed for anything it does not know', () => {
    for (const hash of ['', '#', '#/', '#/nope', '#/message', '#/message/%E0%A4%A']) {
      expect(parseHash(hash)).toEqual({ name: 'passed' });
    }
    expect(parseHash('#/settings/nope')).toEqual({ name: 'settings' });
  });
});

describe('format', () => {
  // Local times, so the test holds in any time zone.
  const at = (day: number, hour: number, minute = 0) =>
    Math.floor(new Date(2026, 11, day, hour, minute).getTime() / 1000);
  const now = at(10, 15);

  it('shows a list time as the clock today, then Yesterday, a weekday, a date', () => {
    expect(listTime(at(10, 14, 2), now, 'en-GB')).toBe('14:02');
    expect(listTime(at(9, 23), now, 'en-GB')).toBe('Yesterday');
    expect(listTime(at(7, 9), now, 'en-GB')).toBe('Mon');
    expect(listTime(at(1, 9), now, 'en-GB')).toBe('1 Dec');
  });

  it('says how long ago', () => {
    expect(ago(now - 5, now)).toBe('just now');
    expect(ago(now - 60, now)).toBe('1 minute ago');
    expect(ago(now - 59 * 60, now)).toBe('59 minutes ago');
    expect(ago(now - 2 * 3600, now)).toBe('2 hours ago');
    expect(ago(now - 3 * 86400, now)).toBe('3 days ago');
    expect(ago(now + 30, now)).toBe('just now');
  });

  it('names sender and platform like the notification does', () => {
    const base = { platform: 'whatsapp', kind: 'message', text: 'hi' } as const;
    expect(
      senderLine({
        ...base,
        sender: { id: '+1', name: 'Mom' },
        chat: { type: 'direct', id: '+1' },
      }),
    ).toBe('Mom · WhatsApp');
    expect(
      senderLine({
        ...base,
        sender: { id: '+1', name: 'Mom' },
        chat: { type: 'group', id: 'g', name: 'Family' },
      }),
    ).toBe('Mom in Family · WhatsApp');
  });

  it('previews subject and text, and a call', () => {
    expect(previewLine({ kind: 'message', subject: 'Hello', text: 'a\n  b' })).toBe('Hello: a b');
    expect(previewLine({ kind: 'message', text: 'just text' })).toBe('just text');
    expect(previewLine({ kind: 'message', subject: 'Only subject', text: '' })).toBe(
      'Only subject',
    );
    expect(previewLine({ kind: 'call', text: '' })).toBe('Missed call');
  });

  it('labels the button that opens the original app', () => {
    expect(openLabel('whatsapp')).toBe('Open in WhatsApp');
    expect(openLabel('linkedin')).toBe('Open in LinkedIn');
    expect(openLabel('email')).toBe('Open in mail');
  });
});

describe('onboarding', () => {
  it('has the eleven steps of the design, in order', () => {
    expect(STEPS).toEqual([
      'install',
      'signIn',
      'notifications',
      'relay',
      'email',
      'social',
      'whatsapp',
      'people',
      'groups',
      'rules',
      'done',
    ]);
  });

  it('lets everything from step 5 on be skipped, and nothing before', () => {
    expect(STEPS.filter(isSkippable)).toEqual([
      'email',
      'social',
      'whatsapp',
      'people',
      'groups',
      'rules',
    ]);
  });

  it('steps forward and back without leaving the list', () => {
    expect(nextStep('install')).toBe('signIn');
    expect(nextStep('done')).toBe('done');
    expect(previousStep('email')).toBe('relay');
    expect(previousStep('install')).toBe('install');
  });

  it('remembers where the owner was', () => {
    const store = memoryStore();
    expect(loadOnboarding(store)).toEqual({ step: 'install', finished: false });
    saveOnboarding(store, { step: 'people', finished: false });
    expect(loadOnboarding(store)).toEqual({ step: 'people', finished: false });
    expect(loadOnboarding(memoryStore({ 'socialtrap.onboarding': '{"step":"nope"}' })).step).toBe(
      'install',
    );
    expect(loadOnboarding(memoryStore({ 'socialtrap.onboarding': 'not json' })).finished).toBe(
      false,
    );
  });

  it('skips the install how-to from the home screen, and puts sign-in before the rest', () => {
    const at = (step: (typeof STEPS)[number]) => ({ step, finished: false });
    expect(effectiveStep(at('install'), { signedIn: false, standalone: false })).toBe('install');
    expect(effectiveStep(at('install'), { signedIn: false, standalone: true })).toBe('signIn');
    expect(effectiveStep(at('install'), { signedIn: true, standalone: true })).toBe(
      'notifications',
    );
    expect(effectiveStep(at('people'), { signedIn: false, standalone: true })).toBe('signIn');
    expect(effectiveStep(at('people'), { signedIn: true, standalone: false })).toBe('people');
    expect(effectiveStep(at('signIn'), { signedIn: true, standalone: false })).toBe(
      'notifications',
    );
  });

  it('keeps the social checklist on the phone', () => {
    const store = memoryStore();
    const checklist = loadSocial(store);
    expect(checklist.linkedin).toEqual({ on: false, account: '' });
    checklist.linkedin = { on: true, account: 'owner@mail.example' };
    saveSocial(store, checklist);
    expect(loadSocial(store).linkedin).toEqual({ on: true, account: 'owner@mail.example' });
    expect(
      loadSocial(memoryStore({ 'socialtrap.social': '{"facebook":{"on":"yes","account":5}}' }))
        .facebook,
    ).toEqual({
      on: false,
      account: '',
    });
  });
});

describe('mail providers and numbers', () => {
  it('finds the provider by the address’s domain', () => {
    expect(providerFor('Someone@GMAIL.com')?.host).toBe('imap.gmail.com');
    expect(providerFor('someone@icloud.com')?.host).toBe('imap.mail.me.com');
    expect(providerFor('someone@hotmail.com')?.host).toBe('outlook.office365.com');
    expect(providerFor('someone@mail.example')).toBeUndefined();
    expect(providerFor('no-at-sign')).toBeUndefined();
  });

  it('uses IMAP over TLS on port 993 for every provider, with a how-to', () => {
    for (const provider of MAIL_PROVIDERS) {
      expect(provider.port, provider.id).toBe(993);
      expect(provider.howTo.length, provider.id).toBeGreaterThan(0);
    }
  });

  it('tells an address from a typo', () => {
    expect(looksLikeAddress(' owner@mail.example ')).toBe(true);
    expect(looksLikeAddress('owner@mail')).toBe(false);
    expect(looksLikeAddress('owner mail.example')).toBe(false);
  });

  it('brings a typed number into the form the contract wants', () => {
    expect(toInternationalNumber('+1 (555) 010-0100')).toBe('+15550100100');
    expect(toInternationalNumber('0015550100100')).toBe('+15550100100');
    expect(toInternationalNumber('555 0100')).toBeUndefined();
    expect(toInternationalNumber('+1555')).toBeUndefined();
    expect(toInternationalNumber('+1555010010012345678')).toBeUndefined();
  });
});

describe('rules as the editor shows them', () => {
  it('turns list values into one line and back', () => {
    const condition: Condition = {
      field: 'text',
      op: 'containsAny',
      value: ['payment due', 'invoice'],
    };
    expect(toDraft(condition).value).toBe('payment due, invoice');
    expect(
      fromDraft({ field: 'text', op: 'containsAny', value: ' payment due ,, invoice ' }),
    ).toEqual(condition);
  });

  it('leaves a pattern with commas alone', () => {
    const draft = { field: 'text', op: 'matches', value: 'code.{0,40}\\d{4,8}' } as const;
    expect(fromDraft(draft)).toEqual(draft);
  });

  it('round-trips the starter rules', () => {
    for (const rule of STARTER_RULES) {
      expect(rule.conditions.map(toDraft).map(fromDraft)).toEqual(rule.conditions);
    }
  });

  it('describes a rule in words', () => {
    expect(describeRule(STARTER_RULES[0] ?? { match: 'all', conditions: [] })).toBe(
      'Platform is email and Text contains any of payment due, overdue, invoice, final reminder',
    );
    expect(describeRule({ match: 'any', conditions: [] })).toMatch(/never matches/);
    expect(
      describeRule({
        match: 'any',
        conditions: [
          { field: 'kind', op: 'is', value: 'call' },
          { field: 'labels', op: 'in', value: ['Important'] },
        ],
      }),
    ).toBe('Kind is call or Label is one of Important');
  });

  it('describes an identity', () => {
    expect(describeIdentity({ platform: 'whatsapp', kind: 'id', value: '+15550100101' })).toBe(
      'WhatsApp number: +15550100101',
    );
    expect(describeIdentity({ platform: 'email', kind: 'name', value: 'Mom' })).toBe(
      'email name: Mom',
    );
  });
});

describe('status in words', () => {
  const now = 1_765_300_000;
  const connected: ConnectionReport = {
    source: 'whatsapp',
    account: '+15550100100',
    state: 'connected',
    since: now - 3600,
    lastItemAt: now - 240,
  };
  const healthy: StatusResponse = {
    now,
    relay: { paired: true, online: true, lastHeartbeatAt: now - 4 },
    connections: [
      connected,
      { source: 'email', account: 'owner@mail.example', state: 'connected', since: now },
    ],
    unseenPassed: 0,
    pushSubscriptions: 1,
  };

  it('has nothing to say when everything works', () => {
    expect(statusNotes(healthy, false, 'on')).toEqual([]);
    expect(statusSummary(healthy)).toBe(
      'Relay just now · WhatsApp 4 minutes ago · Email nothing received yet',
    );
  });

  it('names a relay that went quiet, with when it last worked', () => {
    const notes = statusNotes(
      { ...healthy, relay: { paired: true, online: false, lastHeartbeatAt: now - 7200 } },
      false,
      'on',
    );
    expect(notes).toEqual([
      {
        level: 'bad',
        text: 'The relay is offline. Last heard from 2 hours ago.',
        href: '#/settings/connections',
      },
    ]);
  });

  it('names a failed connection and why', () => {
    const failed: ConnectionReport = {
      ...connected,
      state: 'failed',
      error: { code: 'loggedOut', message: 'device removed' },
    };
    expect(statusNotes({ ...healthy, connections: [failed] }, false, 'on')[0]?.text).toBe(
      'WhatsApp +15550100100: WhatsApp unlinked this device. Link it again.',
    );
    expect(connectionProblem({ ...failed, error: { code: 'failed', message: 'Disk full.' } })).toBe(
      'It stopped working. Disk full.',
    );
    expect(connectionProblem(connected)).toBe('');
  });

  it('warns about a lapsed push subscription, an unpaired relay and an unreachable server', () => {
    expect(statusNotes(healthy, false, 'lapsed')[0]).toMatchObject({
      level: 'bad',
      href: '#/settings/notifications',
    });
    expect(statusNotes(healthy, false, 'off')[0]?.level).toBe('warn');
    expect(
      statusNotes({ ...healthy, relay: { paired: false, online: false } }, false, 'on')[0]?.text,
    ).toBe('No relay is paired yet.');
    expect(statusNotes(null, true, 'on')[0]?.text).toMatch(/cannot be reached/);
  });

  it('explains a command that did not succeed', () => {
    const base = { id: 'c', type: 'mail.link', createdAt: now, expiresAt: now + 300 } as const;
    expect(commandProblem({ ...base, status: 'done', result: {} })).toBe('');
    expect(commandProblem({ ...base, status: 'pending' })).toBe('');
    expect(commandProblem({ ...base, status: 'expired' })).toMatch(/did not answer in time/);
    expect(
      commandProblem({ ...base, status: 'failed', error: { code: 'authFailed', message: 'x' } }),
    ).toBe('The mail server refused the address or password.');
    expect(
      commandProblem({ ...base, status: 'failed', error: { code: 'failed', message: 'Odd.' } }),
    ).toBe('Odd.');
  });
});

describe('what the service worker shows (design 5.7)', () => {
  const push = {
    kind: 'message',
    title: 'Mom · WhatsApp',
    body: 'Are you coming Sunday?',
    messageKey: 'whatsapp~+15550100100~wa-1',
    unseenPassed: 3,
  } as const;

  it('shows title and body as pushed, and opens that message on a tap', () => {
    const { title, options } = notificationFor(parsePush(push));
    expect(title).toBe('Mom · WhatsApp');
    expect(options.body).toBe('Are you coming Sunday?');
    expect(options.data.hash).toBe(hrefFor({ name: 'message', key: push.messageKey }));
    expect(parseHash(options.data.hash)).toEqual({ name: 'message', key: push.messageKey });
    expect(options.tag).toBe(`message:${push.messageKey}`);
  });

  it('opens the status screen for an alert and the app for a test', () => {
    expect(targetHash({ kind: 'alert', title: 't', body: 'b', unseenPassed: 0 })).toBe(
      hrefFor({ name: 'settings', section: 'connections' }),
    );
    expect(targetHash({ kind: 'test', title: 't', body: 'b', unseenPassed: 0 })).toBe(
      hrefFor({ name: 'passed' }),
    );
  });

  it('carries the unseen count for the badge', () => {
    expect(parsePush(push).unseenPassed).toBe(3);
    expect(parsePush({ ...push, unseenPassed: -1 }).unseenPassed).toBe(0);
    expect(parsePush({ ...push, unseenPassed: '3' }).unseenPassed).toBe(0);
  });

  it('still shows something for a push it cannot read, as iOS requires', () => {
    for (const data of [
      undefined,
      null,
      'text',
      {},
      { kind: 'other', title: 't', body: 'b' },
      { kind: 'test' },
    ]) {
      const { title, options } = notificationFor(parsePush(data));
      expect(title).toBe('SocialTrap');
      expect(options.body).not.toBe('');
    }
  });
});

describe('push subscription helpers', () => {
  it('decodes a base64url VAPID key', () => {
    expect([...base64UrlToBytes('AQID-_8')]).toEqual([1, 2, 3, 251, 255]);
  });

  it('turns a browser subscription into the contract’s request', () => {
    expect(
      toRequest({ endpoint: 'https://push.invalid/1', keys: { p256dh: 'p', auth: 'a' } }),
    ).toEqual({
      endpoint: 'https://push.invalid/1',
      keys: { p256dh: 'p', auth: 'a' },
    });
    expect(() => toRequest({ endpoint: 'https://push.invalid/1' })).toThrow(/incomplete/);
  });
});
