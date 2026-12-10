import {
  LIST_TEXT_LENGTH,
  ROUTES,
  STARTER_RULES,
  type PushPayload,
  type RouteName,
} from '@socialtrap/core';
import { describe, expect, it } from 'vitest';
import { ApiError, buildRequest, createApi } from '../api.js';
import { memoryStore, tickingClock } from '../testing.js';
import {
  MOCK_PASSWORD,
  MOCK_REFUSED_MAIL_PASSWORD,
  createMockBackend,
  type MockOptions,
} from './backend.js';
import { FAMILY_GROUP_ID, MOM_NUMBER } from './seed.js';

async function signedIn(options: MockOptions = {}) {
  const mock = createMockBackend({ now: tickingClock(), ...options });
  let token: string | null = null;
  const api = createApi({
    baseUrl: '/mock-api',
    fetch: mock.fetch,
    getToken: () => token,
    onUnauthorized: () => {
      token = null;
    },
  });
  token = (await api.signIn(MOCK_PASSWORD)).token;
  /** Asks until the pretend relay has answered. */
  const run = async (request: Parameters<typeof api.createCommand>[0]) => {
    let command = await api.createCommand(request);
    while (command.status === 'pending') command = await api.getCommand(command.id);
    return command;
  };
  const pairRelay = async () => {
    await api.createRelayPairing();
    while (!(await api.status()).relay.online) {
      // The clock moves with every request.
    }
  };
  return { mock, api, run, pairRelay, signOut: () => (token = null) };
}

const mail = (password = 'app-password') => ({
  type: 'mail.link' as const,
  payload: {
    address: 'Owner@Mail.example',
    host: 'imap.mail.example',
    port: 993,
    username: 'owner@mail.example',
    password,
  },
});

describe('the mock backend: signing in', () => {
  it('refuses a wrong password and, after five, also the right one', async () => {
    const mock = createMockBackend({ now: tickingClock() });
    const api = createApi({
      baseUrl: '',
      fetch: mock.fetch,
      getToken: () => null,
      onUnauthorized: () => undefined,
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(api.signIn('nope')).rejects.toMatchObject({ code: 'unauthorized' });
    }
    await expect(api.signIn(MOCK_PASSWORD)).rejects.toMatchObject({
      code: 'rateLimited',
      status: 429,
    });
  });

  it('refuses app requests without a session, and after signing out', async () => {
    const { api, mock } = await signedIn();
    await api.signOut();
    await expect(api.status()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(mock.state.sessions).toEqual([]);
  });

  it('answers every app route of the contract', async () => {
    const { mock } = await signedIn({ preset: 'linked' });
    const token = mock.state.sessions[0] ?? '';
    for (const name of Object.keys(ROUTES) as RouteName[]) {
      if (ROUTES[name].includes(' /relay/') || name === 'signIn' || name === 'signOut') continue;
      const { method, path } = buildRequest(name, {
        params: { key: 'k', id: 'i', platform: 'email' },
      });
      const response = await mock.fetch(`/mock-api${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        ...(method === 'GET' ? {} : { body: '{}' }),
      });
      const body =
        response.status === 204
          ? null
          : ((await response.json()) as { error?: { message: string } });
      expect(body?.error?.message, name).not.toBe('no such route');
      expect(response.status, name).not.toBe(500);
    }
  });
});

describe('the mock backend: relay and linking', () => {
  it('starts with no relay, and pairs one a moment after a code is shown', async () => {
    const { api } = await signedIn();
    expect((await api.status()).relay).toEqual({ paired: false, online: false });
    const pairing = await api.createRelayPairing();
    expect(pairing.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    await api.status();
    expect((await api.status()).relay).toMatchObject({ paired: true, online: true });
  });

  it('answers 409 to a command while no relay is paired', async () => {
    const { api } = await signedIn();
    await expect(api.createCommand(mail())).rejects.toMatchObject({
      code: 'conflict',
      status: 409,
    });
  });

  it('checks a command before creating it', async () => {
    const { api, pairRelay } = await signedIn();
    await pairRelay();
    await expect(
      api.createCommand({ type: 'whatsapp.pair', payload: { phoneNumber: '0612345678' } }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      api.createCommand({ ...mail(), payload: { ...mail().payload, port: 0 } }),
    ).rejects.toMatchObject({ code: 'invalid', problems: ['port must be from 1 to 65535'] });
  });

  it('links mail: pending, then done, never returning the payload, address in lower case', async () => {
    const { api, run, pairRelay } = await signedIn();
    await pairRelay();
    const created = await api.createCommand(mail());
    expect(created.status).toBe('pending');
    expect(JSON.stringify(created)).not.toContain('app-password');
    const done = await run(mail());
    expect(done.status).toBe('done');
    const { connections } = await api.status();
    expect(connections).toEqual([
      expect.objectContaining({
        source: 'email',
        account: 'owner@mail.example',
        state: 'connected',
      }),
    ]);
  });

  it('reports a refused mail password as a failed command', async () => {
    const { api, run, pairRelay } = await signedIn();
    await pairRelay();
    const command = await run(mail(MOCK_REFUSED_MAIL_PASSWORD));
    expect(command).toMatchObject({ status: 'failed', error: { code: 'authFailed' } });
    expect((await api.status()).connections).toEqual([]);
  });

  it('links WhatsApp with a pairing code: connecting first, connected later', async () => {
    const { api, run, pairRelay } = await signedIn();
    await pairRelay();
    const command = await run({ type: 'whatsapp.pair', payload: { phoneNumber: '+15550100100' } });
    expect(command.result).toEqual({ pairingCode: 'K7M2-PQ9X' });
    expect((await api.status()).connections[0]).toMatchObject({
      source: 'whatsapp',
      state: 'connecting',
    });
    let state = 'connecting';
    for (let request = 0; request < 10 && state !== 'connected'; request += 1) {
      state = (await api.status()).connections[0]?.state ?? '';
    }
    expect(state).toBe('connected');

    const groups = await run({ type: 'whatsapp.listGroups', payload: {} });
    expect(groups.status).toBe('done');
    expect((await api.listGroups()).map((group) => group.name)).toEqual([
      'Book club',
      'Family',
      'Neighbours',
    ]);

    expect((await run({ type: 'whatsapp.unlink', payload: {} })).status).toBe('done');
    expect((await api.status()).connections).toEqual([]);
    expect(await run({ type: 'whatsapp.unlink', payload: {} })).toMatchObject({
      status: 'failed',
      error: { code: 'notLinked' },
    });
  });
});

describe('the mock backend: messages', () => {
  it('filters what arrives with the settings of that moment', async () => {
    const { api, run, pairRelay } = await signedIn();
    await pairRelay();
    await run({ type: 'whatsapp.pair', payload: { phoneNumber: '+15550100100' } });
    while ((await api.status()).connections[0]?.state !== 'connected') {
      // Waiting for the pretend owner to type the code.
    }
    // What was waiting when WhatsApp was linked met no people and no rules.
    expect(
      (await api.listMessages({ list: 'passed' })).messages.map((m) => m.verdict.reason),
    ).toEqual([]);

    const fresh = await signedIn();
    await fresh.pairRelay();
    await fresh.api.createPerson({
      name: 'Mom',
      identities: [{ platform: 'whatsapp', kind: 'id', value: MOM_NUMBER }],
    });
    await fresh.run({ type: 'whatsapp.pair', payload: { phoneNumber: '+15550100100' } });
    while ((await fresh.api.status()).connections[0]?.state !== 'connected') {
      // As above.
    }
    const passed = await fresh.api.listMessages({ list: 'passed' });
    expect(passed.messages.map((m) => m.verdict.reason)).toEqual([
      'person: Mom',
      'missed call: Mom',
    ]);
    expect(passed.unseenPassed).toBe(2);
  });

  it('lists newest first, in pages, with long text cut', async () => {
    const { api } = await signedIn({ preset: 'linked' });
    const first = await api.listMessages({ list: 'other', limit: 3 });
    expect(first.messages).toHaveLength(3);
    expect(first.nextCursor).toBeDefined();
    const times = first.messages.map((message) => message.receivedAt);
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const all = await api.listMessages({ list: 'other', limit: 100 });
    expect(all.nextCursor).toBeUndefined();
    const second = await api.listMessages({
      list: 'other',
      limit: 3,
      ...(first.nextCursor ? { cursor: first.nextCursor } : {}),
    });
    expect(second.messages.map((m) => m.key)).toEqual(all.messages.slice(3, 6).map((m) => m.key));

    const long = all.messages.find((message) => message.textTruncated);
    expect(long?.text).toHaveLength(LIST_TEXT_LENGTH);
    const whole = await api.getMessage(long?.key ?? '');
    expect(whole.text.length).toBeGreaterThan(LIST_TEXT_LENGTH);
    expect(all.messages.every((message) => !message.verdict.pass)).toBe(true);
  });

  it('refuses a list it does not know', async () => {
    const { mock } = await signedIn();
    const response = await mock.fetch('/mock-api/app/messages?list=all', {
      headers: { Authorization: `Bearer ${mock.state.sessions[0] ?? ''}` },
    });
    expect(response.status).toBe(400);
  });

  it('marks messages seen by key and all at once', async () => {
    const { api } = await signedIn({ preset: 'linked' });
    const { messages, unseenPassed } = await api.listMessages({ list: 'passed' });
    expect(unseenPassed).toBe(messages.length);
    const key = messages[0]?.key ?? '';
    expect(await api.markSeen({ keys: [key, 'unknown'] })).toEqual({
      unseenPassed: unseenPassed - 1,
    });
    expect((await api.getMessage(key)).seen).toBe(true);
    expect(await api.markSeen({ allPassed: true })).toEqual({ unseenPassed: 0 });
    await expect(api.getMessage('nope')).rejects.toMatchObject({ code: 'notFound' });
  });
});

describe('the mock backend: people, groups, rules', () => {
  it('checks people as the contract says and keeps them by name', async () => {
    const { api } = await signedIn();
    await expect(api.createPerson({ name: ' ', identities: [] })).rejects.toBeInstanceOf(ApiError);
    const zed = await api.createPerson({ name: ' Zed ', identities: [] });
    expect(zed.name).toBe('Zed');
    await api.createPerson({ name: 'Amy', identities: [] });
    expect((await api.listPeople()).map((person) => person.name)).toEqual(['Amy', 'Zed']);
    const renamed = await api.updatePerson(zed.id, { name: 'Bea', identities: [] });
    expect(renamed).toEqual({ id: zed.id, name: 'Bea', identities: [] });
    await api.deletePerson(zed.id);
    await expect(api.deletePerson(zed.id)).rejects.toMatchObject({ code: 'notFound' });
  });

  it('allows a group it knows and answers 404 for one it has not seen', async () => {
    const { api } = await signedIn({ preset: 'linked' });
    const group = await api.updateGroup({ platform: 'whatsapp', id: FAMILY_GROUP_ID }, false);
    expect(group).toMatchObject({ name: 'Family', allowed: false });
    await expect(
      api.updateGroup({ platform: 'whatsapp', id: 'x@g.us' }, true),
    ).rejects.toMatchObject({
      code: 'notFound',
    });
  });

  it('keeps rules in the owner’s order and refuses an incomplete order', async () => {
    const { api } = await signedIn();
    const [a, b, c] = await Promise.all(STARTER_RULES.map((rule) => api.createRule(rule)));
    if (!a || !b || !c) throw new Error('three starter rules expected');
    expect((await api.listRules()).map((rule) => rule.id)).toEqual([a.id, b.id, c.id]);
    expect((await api.reorderRules([c.id, a.id, b.id])).map((rule) => rule.id)).toEqual([
      c.id,
      a.id,
      b.id,
    ]);
    await expect(api.reorderRules([a.id, b.id])).rejects.toMatchObject({ code: 'conflict' });
    await expect(api.reorderRules([a.id, a.id, b.id])).rejects.toMatchObject({ code: 'conflict' });
    const updated = await api.updateRule(a.id, { ...a, enabled: true });
    expect(updated.enabled).toBe(true);
    expect((await api.listRules()).map((rule) => rule.id)).toEqual([c.id, a.id, b.id]);
    await api.deleteRule(b.id);
    expect(await api.listRules()).toHaveLength(2);
  });

  it('tests a rule over stored messages without storing it, as if it were switched on', async () => {
    const { api } = await signedIn({ preset: 'linked' });
    const rule = {
      name: 'Codes',
      enabled: false,
      match: 'all' as const,
      conditions: [{ field: 'subject' as const, op: 'contains' as const, value: 'VERIFICATION' }],
    };
    const result = await api.testRule({ rule, days: 1 });
    expect(result.matched).toBe(1);
    expect(result.scanned).toBeGreaterThan(result.matched);
    expect(result.messages[0]).toMatchObject({
      subject: 'Your verification code',
      verdict: { pass: false },
    });
    expect(await api.listRules()).toHaveLength(1);
    await expect(api.testRule({ rule, days: 31 })).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('the mock backend: push and persistence', () => {
  it('sends a test push only to a stored subscription', async () => {
    const { api, mock } = await signedIn();
    const pushes: PushPayload[] = [];
    mock.onPush((payload) => pushes.push(payload));
    const subscription = { endpoint: 'https://push.invalid/1', keys: { p256dh: 'p', auth: 'a' } };
    await expect(api.testPush(subscription.endpoint)).rejects.toMatchObject({ code: 'notFound' });
    await api.subscribePush(subscription);
    await api.subscribePush(subscription);
    expect((await api.status()).pushSubscriptions).toBe(1);
    await api.testPush(subscription.endpoint);
    expect(pushes).toEqual([expect.objectContaining({ kind: 'test', title: 'SocialTrap' })]);
    await api.unsubscribePush(subscription.endpoint);
    expect((await api.status()).pushSubscriptions).toBe(0);
  });

  it('pushes a passed message as “Sender · Platform” with its key and the badge count', async () => {
    const { api, mock, run, pairRelay } = await signedIn();
    const pushes: PushPayload[] = [];
    mock.onPush((payload) => pushes.push(payload));
    await api.subscribePush({
      endpoint: 'https://push.invalid/1',
      keys: { p256dh: 'p', auth: 'a' },
    });
    await pairRelay();
    await api.createRule({
      ...STARTER_RULES[0],
      name: 'Payment reminders',
      enabled: true,
      match: 'all',
      conditions: STARTER_RULES[0]?.conditions ?? [],
    });
    await run(mail());
    const { messages } = await api.listMessages({ list: 'passed' });
    expect(pushes.map((push) => push.title)).toEqual([
      'Northwind Bank · Email',
      'Northwind Bank · Email',
    ]);
    expect(pushes.at(-1)).toMatchObject({
      kind: 'message',
      body: expect.stringContaining('Payment due 12 December') as string,
      messageKey: messages[0]?.key,
      unseenPassed: 2,
    });
  });

  it('keeps its state in the storage it is given', async () => {
    const store = memoryStore();
    const storage = {
      load: () => store.getItem('state'),
      save: (json: string) => {
        store.setItem('state', json);
      },
    };
    const first = await signedIn({ storage });
    await first.api.createPerson({ name: 'Mom', identities: [] });
    const session = first.mock.state.sessions[0];

    const again = createMockBackend({ now: tickingClock(), storage });
    expect(again.state.people.map((person) => person.name)).toEqual(['Mom']);
    expect(again.state.sessions).toEqual([session]);
  });
});
