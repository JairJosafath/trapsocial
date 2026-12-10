import { join } from 'node:path';
import type { CommandType, ConnectionReport, RelayCommand, UnixSeconds } from '@socialtrap/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from './api-client.js';
import { CommandRunner } from './commands.js';
import { Heartbeat } from './heartbeat.js';
import { CredentialGate } from './pairing.js';
import { SettingsStore } from './settings.js';
import { CommandFailure, type ResultOf, type Source } from './source.js';
import { FakeBackend } from './testing/fake-backend.js';
import { MemoryLogger, temporaryDirectory, TestClock, until } from './testing/helpers.js';
import { RELAY_VERSION } from './version.js';

/** A source whose connections and command answers the test decides. */
class ScriptedSource implements Source {
  readonly name: string;
  readonly commands: readonly CommandType[];
  reports: ConnectionReport[] = [];
  readonly handled: RelayCommand[] = [];
  answer: (command: RelayCommand) => Promise<ResultOf<CommandType>> = () => Promise.resolve({});

  constructor(name: string, commands: readonly CommandType[]) {
    this.name = name;
    this.commands = commands;
  }
  start(): Promise<void> {
    return Promise.resolve();
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  connections(): ConnectionReport[] {
    return this.reports;
  }
  handleCommand(command: RelayCommand): Promise<ResultOf<CommandType>> {
    this.handled.push(command);
    return this.answer(command);
  }
}

const pairCommand = (id: string): RelayCommand => ({
  id,
  type: 'whatsapp.pair',
  payload: { phoneNumber: '+15550123456' },
  createdAt: 1765300000,
});
const linkCommand = (id: string): RelayCommand => ({
  id,
  type: 'mail.link',
  payload: {
    address: 'owner@example.com',
    host: 'imap.example.com',
    port: 993,
    username: 'owner@example.com',
    password: 'made-up-app-password',
  },
  createdAt: 1765300000,
});

describe('heartbeat and the command loop, against a fake endpoint', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let backend: FakeBackend;
  let store: SettingsStore;
  let clock: TestClock;
  let log: MemoryLogger;
  let gate: CredentialGate;
  let whatsapp: ScriptedSource;
  let mail: ScriptedSource;
  let commands: CommandRunner;
  let heartbeat: Heartbeat;
  let queued: number;
  let lastItems: Map<string, UnixSeconds>;
  let stop: AbortController;

  beforeEach(async () => {
    ({ dir, cleanup } = await temporaryDirectory());
    backend = await FakeBackend.start();
    store = new SettingsStore(join(dir, 'settings.json'));
    await store.write(backend.credentials);
    clock = new TestClock();
    log = new MemoryLogger();
    gate = new CredentialGate({ store, clock, log });
    whatsapp = new ScriptedSource('whatsapp', ['whatsapp.pair', 'whatsapp.unlink']);
    mail = new ScriptedSource('mail', ['mail.link', 'mail.unlink']);
    const sources = [whatsapp, mail];
    const api = new ApiClient();
    commands = new CommandRunner({ sources, api, gate, clock, log });
    queued = 0;
    lastItems = new Map();
    heartbeat = new Heartbeat({
      sources,
      commands,
      api,
      gate,
      clock,
      log,
      startedAt: 1765290000,
      queued: () => queued,
      lastItemAt: (source, account) => lastItems.get(`${source} ${account}`),
    });
    stop = new AbortController();
  });
  afterEach(async () => {
    stop.abort();
    await commands.idle();
    await backend.stop();
    await cleanup();
  });

  describe('the heartbeat', () => {
    it('reports version, start time, queue length and every connection', async () => {
      queued = 7;
      whatsapp.reports = [
        {
          source: 'whatsapp',
          account: '+15550123456',
          state: 'connected',
          since: 1765290012,
          lastItemAt: 1765299990,
        },
      ];
      mail.reports = [
        {
          source: 'email',
          account: 'owner@example.com',
          state: 'failed',
          since: 1765295000,
          error: { code: 'authFailed', message: 'The mail server refused the password.' },
        },
      ];
      await heartbeat.beatOnce();

      const [request] = backend.requests;
      expect(request?.method).toBe('POST');
      expect(request?.path).toBe('/relay/heartbeat');
      expect(request?.authorization).toBe(`Bearer ${backend.secret}`);
      expect(request?.body).toEqual({
        version: RELAY_VERSION,
        startedAt: 1765290000,
        queued: 7,
        connections: [...whatsapp.reports, ...mail.reports],
      });
    });

    it('fills in when a connection last delivered, if the source does not say', async () => {
      lastItems.set('email owner@example.com', 1765299000);
      mail.reports = [
        { source: 'email', account: 'owner@example.com', state: 'connected', since: 1765290000 },
        { source: 'email', account: 'other@example.com', state: 'connecting', since: 1765290000 },
      ];
      await heartbeat.beatOnce();
      expect(backend.heartbeats[0]?.connections).toEqual([
        { ...mail.reports[0], lastItemAt: 1765299000 },
        mail.reports[1],
      ]);
    });

    it('still reports when one source cannot say how it is doing', async () => {
      whatsapp.connections = () => {
        throw new Error('made-up failure');
      };
      mail.reports = [
        { source: 'email', account: 'owner@example.com', state: 'connected', since: 1 },
      ];
      await heartbeat.beatOnce();
      expect(backend.heartbeats[0]?.connections).toEqual(mail.reports);
    });

    it.each([
      [30, 30],
      [3, 3],
      [0, 1],
      [-5, 1],
      [100000, 300],
    ])('obeys nextInSeconds %d as %d seconds', async (asked, obeyed) => {
      backend.nextInSeconds = asked;
      expect(await heartbeat.beatOnce()).toBe(obeyed);
    });

    it('tries again after 30 seconds when a heartbeat fails', async () => {
      backend.fail = () => 503;
      expect(await heartbeat.beatOnce()).toBe(30);
      backend.fail = () => 'drop';
      expect(await heartbeat.beatOnce()).toBe(30);
    });

    it('keeps beating at the pace the backend asks for', async () => {
      backend.nextInSeconds = 3;
      void heartbeat.run(stop.signal);
      await until(() => backend.heartbeats.length >= 3);
      expect(clock.sleeps.slice(0, 2)).toEqual([3000, 3000]);
    });

    it('beats at once when a connection changes state', async () => {
      // A clock whose waits only end when the relay stops.
      clock.sleep = (ms, signal) => {
        clock.sleeps.push(ms);
        return new Promise((resolve) =>
          signal?.addEventListener('abort', () => {
            resolve();
          }),
        );
      };
      void heartbeat.run(stop.signal);
      await until(() => backend.heartbeats.length === 1);

      whatsapp.reports = [
        { source: 'whatsapp', account: '+15550123456', state: 'connected', since: 1765300000 },
      ];
      heartbeat.now();
      await until(() => backend.heartbeats.length === 2);
      expect(backend.heartbeats[1]?.connections).toEqual(whatsapp.reports);
    });

    it('stops beating when the backend refuses the secret, until it is paired again', async () => {
      await store.write({ apiUrl: backend.url, secret: 'a-secret-that-was-replaced' });
      void heartbeat.run(stop.signal);
      await until(() => log.lines.some((line) => line.includes('paired again')));
      expect(backend.requestsTo('/relay/heartbeat')).toHaveLength(1);
      expect(backend.heartbeats).toHaveLength(0);

      await store.write(backend.credentials);
      await until(() => backend.heartbeats.length > 0);
    });
  });

  describe('commands', () => {
    it('gives a command to the source that knows its type and reports the result', async () => {
      whatsapp.answer = () => Promise.resolve({ pairingCode: 'ABCD-1234' });
      backend.pending = [pairCommand('c-1')];
      await heartbeat.beatOnce();
      await commands.idle();

      expect(whatsapp.handled).toEqual([pairCommand('c-1')]);
      expect(mail.handled).toEqual([]);
      expect(backend.results.get('c-1')).toEqual([
        { ok: true, result: { pairingCode: 'ABCD-1234' } },
      ]);
      const result = backend.requestsTo('/relay/commands/c-1/result')[0];
      expect(result?.method).toBe('POST');
      expect(result?.authorization).toBe(`Bearer ${backend.secret}`);
    });

    it('does not run a command twice when the backend repeats it', async () => {
      let finish: (() => void) | undefined;
      mail.answer = () =>
        new Promise((resolve) => {
          finish = () => {
            resolve({});
          };
        });
      backend.pending = [linkCommand('c-1')];
      await heartbeat.beatOnce();
      await heartbeat.beatOnce();
      await heartbeat.beatOnce();
      expect(mail.handled).toHaveLength(1);
      expect(backend.results.size).toBe(0);

      finish?.();
      await commands.idle();
      expect(backend.results.get('c-1')).toEqual([{ ok: true, result: {} }]);
      await heartbeat.beatOnce();
      await commands.idle();
      expect(mail.handled).toHaveLength(1);
    });

    it('runs each of several commands once, oldest first', async () => {
      backend.pending = [linkCommand('c-1'), pairCommand('c-2'), linkCommand('c-3')];
      whatsapp.answer = () => Promise.resolve({ pairingCode: 'ABCD-1234' });
      await heartbeat.beatOnce();
      await commands.idle();
      expect(mail.handled.map((command) => command.id)).toEqual(['c-1', 'c-3']);
      expect(whatsapp.handled.map((command) => command.id)).toEqual(['c-2']);
      expect([...backend.results.keys()].sort()).toEqual(['c-1', 'c-2', 'c-3']);
    });

    it('does not hold up the heartbeat while a command is being carried out', async () => {
      let finish: (() => void) | undefined;
      mail.answer = () =>
        new Promise((resolve) => {
          finish = () => {
            resolve({});
          };
        });
      backend.pending = [linkCommand('c-1')];
      await heartbeat.beatOnce();
      await heartbeat.beatOnce();
      expect(backend.heartbeats).toHaveLength(2);
      expect(backend.results.size).toBe(0);
      finish?.();
    });

    it('answers a type no source knows with "unsupported"', async () => {
      backend.pending = [
        { id: 'c-1', type: 'whatsapp.listGroups', payload: {}, createdAt: 1765300000 },
      ];
      await heartbeat.beatOnce();
      await commands.idle();
      expect(backend.results.get('c-1')).toEqual([
        { ok: false, error: { code: 'unsupported', message: expect.any(String) as string } },
      ]);
    });

    it('answers a type that did not exist when this relay was built with "unsupported"', async () => {
      backend.pending = [
        { id: 'c-1', type: 'future.thing', payload: {}, createdAt: 1765300000 },
      ] as unknown as RelayCommand[];
      await heartbeat.beatOnce();
      await commands.idle();
      expect(backend.results.get('c-1')?.[0]).toMatchObject({
        ok: false,
        error: { code: 'unsupported' },
      });
    });

    it("reports a source's CommandFailure with its code and message", async () => {
      mail.answer = () =>
        Promise.reject(new CommandFailure('authFailed', 'The mail server refused the password.'));
      backend.pending = [linkCommand('c-1')];
      await heartbeat.beatOnce();
      await commands.idle();
      expect(backend.results.get('c-1')).toEqual([
        {
          ok: false,
          error: { code: 'authFailed', message: 'The mail server refused the password.' },
        },
      ]);
    });

    it('reports anything else a source throws as "failed"', async () => {
      mail.answer = () => Promise.reject(new Error('made-up failure'));
      backend.pending = [linkCommand('c-1')];
      await heartbeat.beatOnce();
      await commands.idle();
      expect(backend.results.get('c-1')).toEqual([
        { ok: false, error: { code: 'failed', message: 'made-up failure' } },
      ]);
    });

    it('sends a result again that was not delivered, without running the command again', async () => {
      whatsapp.answer = () => Promise.resolve({ pairingCode: 'ABCD-1234' });
      backend.pending = [pairCommand('c-1')];
      backend.fail = (request) => (request.path.endsWith('/result') ? 503 : undefined);
      await heartbeat.beatOnce();
      await commands.idle();
      expect(backend.results.size).toBe(0);

      backend.fail = () => undefined;
      await heartbeat.beatOnce();
      await commands.idle();
      expect(whatsapp.handled).toHaveLength(1);
      expect(backend.results.get('c-1')).toEqual([
        { ok: true, result: { pairingCode: 'ABCD-1234' } },
      ]);
    });

    it('does not retry a result the backend no longer wants (404)', async () => {
      backend.pending = [linkCommand('c-1')];
      backend.fail = (request) => {
        // The command expires while the relay works on it.
        if (request.path.endsWith('/result')) backend.pending = [];
        return undefined;
      };
      await heartbeat.beatOnce();
      await commands.idle();
      commands.accept([linkCommand('c-1')]);
      await commands.idle();
      expect(backend.requestsTo('/relay/commands/c-1/result')).toHaveLength(1);
      expect(mail.handled).toHaveLength(1);
    });

    it('ignores what is not a command', async () => {
      backend.pending = [null, { id: '' }, { type: 'mail.link' }] as unknown as RelayCommand[];
      await heartbeat.beatOnce();
      await commands.idle();
      expect(mail.handled).toEqual([]);
      expect(backend.requests.filter((request) => request.path.endsWith('/result'))).toEqual([]);
    });

    it('percent-encodes the command id in the result path', async () => {
      backend.pending = [linkCommand('c 1/é')];
      await heartbeat.beatOnce();
      await commands.idle();
      expect(backend.results.get('c 1/é')).toEqual([{ ok: true, result: {} }]);
    });
  });
});
