import type {
  ListMessagesResponse,
  MarkSeenResponse,
  PeopleResponse,
  PersonResponse,
  PushKeyResponse,
  RuleResponse,
  RulesResponse,
  StatusResponse,
  TestRuleResponse,
} from '@socialtrap/core';
import { STARTER_RULES } from '@socialtrap/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Harness, PHONE, ready } from './testing/harness.js';

let h: Harness;
beforeEach(async () => {
  h = await ready();
});

describe('people', () => {
  const mom = {
    name: ' Mom ',
    identities: [{ platform: 'whatsapp', kind: 'id', value: ' +15550100001 ' }],
  };

  it('creates, lists by name, replaces and deletes', async () => {
    const { person } = await h.ok<PersonResponse>('createPerson', { body: mom });
    expect(person).toEqual({
      id: person.id,
      name: 'Mom',
      identities: [{ platform: 'whatsapp', kind: 'id', value: '+15550100001' }],
    });
    await h.ok('createPerson', { body: { name: 'ada', identities: [] } });
    expect((await h.ok<PeopleResponse>('listPeople')).people.map((p) => p.name)).toEqual([
      'ada',
      'Mom',
    ]);

    const changed = {
      name: 'Mother',
      identities: [{ platform: 'email', kind: 'id', value: 'mom@example.com' }],
    };
    expect(await h.ok('updatePerson', { params: { id: person.id }, body: changed })).toEqual({
      person: { id: person.id, ...changed },
    });

    expect((await h.call('deletePerson', { params: { id: person.id } })).status).toBe(204);
    expect((await h.ok<PeopleResponse>('listPeople')).people.map((p) => p.name)).toEqual(['ada']);
  });

  it('answers invalid with the problems, and notFound for a person that is not there', async () => {
    const bad = await h.call('createPerson', { body: { name: '', identities: 'none' } });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({
      error: {
        code: 'invalid',
        message: expect.any(String) as string,
        problems: ['name must be a non-empty string', 'identities must be a list'],
      },
    });
    expect((await h.call('updatePerson', { params: { id: 'p-none' }, body: mom })).status).toBe(
      404,
    );
    expect((await h.call('deletePerson', { params: { id: 'p-none' } })).status).toBe(404);
    expect((await h.call('createPerson', { body: undefined })).status).toBe(400);
  });
});

describe('groups', () => {
  it('answers 404 for a group the backend has not seen, and 400 without allowed', async () => {
    const params = { platform: 'whatsapp', id: '1@g.us' };
    expect((await h.call('updateGroup', { params, body: { allowed: true } })).status).toBe(404);
    expect((await h.call('updateGroup', { params, body: {} })).status).toBe(400);
    expect(
      (
        await h.call('updateGroup', {
          params: { platform: 'telegram', id: '1' },
          body: { allowed: true },
        })
      ).status,
    ).toBe(404);
    expect(await h.ok('listGroups')).toEqual({ groups: [] });
  });
});

describe('rules', () => {
  const rule = (name: string) => ({
    name,
    match: 'any',
    conditions: [{ field: 'subject', op: 'containsAny', value: ['invoice', 'overdue'] }],
  });
  const names = async () => (await h.ok<RulesResponse>('listRules')).rules.map((r) => r.name);
  const add = async (name: string) =>
    (await h.ok<RuleResponse>('createRule', { body: rule(name) })).rule;

  it('adds at the end, switched on unless said otherwise', async () => {
    const a = await add('A');
    expect(a).toEqual({ id: a.id, ...rule('A'), enabled: true });
    await add('B');
    await h.ok('createRule', { body: STARTER_RULES[0] });
    expect(await names()).toEqual(['A', 'B', STARTER_RULES[0]?.name]);
  });

  it('replaces a rule in its place and deletes one', async () => {
    const [a, b] = [await add('A'), await add('B'), await add('C')];
    await h.ok('updateRule', { params: { id: a.id }, body: { ...rule('A2'), enabled: false } });
    expect(await h.ok<RulesResponse>('listRules')).toMatchObject({
      rules: [{ name: 'A2', enabled: false }, { name: 'B' }, { name: 'C' }],
    });
    expect((await h.call('deleteRule', { params: { id: b.id } })).status).toBe(204);
    expect(await names()).toEqual(['A2', 'C']);
    await add('D');
    expect(await names()).toEqual(['A2', 'C', 'D']);
  });

  it('sets the order, and answers 409 unless every rule is named exactly once', async () => {
    const [a, b, c] = [await add('A'), await add('B'), await add('C')];
    const reordered = await h.ok<RulesResponse>('reorderRules', {
      body: { ids: [c.id, a.id, b.id] },
    });
    expect(reordered.rules.map((r) => r.name)).toEqual(['C', 'A', 'B']);
    expect(await names()).toEqual(['C', 'A', 'B']);

    for (const ids of [
      [a.id, b.id],
      [a.id, b.id, c.id, c.id],
      [a.id, b.id, 'r-none'],
      [a.id, a.id, b.id],
    ]) {
      const response = await h.call('reorderRules', { body: { ids } });
      expect(response.status, ids.join()).toBe(409);
    }
    expect((await h.call('reorderRules', { body: { ids: 'x' } })).status).toBe(400);
    expect(await names()).toEqual(['C', 'A', 'B']);
  });

  it('checks a rule with the contract’s checks', async () => {
    const bad = await h.call('createRule', {
      body: { name: 'R', match: 'all', conditions: [{ field: 'text', op: 'matches', value: '(' }] },
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({
      error: { problems: ['conditions[0].value is not a valid regular expression'] },
    });
    expect((await h.call('updateRule', { params: { id: 'r-none' }, body: rule('X') })).status).toBe(
      404,
    );
    expect((await h.call('deleteRule', { params: { id: 'r-none' } })).status).toBe(404);
  });
});

describe('messages', () => {
  const page = (query: Record<string, string>) =>
    h.ok<ListMessagesResponse>('listMessages', { query });

  async function fill(count: number): Promise<void> {
    // No one is listed, so everything lands in "other"; a rule passes "pay".
    await h.ok('createRule', {
      body: {
        name: 'Pay',
        match: 'all',
        conditions: [{ field: 'text', op: 'contains', value: 'pay' }],
      },
    });
    for (let i = 0; i < count; i++) {
      h.advance(10);
      await h.ingest(
        h.envelope(`e-${String(i)}`, {
          message: { text: i % 5 === 0 ? `pay ${String(i)}` : `chat ${String(i)}` },
        }),
      );
    }
  }

  it('lists newest first in pages, with a cursor while there are older ones', async () => {
    await fill(12);
    const first = await page({ list: 'other', limit: '4' });
    expect(first.messages.map((m) => m.text)).toEqual(['chat 11', 'chat 9', 'chat 8', 'chat 7']);
    expect(first.unseenPassed).toBe(3);

    const second = await page({ list: 'other', limit: '4', cursor: first.nextCursor ?? '' });
    expect(second.messages.map((m) => m.text)).toEqual(['chat 6', 'chat 4', 'chat 3', 'chat 2']);
    const third = await page({ list: 'other', limit: '4', cursor: second.nextCursor ?? '' });
    expect(third.messages.map((m) => m.text)).toEqual(['chat 1']);
    expect(third.nextCursor).toBeUndefined();

    // Exactly a full last page has no cursor either.
    const passed = await page({ list: 'passed', limit: '3' });
    expect(passed.messages.map((m) => m.text)).toEqual(['pay 10', 'pay 5', 'pay 0']);
    expect(passed.nextCursor).toBeUndefined();
  });

  it('answers 400 for a list, limit or cursor that is not valid', async () => {
    for (const query of [
      {},
      { list: 'all' },
      { list: 'passed', limit: '0' },
      { list: 'passed', limit: '101' },
      { list: 'passed', limit: 'ten' },
      { list: 'passed', cursor: 'bm9wZQ' },
    ] as Record<string, string>[]) {
      expect((await h.call('listMessages', { query })).status, JSON.stringify(query)).toBe(400);
    }
    expect((await h.call('getMessage', { params: { key: 'nothing' } })).status).toBe(404);
  });

  it('marks messages seen by key, ignores unknown keys, and marks all passed seen', async () => {
    await fill(11);
    const { messages } = await page({ list: 'passed' });
    const one = await h.ok<MarkSeenResponse>('markSeen', {
      body: { keys: [messages[0]?.key, 'unknown', messages[0]?.key] },
    });
    expect(one.unseenPassed).toBe(2);
    expect((await page({ list: 'passed' })).messages.map((m) => m.seen)).toEqual([
      true,
      false,
      false,
    ]);
    expect((await h.ok<StatusResponse>('status')).unseenPassed).toBe(2);

    expect(await h.ok('markSeen', { body: { allPassed: true } })).toEqual({ unseenPassed: 0 });
    expect((await page({ list: 'passed' })).messages.every((m) => m.seen)).toBe(true);
    // "Other" messages are not touched by allPassed.
    expect((await page({ list: 'other' })).messages.some((m) => m.seen)).toBe(false);

    expect((await h.call('markSeen', { body: {} })).status).toBe(400);
    expect((await h.call('markSeen', { body: { keys: [1] } })).status).toBe(400);
  });

  it('tests a rule over the stored messages of the last days, changing nothing', async () => {
    await fill(10);
    h.advance(3 * 24 * 60 * 60);
    await h.ingest(h.envelope('late', { message: { text: 'chat late', subject: 'Re: pay day' } }));
    // (A first request after the days went by, so the session's own
    // bookkeeping is not what the comparison below sees.)
    await h.ok('status');
    const before = h.table.dump();

    const chat = {
      name: 'Chat',
      enabled: false,
      match: 'all',
      conditions: [{ field: 'text', op: 'startsWith', value: 'CHAT' }],
    };
    const week = await h.ok<TestRuleResponse>('testRule', { body: { rule: chat } });
    expect(week).toMatchObject({ scanned: 11, matched: 9 });
    expect(week.messages[0]).toMatchObject({
      text: 'chat late',
      verdict: { pass: false },
      textTruncated: false,
    });

    const day = await h.ok<TestRuleResponse>('testRule', { body: { rule: chat, days: 1 } });
    expect(day).toMatchObject({ scanned: 1, matched: 1 });

    // Passed and not passed messages are both looked at, each with its stored verdict.
    const pay = {
      name: 'P',
      match: 'any',
      conditions: [
        { field: 'text', op: 'contains', value: 'pay' },
        { field: 'subject', op: 'contains', value: 'pay' },
      ],
    };
    const both = await h.ok<TestRuleResponse>('testRule', { body: { rule: pay, days: 30 } });
    expect(both.messages.map((m) => [m.text, m.verdict.pass])).toEqual([
      ['chat late', false],
      ['pay 5', true],
      ['pay 0', true],
    ]);
    expect(h.table.dump()).toEqual(before);
  });

  it('returns the newest 100 matches of a rule test and counts them all', async () => {
    for (let i = 0; i < 105; i++) {
      h.advance(1);
      await h.ingest(h.envelope(`e-${String(i)}`, { message: { text: `n ${String(i)}` } }));
    }
    const rule = {
      name: 'N',
      match: 'all',
      conditions: [{ field: 'text', op: 'startsWith', value: 'n ' }],
    };
    const result = await h.ok<TestRuleResponse>('testRule', { body: { rule } });
    expect(result.matched).toBe(105);
    expect(result.messages).toHaveLength(100);
    expect(result.messages[0]?.text).toBe('n 104');
  });

  it('answers 400 for a rule test with a bad rule or bad days', async () => {
    const rule = { name: 'N', match: 'all', conditions: [{ field: 'text', op: 'is', value: 'x' }] };
    expect((await h.call('testRule', { body: { rule: { name: 'N' } } })).status).toBe(400);
    for (const days of [0, 31, 1.5, '7']) {
      expect((await h.call('testRule', { body: { rule, days } })).status).toBe(400);
    }
  });
});

describe('push', () => {
  it('gives the VAPID public key: the same one every time, the private one never', async () => {
    const { publicKey } = await h.ok<PushKeyResponse>('getPushKey');
    // An uncompressed P-256 point: 65 bytes starting with 0x04.
    const bytes = Buffer.from(publicKey, 'base64url');
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
    expect(await h.ok('getPushKey')).toEqual({ publicKey });
    expect(JSON.stringify(h.table.dump())).not.toContain('privateKey');
  });

  it('stores a subscription once, forgets it on request', async () => {
    expect((await h.call('subscribePush', { body: PHONE })).status).toBe(204);
    const writes = h.table.writes;
    expect((await h.call('subscribePush', { body: PHONE })).status).toBe(204);
    expect(h.table.writes).toBe(writes);
    expect((await h.ok<StatusResponse>('status')).pushSubscriptions).toBe(1);

    await h.subscribe({ ...PHONE, endpoint: 'https://push.example.com/send/other' });
    expect((await h.ok<StatusResponse>('status')).pushSubscriptions).toBe(2);

    expect((await h.call('unsubscribePush', { body: { endpoint: PHONE.endpoint } })).status).toBe(
      204,
    );
    expect((await h.ok<StatusResponse>('status')).pushSubscriptions).toBe(1);
  });

  it('answers 400 for a subscription that is not one', async () => {
    for (const body of [
      {},
      { ...PHONE, endpoint: 'http://push.example.com/x' },
      { ...PHONE, endpoint: 'nope' },
      { endpoint: PHONE.endpoint, keys: { p256dh: 'x' } },
    ]) {
      expect((await h.call('subscribePush', { body })).status).toBe(400);
    }
    expect((await h.call('unsubscribePush', { body: {} })).status).toBe(400);
  });

  it('sends a test push to that subscription only', async () => {
    await h.subscribe();
    await h.subscribe({ ...PHONE, endpoint: 'https://push.example.com/send/other' });
    expect((await h.call('testPush', { body: { endpoint: PHONE.endpoint } })).status).toBe(204);
    expect(h.push.sent).toEqual([
      {
        target: PHONE,
        payload: {
          kind: 'test',
          title: 'SocialTrap',
          body: expect.any(String) as string,
          unseenPassed: 0,
        },
      },
    ]);
    expect(
      (await h.call('testPush', { body: { endpoint: 'https://push.example.com/unknown' } })).status,
    ).toBe(404);
  });

  it('answers 404 for a test push to a subscription the push service says is gone, and forgets it', async () => {
    await h.subscribe();
    h.push.outcomes.set(PHONE.endpoint, 'gone');
    expect((await h.call('testPush', { body: { endpoint: PHONE.endpoint } })).status).toBe(404);
    expect((await h.ok<StatusResponse>('status')).pushSubscriptions).toBe(0);
  });
});

describe('status', () => {
  it('is empty before anything happened', async () => {
    h = new Harness();
    await h.signIn();
    expect(await h.ok('status')).toEqual({
      now: h.time,
      relay: { paired: false, online: false },
      connections: [],
      unseenPassed: 0,
      pushSubscriptions: 0,
    });
  });
});
