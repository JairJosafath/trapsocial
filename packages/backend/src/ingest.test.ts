import type {
  IngestResponse,
  ListMessagesResponse,
  MessageResponse,
  PersonInput,
  StatusResponse,
} from '@socialtrap/core';
import { INGEST_LIMITS } from '@socialtrap/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { readRaw } from './messages.js';
import type { Table } from './table.js';
import { Harness, PHONE, ready } from './testing/harness.js';

const ADA: PersonInput = {
  name: 'Ada',
  identities: [{ platform: 'whatsapp', kind: 'id', value: '+1 555 0100 001' }],
};

let h: Harness;

async function results(...envelopes: unknown[]) {
  return (await h.ok<IngestResponse>('ingest', { body: { envelopes } })).results;
}

async function list(which: 'passed' | 'other') {
  return (await h.ok<ListMessagesResponse>('listMessages', { query: { list: which } })).messages;
}

beforeEach(async () => {
  h = await ready();
  await h.subscribe();
  await h.ok('createPerson', { body: ADA });
});

describe('ingest: the steps of design 5.3', () => {
  it('stores the raw payload exactly as received', async () => {
    const raw = { message: { text: 'Hello' }, extra: { nested: [1, 'two', null], ünï: 'cödé' } };
    await results(h.envelope('e-1', raw));
    expect(await readRaw(h.deps, 'e-1')).toEqual(h.envelope('e-1', raw));
  });

  it('stores a message from a listed person as passed and pushes it', async () => {
    expect(
      await results(h.envelope('e-1', { message: { text: 'Are you coming Sunday?' } })),
    ).toEqual([{ id: 'e-1', status: 'accepted' }]);

    const [message] = await list('passed');
    expect(message).toMatchObject({
      platform: 'whatsapp',
      text: 'Are you coming Sunday?',
      verdict: { pass: true, reason: 'person: Ada' },
      seen: false,
    });
    expect(await list('other')).toEqual([]);

    expect(h.push.sent).toHaveLength(1);
    expect(h.push.sent[0]?.target).toEqual(PHONE);
    expect(h.push.payloads[0]).toEqual({
      kind: 'message',
      title: 'Ada Example · WhatsApp',
      body: 'Are you coming Sunday?',
      messageKey: message?.key,
      unseenPassed: 1,
    });
  });

  it('stores a message that does not pass without pushing', async () => {
    const stranger = { sender: { id: '+15550100777', name: 'Stranger' } };
    await results(h.envelope('e-1', { message: stranger }));

    expect(await list('passed')).toEqual([]);
    const [message] = await list('other');
    expect(message?.verdict).toEqual({ pass: false, reason: 'no match' });
    expect(h.push.sent).toEqual([]);
  });

  it('filters with the rules in the owner’s order', async () => {
    const rule = (name: string) => ({
      name,
      match: 'all',
      conditions: [{ field: 'text', op: 'contains', value: 'invoice' }],
    });
    await h.ok('createRule', { body: rule('First') });
    await h.ok('createRule', { body: rule('Second') });
    const stranger = { sender: { id: '+15550100777', name: 'Stranger' }, text: 'Your INVOICE' };

    await results(h.envelope('e-1', { message: stranger }));
    expect((await list('passed'))[0]?.verdict.reason).toBe('rule: First');
  });

  it('drops what the owner sent, and what is not a message, but keeps the raw payload', async () => {
    expect(
      await results(
        h.envelope('e-1', { skip: 'fromOwner' }),
        h.envelope('e-2', { skip: 'notAMessage' }),
      ),
    ).toEqual([
      { id: 'e-1', status: 'accepted' },
      { id: 'e-2', status: 'accepted' },
    ]);
    expect(await list('passed')).toEqual([]);
    expect(await list('other')).toEqual([]);
    expect(h.push.sent).toEqual([]);
    expect(await readRaw(h.deps, 'e-1')).toBeDefined();
    expect(await readRaw(h.deps, 'e-2')).toBeDefined();
  });

  it('accepts a payload no normaliser can read, and one whose source has no normaliser', async () => {
    expect(
      await results(
        h.envelope('e-1', { broken: true }),
        h.envelope('e-2', {}, { source: 'matrix' }),
      ),
    ).toEqual([
      { id: 'e-1', status: 'accepted' },
      { id: 'e-2', status: 'accepted' },
    ]);
    expect(await readRaw(h.deps, 'e-2')).toBeDefined();
    expect(await list('other')).toEqual([]);
  });

  it('handles envelopes in the order they were sent', async () => {
    await results(
      h.envelope('e-1', { message: { text: 'one' } }),
      h.envelope('e-2', { message: { text: 'two' } }),
      h.envelope('e-3', { message: { text: 'three' } }),
    );
    expect(h.push.payloads.map((p) => [p.body, p.unseenPassed])).toEqual([
      ['one', 1],
      ['two', 2],
      ['three', 3],
    ]);
  });
});

describe('ingest: idempotent', () => {
  it('changes nothing when the same envelopes are sent again', async () => {
    const batch = [
      h.envelope('e-1', { message: { text: 'one' } }),
      h.envelope('e-2', { skip: 'fromOwner' }),
      h.envelope('e-3', { message: { sender: { id: '+15550100777', name: 'Stranger' } } }),
    ];
    await results(...batch);
    const before = h.table.dump();
    const writes = h.table.writes;

    expect(await results(...batch)).toEqual([
      { id: 'e-1', status: 'duplicate' },
      { id: 'e-2', status: 'duplicate' },
      { id: 'e-3', status: 'duplicate' },
    ]);
    expect(h.table.writes).toBe(writes);
    expect(h.table.dump()).toEqual(before);
    expect(h.push.sent).toHaveLength(1);
  });

  it('stores a message once when two envelopes with different ids bring it', async () => {
    const same = { message: { id: 'WA-MESSAGE-1', text: 'one' } };
    expect(await results(h.envelope('e-1', same), h.envelope('e-2', same))).toEqual([
      { id: 'e-1', status: 'accepted' },
      { id: 'e-2', status: 'accepted' },
    ]);
    expect(await list('passed')).toHaveLength(1);
    expect(h.push.sent).toHaveLength(1);
  });

  it('keeps the first verdict and does not push again for a message seen meanwhile', async () => {
    const same = { message: { id: 'WA-MESSAGE-1' } };
    await results(h.envelope('e-1', same));
    const [message] = await list('passed');
    await h.ok('markSeen', { body: { keys: [message?.key] } });
    await h.ok('deletePerson', {
      params: { id: (await h.ok<{ people: { id: string }[] }>('listPeople')).people[0]?.id ?? '' },
    });

    await results(h.envelope('e-2', same));
    expect((await list('passed'))[0]).toMatchObject({ seen: true, verdict: { pass: true } });
    expect(h.push.sent).toHaveLength(1);
    expect((await h.ok<StatusResponse>('status')).unseenPassed).toBe(0);
  });

  it('finishes an envelope whose handling was cut off, and pushes once', async () => {
    // The table fails once, at the moment the message is written: the raw
    // payload is stored, the message is not.
    const real = h.table.put.bind(h.table);
    let failures = 1;
    const put: Table['put'] = (item, options) => {
      if (item.pk.startsWith('MSG#') && failures-- > 0) {
        return Promise.reject(new Error('table unavailable'));
      }
      return real(item, options);
    };
    h.table.put = put;

    const envelope = h.envelope('e-1', { message: { text: 'one' } });
    expect((await h.ingest(envelope)).status).toBe(500);
    expect(await list('passed')).toEqual([]);
    expect(h.push.sent).toEqual([]);

    // The relay sends it again, as the contract tells it to after a 500.
    expect(await results(envelope)).toEqual([{ id: 'e-1', status: 'accepted' }]);
    expect(await list('passed')).toHaveLength(1);
    expect(h.push.sent).toHaveLength(1);

    expect(await results(envelope)).toEqual([{ id: 'e-1', status: 'duplicate' }]);
    expect(h.push.sent).toHaveLength(1);
  });

  it('stores the message even when the push service refuses the push', async () => {
    h.push.outcomes.set(PHONE.endpoint, 'failed');
    expect(await results(h.envelope('e-1'))).toEqual([{ id: 'e-1', status: 'accepted' }]);
    expect(await list('passed')).toHaveLength(1);
  });

  it('forgets a subscription the push service says is gone', async () => {
    h.push.outcomes.set(PHONE.endpoint, 'gone');
    await results(h.envelope('e-1'));
    expect((await h.ok<StatusResponse>('status')).pushSubscriptions).toBe(0);
  });
});

describe('ingest: groups', () => {
  const inGroup = (text: string, name?: string) => ({
    message: {
      text,
      chat: { type: 'group' as const, id: '120363000000000001@g.us', ...(name ? { name } : {}) },
    },
  });

  it('adds an unknown group, not allowed, and does not pass its messages', async () => {
    await results(h.envelope('e-1', inGroup('hi', 'Family')));
    expect(await h.ok('listGroups')).toEqual({
      groups: [
        { platform: 'whatsapp', id: '120363000000000001@g.us', name: 'Family', allowed: false },
      ],
    });
    // From a listed person, and still no pass: the group decides.
    expect((await list('other'))[0]?.verdict).toEqual({ pass: false, reason: 'group not allowed' });
  });

  it('passes every message of an allowed group and keeps the group’s name up to date', async () => {
    await results(h.envelope('e-1', inGroup('hi', 'Family')));
    await h.ok('updateGroup', {
      params: { platform: 'whatsapp', id: '120363000000000001@g.us' },
      body: { allowed: true },
    });

    await results(h.envelope('e-2', inGroup('dinner?', 'The Family')));
    expect((await list('passed'))[0]?.verdict).toEqual({ pass: true, reason: 'group: The Family' });
    expect(h.push.payloads[0]?.title).toBe('Ada Example in The Family · WhatsApp');
    expect(await h.ok('listGroups')).toMatchObject({
      groups: [{ name: 'The Family', allowed: true }],
    });
  });

  it('decides the second message of a new group in the same request by the stored group', async () => {
    await results(h.envelope('e-1', inGroup('one', 'Family')), h.envelope('e-2', inGroup('two')));
    expect(await list('other')).toHaveLength(2);
    expect(await h.ok('listGroups')).toMatchObject({ groups: [{ name: 'Family' }] });
  });
});

describe('ingest: what it refuses', () => {
  it('verifies the caller', async () => {
    const body = { envelopes: [h.envelope('e-1')] };
    expect((await h.call('ingest', { body, as: 'nobody' })).status).toBe(401);
    expect((await h.call('ingest', { body, as: 'not-the-secret' })).status).toBe(401);
    // The owner's session token is not the relay's secret.
    expect((await h.call('ingest', { body, as: 'owner' })).status).toBe(401);
    expect(h.table.dump().some((item) => item.pk.startsWith('RAW#'))).toBe(false);
  });

  it('rejects an envelope that is not valid and still handles its neighbours', async () => {
    expect(
      await results(
        h.envelope('e-1'),
        { id: 'e-2', source: 'whatsapp' },
        { source: 'telegram', account: 'x', receivedAt: 1, raw: {} },
        h.envelope('e-4', {}, { source: 'instagram' }),
        h.envelope('e-5'),
      ),
    ).toEqual([
      { id: 'e-1', status: 'accepted' },
      { id: 'e-2', status: 'rejected', problem: expect.stringContaining('account') as string },
      { id: '2', status: 'rejected', problem: expect.stringContaining('source') as string },
      { id: 'e-4', status: 'rejected', problem: expect.stringContaining('relay') as string },
      { id: 'e-5', status: 'accepted' },
    ]);
  });

  it('rejects an envelope over the size limit', async () => {
    const big = h.envelope('e-1', { message: { text: 'x'.repeat(INGEST_LIMITS.envelopeBytes) } });
    expect(await results(big)).toEqual([
      { id: 'e-1', status: 'rejected', problem: expect.stringContaining('larger') as string },
    ]);
    expect(await readRaw(h.deps, 'e-1')).toBeUndefined();
  });

  it('answers 400 for more than 25 envelopes, a body that is not JSON, or no list', async () => {
    const many = Array.from({ length: INGEST_LIMITS.envelopes + 1 }, (_, i) =>
      h.envelope(`e-${String(i)}`),
    );
    expect((await h.ingest(...many)).status).toBe(400);
    expect((await h.call('ingest', { body: { envelopes: 'no' } })).status).toBe(400);
    const notJson = await h.call('ingest', { body: undefined });
    expect(notJson.status).toBe(400);
    expect(h.table.dump().some((item) => item.pk.startsWith('RAW#'))).toBe(false);
  });

  it('accepts exactly 25 envelopes', async () => {
    const batch = Array.from({ length: INGEST_LIMITS.envelopes }, (_, i) =>
      h.envelope(`e-${String(i)}`, { skip: 'notAMessage' }),
    );
    expect(await results(...batch)).toHaveLength(25);
  });
});

describe('ingest: what the app then sees', () => {
  it('returns the whole text for one message and a cut text in lists', async () => {
    const text = 'long '.repeat(200);
    await results(h.envelope('e-1', { message: { text } }));
    const [item] = await list('passed');
    expect(item?.text).toHaveLength(300);
    expect(item?.textTruncated).toBe(true);

    const { message } = await h.ok<MessageResponse>('getMessage', {
      params: { key: item?.key ?? '' },
    });
    expect(message.text).toBe(text);
  });
});
