import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { INGEST_LIMITS, type CommandType, type ConnectionReport } from '@socialtrap/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { envelopeBytes, toEnvelope } from './envelope.js';
import { dataPaths, Relay } from './relay.js';
import { SettingsStore } from './settings.js';
import type { RawItem, Source, SourceContext } from './source.js';
import { createSources, type Environment } from './sources/index.js';
import { TEST_SOURCE, TestSource } from './sources/test-source.js';
import { FakeBackend } from './testing/fake-backend.js';
import { MemoryLogger, temporaryDirectory, TestClock, until } from './testing/helpers.js';

/** A source the test emits through by hand. */
class HandSource implements Source {
  readonly name = 'hand';
  readonly commands: readonly CommandType[] = ['mail.link'];
  context: SourceContext | undefined;
  state: ConnectionReport['state'] = 'connecting';
  stopped = false;

  start(context: SourceContext): Promise<void> {
    this.context = context;
    return Promise.resolve();
  }
  stop(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }
  connections(): ConnectionReport[] {
    return [{ source: 'email', account: 'owner@example.com', state: this.state, since: 1 }];
  }
  handleCommand(): Promise<Record<string, never>> {
    this.state = 'connected';
    this.context?.statusChanged();
    return Promise.resolve({});
  }
  emit(id: string | undefined, raw: unknown = { subject: 'made-up subject' }): Promise<void> {
    if (this.context === undefined) throw new Error('not started');
    const item: RawItem = { source: 'email', account: 'owner@example.com', raw };
    if (id !== undefined) item.id = id;
    return this.context.emit(item);
  }
}

describe('the relay, end to end against a fake endpoint', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let backend: FakeBackend;
  let clock: TestClock;
  let log: MemoryLogger;
  let relay: Relay | undefined;

  const start = async (sources: Source[]): Promise<Relay> => {
    relay = await Relay.create({ dataDir: dir, sources, clock, log });
    await relay.start();
    return relay;
  };

  beforeEach(async () => {
    ({ dir, cleanup } = await temporaryDirectory());
    backend = await FakeBackend.start();
    await new SettingsStore(dataPaths(dir).settings).write(backend.credentials);
    clock = new TestClock();
    log = new MemoryLogger();
  });
  afterEach(async () => {
    await relay?.stop();
    relay = undefined;
    await backend.stop();
    await cleanup();
  });

  it('wraps what a source emits in the envelope and forwards it in order', async () => {
    const source = new HandSource();
    await start([source]);
    await source.emit('uid-1', { subject: 'made-up first' });
    await source.emit('uid-2', { subject: 'made-up second' });
    await until(() => backend.stored.length === 2);

    expect(backend.stored).toEqual([
      {
        id: 'email:owner@example.com:uid-1',
        source: 'email',
        account: 'owner@example.com',
        receivedAt: clock.time,
        raw: { subject: 'made-up first' },
      },
      {
        id: 'email:owner@example.com:uid-2',
        source: 'email',
        account: 'owner@example.com',
        receivedAt: clock.time,
        raw: { subject: 'made-up second' },
      },
    ]);
  });

  it('has an item on disk before emit resolves', async () => {
    backend.fail = () => 503;
    const source = new HandSource();
    await start([source]);
    await source.emit('uid-1');
    expect(await readdir(dataPaths(dir).queue)).toEqual(['0000000000000001.json']);
  });

  it('drops nothing while the endpoint is away, across a restart', async () => {
    backend.fail = () => 503;
    const first = new HandSource();
    const running = await start([first]);
    for (const id of ['uid-1', 'uid-2', 'uid-3']) await first.emit(id);
    await until(() => backend.requestsTo('/relay/envelopes').length > 0);
    expect(running.queued).toBe(3);
    await running.stop();
    expect(first.stopped).toBe(true);

    // The Pi restarts; later the endpoint is back.
    const second = new HandSource();
    const again = await start([second]);
    expect(again.queued).toBe(3);
    await second.emit('uid-4');
    backend.fail = () => undefined;
    await until(() => backend.stored.length === 4);

    expect(backend.storedIds).toEqual(
      ['uid-1', 'uid-2', 'uid-3', 'uid-4'].map((id) => `email:owner@example.com:${id}`),
    );
    await until(() => again.queued === 0);
  });

  it('reports the queue length and the connections in its heartbeat', async () => {
    backend.fail = (request) => (request.path === '/relay/envelopes' ? 503 : undefined);
    const source = new HandSource();
    await start([source]);
    await source.emit('uid-1');
    await until(() => backend.heartbeats.some((beat) => beat.queued === 1));
    const beat = backend.heartbeats.find((candidate) => candidate.queued === 1);
    expect(beat?.startedAt).toBe(clock.time);
    expect(beat?.connections).toEqual([
      {
        source: 'email',
        account: 'owner@example.com',
        state: 'connecting',
        since: 1,
        lastItemAt: clock.time,
      },
    ]);
  });

  it('carries out a command from a heartbeat and reports the new state', async () => {
    const source = new HandSource();
    backend.pending = [
      {
        id: 'c-1',
        type: 'mail.link',
        payload: {
          address: 'owner@example.com',
          host: 'imap.example.com',
          port: 993,
          username: 'owner@example.com',
          password: 'made-up-app-password',
        },
        createdAt: clock.time,
      },
    ];
    await start([source]);
    await until(() => backend.results.has('c-1'));
    expect(backend.results.get('c-1')).toEqual([{ ok: true, result: {} }]);
    await until(() => backend.heartbeats.at(-1)?.connections[0]?.state === 'connected');
  });

  it('sets an item aside that is larger than ingest accepts, and goes on', async () => {
    const source = new HandSource();
    await start([source]);
    await source.emit('uid-big', { text: 'x'.repeat(INGEST_LIMITS.envelopeBytes) });
    await source.emit('uid-2');
    await until(() => backend.stored.length === 1);

    expect(backend.storedIds).toEqual(['email:owner@example.com:uid-2']);
    expect(await readdir(dataPaths(dir).rejected)).toHaveLength(2);
    expect(log.lines.join('\n')).toContain('more than ingest accepts');
  });

  it('gives each source a directory of its own for its session', async () => {
    const source = new HandSource();
    await start([source]);
    expect(source.context?.sessionDir).toBe(join(dataPaths(dir).sessions, 'hand'));
    expect((await stat(join(dataPaths(dir).sessions, 'hand'))).isDirectory()).toBe(true);
  });

  it('fetches the linked accounts for a source, trying again until the backend answers', async () => {
    backend.mailAccounts = [
      {
        address: 'owner@example.com',
        host: 'imap.example.com',
        port: 993,
        username: 'owner@example.com',
        password: 'made-up-app-password',
      },
    ];
    let failures = 2;
    backend.fail = (request) =>
      request.path === '/relay/accounts' && failures-- > 0 ? 503 : undefined;
    const source = new HandSource();
    await start([source]);
    expect(await source.context?.fetchAccounts()).toEqual({ mail: backend.mailAccounts });
    const requests = backend.requestsTo('/relay/accounts');
    expect(requests).toHaveLength(3);
    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.authorization).toBe(`Bearer ${backend.secret}`);
  });

  it('keeps running when one source does not start', async () => {
    const broken = new HandSource();
    broken.start = () => Promise.reject(new Error('made-up failure'));
    const fine = new TestSource({ intervalSeconds: 60 });
    await start([broken, fine]);
    await until(() => backend.stored.length > 0);
    expect(log.lines.join('\n')).toContain('source hand did not start: made-up failure');
  });

  it('keeps everything and sends nothing before it is paired', async () => {
    await new SettingsStore(dataPaths(dir).settings).write({});
    const source = new HandSource();
    const running = await start([source]);
    await source.emit('uid-1');
    await until(() => log.lines.some((line) => line.includes('not paired yet')));
    expect(backend.requests).toEqual([]);
    expect(running.queued).toBe(1);

    // Pairing from a second terminal is picked up without a restart.
    await new SettingsStore(dataPaths(dir).settings).write(backend.credentials);
    await until(() => backend.stored.length === 1);
    await until(() => backend.heartbeats.length > 0);
  });

  describe('the built-in test source', () => {
    it('emits made-up items at its pace and reports one connection', async () => {
      await start([new TestSource({ intervalSeconds: 10 })]);
      await until(() => backend.stored.length >= 3);

      const [first, second] = backend.stored;
      expect(first).toEqual({
        id: `matrix:test-source:${String(clock.time)}-1`,
        source: 'matrix',
        account: 'test-source',
        receivedAt: clock.time,
        raw: { kind: 'socialtrap.test', number: 1, text: 'Made-up test item 1' },
      });
      expect(second?.raw).toMatchObject({ number: 2 });
      expect(clock.sleeps).toContain(10_000);
      await until(() => (backend.heartbeats.at(-1)?.connections.length ?? 0) > 0);
      expect(backend.heartbeats.at(-1)?.connections[0]).toMatchObject({
        ...TEST_SOURCE,
        state: 'connected',
      });
    });

    it('is off unless SOCIALTRAP_TEST_SOURCE_SECONDS is set', () => {
      // The mail source (step 6) is always in the list; this is about the test source.
      const testSources = (env: Environment): Source[] =>
        createSources(env).filter((source) => source instanceof TestSource);
      expect(testSources({})).toEqual([]);
      expect(testSources({ SOCIALTRAP_TEST_SOURCE_SECONDS: 'yes' })).toEqual([]);
      expect(testSources({ SOCIALTRAP_TEST_SOURCE_SECONDS: '0' })).toEqual([]);
      expect(testSources({ SOCIALTRAP_TEST_SOURCE_SECONDS: '5' })).toHaveLength(1);
    });
  });
});

describe('the envelope', () => {
  const item: RawItem = { source: 'whatsapp', account: '+15550123456', raw: { text: 'made up' } };

  it("builds the id from the source's own identifier", () => {
    expect(toEnvelope({ ...item, id: '3EB0C431C26A1916E07A' }, 1765300000)).toEqual({
      id: 'whatsapp:+15550123456:3EB0C431C26A1916E07A',
      source: 'whatsapp',
      account: '+15550123456',
      receivedAt: 1765300000,
      raw: { text: 'made up' },
    });
  });

  it('gives the same item the same id every time', () => {
    const one = toEnvelope({ ...item, id: 'abc' }, 1);
    const two = toEnvelope({ ...item, id: 'abc' }, 2);
    expect(one.id).toBe(two.id);
  });

  it('gives an item without an identifier a UUID', () => {
    const one = toEnvelope(item, 1);
    const two = toEnvelope(item, 1);
    expect(one.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(one.id).not.toBe(two.id);
  });

  it('keeps a long identifier within 200 characters, and stable', () => {
    const long = { ...item, id: 'm'.repeat(300) };
    const one = toEnvelope(long, 1);
    expect(one.id.length).toBeLessThanOrEqual(200);
    expect(one.id).toBe(toEnvelope(long, 2).id);
    expect(one.id).not.toBe(toEnvelope({ ...item, id: 'n'.repeat(300) }, 1).id);
  });

  it("uses the source's own time of receipt when it gives one", () => {
    expect(toEnvelope({ ...item, receivedAt: 1765200000 }, 1765300000).receivedAt).toBe(1765200000);
  });

  it('measures an envelope as UTF-8 JSON, like ingest', () => {
    const envelope = toEnvelope({ ...item, id: 'a', raw: 'é🙂' }, 1);
    expect(envelopeBytes(envelope)).toBe(Buffer.byteLength(JSON.stringify(envelope), 'utf8'));
    expect(envelopeBytes(envelope)).toBeGreaterThan(JSON.stringify(envelope).length);
  });
});
