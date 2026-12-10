import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from './api-client.js';
import { Forwarder } from './forwarder.js';
import { CredentialGate } from './pairing.js';
import { DiskQueue } from './queue.js';
import { SettingsStore } from './settings.js';
import { FakeBackend } from './testing/fake-backend.js';
import { envelope, MemoryLogger, temporaryDirectory, TestClock, until } from './testing/helpers.js';

describe('the forwarder, against a fake endpoint', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let backend: FakeBackend;
  let store: SettingsStore;
  let clock: TestClock;
  let log: MemoryLogger;
  let queue: DiskQueue;
  let forwarder: Forwarder;
  let stop: AbortController;

  const openQueue = (): Promise<DiskQueue> =>
    DiskQueue.open(join(dir, 'queue'), join(dir, 'rejected'));

  /** A forwarder as after a (re)start of the relay: new objects over the same disk. */
  const startOver = async (): Promise<void> => {
    clock = new TestClock();
    log = new MemoryLogger();
    queue = await openQueue();
    const gate = new CredentialGate({ store, clock, log });
    forwarder = new Forwarder({ queue, api: new ApiClient(), gate, clock, log });
  };

  const pushAll = async (ids: string[]): Promise<void> => {
    for (const id of ids) await queue.push(envelope(id));
  };
  const names = (count: number, prefix = 'item'): string[] =>
    Array.from({ length: count }, (_, index) => `${prefix}-${String(index + 1)}`);

  beforeEach(async () => {
    ({ dir, cleanup } = await temporaryDirectory());
    backend = await FakeBackend.start();
    store = new SettingsStore(join(dir, 'settings.json'));
    await store.write(backend.credentials);
    stop = new AbortController();
    await startOver();
  });
  afterEach(async () => {
    stop.abort();
    await backend.stop();
    await cleanup();
  });

  it('POSTs the envelopes to ingest with the relay secret as bearer token', async () => {
    await pushAll(['a', 'b']);
    expect(await forwarder.flushOnce()).toBe('sent');

    const [request] = backend.requests;
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/relay/envelopes');
    expect(request?.authorization).toBe(`Bearer ${backend.secret}`);
    expect(request?.body).toEqual({ envelopes: [envelope('a'), envelope('b')] });
    expect(queue.size).toBe(0);
    expect(await forwarder.flushOnce()).toBe('empty');
  });

  it('sends everything in order, at most 25 envelopes per request', async () => {
    const ids = names(60);
    await pushAll(ids);
    void forwarder.run(stop.signal);
    await until(() => queue.size === 0);

    expect(backend.storedIds).toEqual(ids);
    const sizes = backend
      .requestsTo('/relay/envelopes')
      .map((request) => (request.body as { envelopes: unknown[] }).envelopes.length);
    expect(sizes).toEqual([25, 25, 10]);
  });

  it('sends what arrives while it is running', async () => {
    void forwarder.run(stop.signal);
    await pushAll(['a']);
    await until(() => backend.stored.length === 1);
    await pushAll(['b', 'c']);
    await until(() => backend.stored.length === 3);
    expect(backend.storedIds).toEqual(['a', 'b', 'c']);
  });

  it('forgets an envelope ingest already had', async () => {
    await pushAll(['a']);
    await forwarder.flushOnce();
    await pushAll(['a', 'b']);
    expect(await forwarder.flushOnce()).toBe('sent');
    expect(queue.size).toBe(0);
    expect(backend.storedIds).toEqual(['a', 'b']);
  });

  it('moves a rejected envelope to the rejected folder and does not send it again', async () => {
    backend.rejectIds.add('b');
    await pushAll(['a', 'b', 'c']);
    expect(await forwarder.flushOnce()).toBe('sent');

    expect(backend.storedIds).toEqual(['a', 'c']);
    expect(queue.size).toBe(0);
    expect(await queue.rejectedCount()).toBe(1);
    expect(await forwarder.flushOnce()).toBe('empty');
    expect(backend.requestsTo('/relay/envelopes')).toHaveLength(1);
    expect(log.lines.join('\n')).toContain('rejected envelope b');
  });

  describe('when the endpoint cannot be reached', () => {
    it.each([
      ['answers 503', 503 as const],
      ['answers 429', 429 as const],
      ['drops the connection', 'drop' as const],
    ])('keeps everything when the endpoint %s', async (_, failure) => {
      backend.fail = () => failure;
      await pushAll(['a', 'b', 'c']);
      expect(await forwarder.flushOnce()).toBe('retry');
      expect(queue.size).toBe(3);
      expect(backend.stored).toEqual([]);
    });

    it('keeps everything when nothing listens at the address at all', async () => {
      await backend.stop();
      await pushAll(['a', 'b']);
      expect(await forwarder.flushOnce()).toBe('retry');
      expect(queue.size).toBe(2);
      backend = await FakeBackend.start();
    });

    it('tries again after 1 s, doubling, and sends in order when it is back', async () => {
      let failures = 4;
      backend.fail = (request) =>
        request.path === '/relay/envelopes' && failures-- > 0 ? 503 : undefined;
      const ids = names(30);
      await pushAll(ids);
      void forwarder.run(stop.signal);
      await until(() => queue.size === 0);

      expect(clock.sleeps).toEqual([1000, 2000, 4000, 8000]);
      expect(backend.storedIds).toEqual(ids);
      // The same envelopes were sent again, not later ones first.
      const firstIds = backend
        .requestsTo('/relay/envelopes')
        .map((request) => (request.body as { envelopes: { id: string }[] }).envelopes[0]?.id);
      expect(firstIds).toEqual(['item-1', 'item-1', 'item-1', 'item-1', 'item-1', 'item-26']);
    });

    it('never waits longer than 5 minutes, and starts at 1 s again after a success', async () => {
      let failures = 12;
      backend.fail = () => (failures-- > 0 ? 503 : undefined);
      await pushAll(['a']);
      void forwarder.run(stop.signal);
      await until(() => queue.size === 0);
      expect(Math.max(...clock.sleeps)).toBe(300_000);
      expect(clock.sleeps.slice(-3)).toEqual([300_000, 300_000, 300_000]);

      clock.sleeps.length = 0;
      failures = 1;
      await pushAll(['b']);
      await until(() => queue.size === 0);
      expect(clock.sleeps).toEqual([1000]);
    });

    it('sends what was queued before a restart, then what came after, in order', async () => {
      backend.fail = () => 503;
      await pushAll(['a', 'b', 'c']);
      expect(await forwarder.flushOnce()).toBe('retry');

      // The relay stops and starts; the endpoint is back.
      await startOver();
      expect(queue.size).toBe(3);
      backend.fail = () => undefined;
      await pushAll(['d']);
      void forwarder.run(stop.signal);
      await until(() => queue.size === 0);

      expect(backend.storedIds).toEqual(['a', 'b', 'c', 'd']);
    });

    it('does not store twice what was stored when the answer got lost', async () => {
      await pushAll(['a', 'b']);
      await forwarder.flushOnce();
      // As if the relay had died before it removed them: they are queued again.
      await pushAll(['a', 'b', 'c']);
      await forwarder.flushOnce();
      expect(backend.storedIds).toEqual(['a', 'b', 'c']);
      expect(queue.size).toBe(0);
    });
  });

  describe('when the backend refuses the secret (401)', () => {
    it('stops sending, keeps the queue and says the relay must be paired again', async () => {
      await store.write({ apiUrl: backend.url, secret: 'a-secret-that-was-replaced' });
      await startOver();
      await pushAll(['a', 'b']);
      expect(await forwarder.flushOnce()).toBe('unauthorized');

      expect(queue.size).toBe(2);
      void forwarder.run(stop.signal);
      await until(() => log.lines.some((line) => line.includes('paired again')));
      const sent = backend.requestsTo('/relay/envelopes').length;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(backend.requestsTo('/relay/envelopes')).toHaveLength(sent);
      expect(sent).toBe(1);
      expect(queue.size).toBe(2);
    });

    it('sends the queue once the relay has been paired again', async () => {
      await store.write({ apiUrl: backend.url, secret: 'a-secret-that-was-replaced' });
      await startOver();
      await pushAll(['a', 'b']);
      void forwarder.run(stop.signal);
      await until(() => log.lines.some((line) => line.includes('paired again')));

      await store.write(backend.credentials);
      await until(() => queue.size === 0);
      expect(backend.storedIds).toEqual(['a', 'b']);
    });
  });

  describe('when a whole request is refused (400)', () => {
    it('sends the envelopes one per request and sets aside the one at fault', async () => {
      backend.poisonIds.add('c');
      await pushAll(['a', 'b', 'c', 'd']);
      expect(await forwarder.flushOnce()).toBe('sent');

      expect(backend.storedIds).toEqual(['a', 'b', 'd']);
      expect(queue.size).toBe(0);
      expect(await readdir(join(dir, 'rejected'))).toEqual([
        '0000000000000003.json',
        '0000000000000003.problem.txt',
      ]);
      const sizes = backend
        .requestsTo('/relay/envelopes')
        .map((request) => (request.body as { envelopes: unknown[] }).envelopes.length);
      expect(sizes).toEqual([4, 1, 1, 1, 1]);
    });

    it('keeps the rest queued when the endpoint goes away halfway', async () => {
      backend.poisonIds.add('b');
      let requests = 0;
      backend.fail = () => (++requests > 2 ? 503 : undefined);
      await pushAll(['a', 'b', 'c']);
      expect(await forwarder.flushOnce()).toBe('retry');
      expect(backend.storedIds).toEqual(['a']);
      expect(queue.size).toBe(2);
    });
  });

  it('sends again when the answer does not have one result per envelope', async () => {
    const api = new ApiClient({
      fetch: () => Promise.resolve(Response.json({ results: [{ id: 'a', status: 'accepted' }] })),
    });
    const gate = new CredentialGate({ store, clock, log });
    forwarder = new Forwarder({ queue, api, gate, clock, log });
    await pushAll(['a', 'b']);
    expect(await forwarder.flushOnce()).toBe('retry');
    expect(queue.size).toBe(2);
  });

  it('stops when the relay stops', async () => {
    const running = forwarder.run(stop.signal);
    stop.abort();
    await expect(running).resolves.toBeUndefined();
  });
});
