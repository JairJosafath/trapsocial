import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from './api-client.js';
import { runCli, type CliIo } from './cli.js';
import { DiskQueue } from './queue.js';
import { dataPaths } from './relay.js';
import { SettingsStore } from './settings.js';
import { FakeBackend } from './testing/fake-backend.js';
import { envelope, MemoryLogger, temporaryDirectory, until } from './testing/helpers.js';
import { RELAY_VERSION } from './version.js';

describe('the command line', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let backend: FakeBackend;
  let printed: string[];
  let answers: string[];
  let log: MemoryLogger;
  let stopNow: () => void;
  let io: CliIo;

  beforeEach(async () => {
    ({ dir, cleanup } = await temporaryDirectory());
    backend = await FakeBackend.start();
    printed = [];
    answers = [];
    log = new MemoryLogger();
    stopNow = () => undefined;
    io = {
      print: (line) => printed.push(line),
      ask: () => Promise.resolve(answers.shift()),
      log,
      api: new ApiClient(),
      untilStopped: () =>
        new Promise<void>((resolve) => {
          stopNow = resolve;
        }),
    };
  });
  afterEach(async () => {
    await backend.stop();
    await cleanup();
  });

  const env = (extra: Record<string, string> = {}): Record<string, string> => ({
    SOCIALTRAP_DATA_DIR: dir,
    ...extra,
  });
  const store = (): SettingsStore => new SettingsStore(dataPaths(dir).settings);

  it('pairs with the code given as an argument and the address from the environment', async () => {
    backend.pairingCode = 'K7M2PQ9X';
    const code = await runCli(['pair', 'K7M2PQ9X'], env({ SOCIALTRAP_API_URL: backend.url }), io);
    expect(code).toBe(0);
    expect(await store().read()).toEqual({ apiUrl: backend.url, secret: backend.secret });
    expect(printed.join('\n')).toContain('Paired');
    expect(printed.join('\n')).not.toContain(backend.secret);
  });

  it('asks for the address and the code when they are not given', async () => {
    backend.pairingCode = 'K7M2PQ9X';
    answers = [backend.url, 'k7m2-pq9x'];
    expect(await runCli(['pair'], env(), io)).toBe(0);
    expect((await store().read()).secret).toBe(backend.secret);
  });

  it('says how to give the code when nobody can be asked', async () => {
    expect(await runCli(['pair'], env({ SOCIALTRAP_API_URL: backend.url }), io)).toBe(2);
    expect(printed.join('\n')).toContain('pair CODE');
    expect(backend.requests).toEqual([]);
  });

  it('fails with a readable line when the code is refused', async () => {
    backend.pairingCode = 'K7M2PQ9X';
    const code = await runCli(['pair', 'ABCDEFGH'], env({ SOCIALTRAP_API_URL: backend.url }), io);
    expect(code).toBe(1);
    expect(printed.join('\n')).toContain('refused the code');
    expect(await store().read()).toEqual({});
  });

  it('refuses an address that is not a URL', async () => {
    expect(await runCli(['status'], env({ SOCIALTRAP_API_URL: 'example.com' }), io)).toBe(2);
  });

  it('shows whether it is paired and what is queued, without the secret', async () => {
    expect(await runCli(['status'], env(), io)).toBe(0);
    expect(printed).toEqual([
      `Version:  ${RELAY_VERSION}`,
      'Backend:  not set',
      'Paired:   no',
      'Queued:   0',
      'Rejected: 0',
    ]);

    await store().write(backend.credentials);
    const paths = dataPaths(dir);
    const queue = await DiskQueue.open(paths.queue, paths.rejected);
    await queue.push(envelope('a'));
    await queue.push(envelope('b'));
    printed = [];
    expect(await runCli(['status'], env(), io)).toBe(0);
    expect(printed).toContain(`Backend:  ${backend.url}`);
    expect(printed).toContain('Paired:   yes');
    expect(printed).toContain('Queued:   2');
    expect(printed.join('\n')).not.toContain(backend.secret);
  });

  it('runs until it is told to stop, forwarding from the test source', async () => {
    await store().write(backend.credentials);
    const running = runCli([], env({ SOCIALTRAP_TEST_SOURCE_SECONDS: '60' }), io);
    await until(() => backend.stored.length === 1 && backend.heartbeats.length > 0);
    stopNow();
    expect(await running).toBe(0);
    expect(backend.heartbeats[0]?.version).toBe(RELAY_VERSION);
    expect(log.lines.join('\n')).toContain('stopped; 0 envelopes stay queued');
  });

  it('prints its usage for a command it does not know', async () => {
    expect(await runCli(['deploy'], env(), io)).toBe(2);
    expect(printed.join('\n')).toContain('Usage');
  });

  it('reports the version of its package', async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(RELAY_VERSION).toBe(manifest.version);
  });
});
