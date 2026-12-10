import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from './api-client.js';
import { CredentialGate, normalisePairingCode, pairRelay, PairingError } from './pairing.js';
import { normaliseApiUrl, SettingsStore } from './settings.js';
import { FakeBackend } from './testing/fake-backend.js';
import { MemoryLogger, temporaryDirectory, TestClock } from './testing/helpers.js';

describe('pairing and settings', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let backend: FakeBackend;
  let store: SettingsStore;
  const api = new ApiClient();

  beforeEach(async () => {
    ({ dir, cleanup } = await temporaryDirectory());
    backend = await FakeBackend.start();
    store = new SettingsStore(join(dir, 'data', 'settings.json'));
  });
  afterEach(async () => {
    await backend.stop();
    await cleanup();
  });

  describe('pairRelay', () => {
    it('exchanges the code for the secret and keeps endpoint and secret on disk', async () => {
      backend.pairingCode = 'K7M2PQ9X';
      await pairRelay({ api, store, apiUrl: `${backend.url}/`, code: 'K7M2PQ9X' });

      expect(await store.read()).toEqual({ apiUrl: backend.url, secret: backend.secret });
      const [request] = backend.requests;
      expect(request?.method).toBe('POST');
      expect(request?.path).toBe('/relay/pair');
      expect(request?.authorization).toBeUndefined();
      expect(request?.body).toEqual({ code: 'K7M2PQ9X' });
    });

    it('accepts the code as a person types it', async () => {
      backend.pairingCode = 'K7M2PQ9X';
      await pairRelay({ api, store, apiUrl: backend.url, code: ' k7m2-pq9x ' });
      expect((await store.read()).secret).toBe(backend.secret);
    });

    it('keeps the settings file readable by the relay alone', async () => {
      backend.pairingCode = 'K7M2PQ9X';
      await pairRelay({ api, store, apiUrl: backend.url, code: 'K7M2PQ9X' });
      expect((await stat(store.path)).mode & 0o777).toBe(0o600);
    });

    it('says so when the backend refuses the code, and stores nothing', async () => {
      backend.pairingCode = 'K7M2PQ9X';
      await expect(
        pairRelay({ api, store, apiUrl: backend.url, code: 'ABCDEFGH' }),
      ).rejects.toThrow(/refused the code/);
      expect(await store.read()).toEqual({});
    });

    it('does not let a code work twice', async () => {
      backend.pairingCode = 'K7M2PQ9X';
      await pairRelay({ api, store, apiUrl: backend.url, code: 'K7M2PQ9X' });
      await expect(
        pairRelay({ api, store, apiUrl: backend.url, code: 'K7M2PQ9X' }),
      ).rejects.toBeInstanceOf(PairingError);
    });

    it('says so after too many wrong codes (429)', async () => {
      backend.fail = () => 429;
      await expect(
        pairRelay({ api, store, apiUrl: backend.url, code: 'K7M2PQ9X' }),
      ).rejects.toThrow(/15 minutes/);
    });

    it('does not call the backend with something that cannot be a code or an address', async () => {
      await expect(
        pairRelay({ api, store, apiUrl: backend.url, code: 'short' }),
      ).rejects.toBeInstanceOf(PairingError);
      await expect(
        pairRelay({ api, store, apiUrl: 'not a url', code: 'K7M2PQ9X' }),
      ).rejects.toBeInstanceOf(PairingError);
      expect(backend.requests).toEqual([]);
    });

    it('says so when the backend cannot be reached', async () => {
      await backend.stop();
      await expect(
        pairRelay({ api, store, apiUrl: backend.credentials.apiUrl, code: 'K7M2PQ9X' }),
      ).rejects.toThrow(/did not work/);
      backend = await FakeBackend.start();
    });
  });

  describe('normalisePairingCode', () => {
    it.each([
      ['K7M2PQ9X', 'K7M2PQ9X'],
      ['k7m2pq9x', 'K7M2PQ9X'],
      ['K7M2 PQ9X', 'K7M2PQ9X'],
      ['K7M2-PQ9X\n', 'K7M2PQ9X'],
    ])('reads %j as %s', (input, code) => {
      expect(normalisePairingCode(input)).toBe(code);
    });

    // The alphabet of docs/api.md has no I, L, O, 0 or 1.
    it.each([
      '',
      'K7M2PQ9',
      'K7M2PQ9XX',
      'K7M2PQ9I',
      'K7M2PQ9L',
      'K7M2PQ9O',
      'K7M2PQ90',
      'K7M2PQ91',
    ])('refuses %j', (input) => {
      expect(normalisePairingCode(input)).toBeUndefined();
    });
  });

  describe('normaliseApiUrl', () => {
    it.each([
      [
        'https://abc123.execute-api.eu-west-1.amazonaws.com',
        'https://abc123.execute-api.eu-west-1.amazonaws.com',
      ],
      ['https://example.com/', 'https://example.com'],
      [' https://example.com/prod// ', 'https://example.com/prod'],
      ['http://localhost:3000', 'http://localhost:3000'],
    ])('reads %j as %s', (input, url) => {
      expect(normaliseApiUrl(input)).toBe(url);
    });

    it.each([
      '',
      'example.com',
      'ftp://example.com',
      'https://user:pw@example.com',
      'https://example.com/?a=1',
    ])('refuses %j', (input) => {
      expect(normaliseApiUrl(input)).toBeUndefined();
    });
  });

  describe('the settings file', () => {
    it('is empty before pairing', async () => {
      expect(await store.read()).toEqual({});
    });

    it('reads as empty when it is damaged', async () => {
      await store.write({ apiUrl: 'https://example.com', secret: 'made-up-secret' });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(store.path, '{ not json');
      expect(await store.read()).toEqual({});
    });
  });

  describe('the credential gate', () => {
    let clock: TestClock;
    let log: MemoryLogger;

    beforeEach(() => {
      clock = new TestClock();
      log = new MemoryLogger();
    });

    it('hands out what was stored at pairing', async () => {
      await store.write({ apiUrl: 'https://example.com', secret: 'made-up-secret' });
      const gate = new CredentialGate({ store, clock, log });
      expect(await gate.wait()).toEqual({
        apiUrl: 'https://example.com',
        secret: 'made-up-secret',
      });
      expect(gate.paired).toBe(true);
    });

    it('prefers SOCIALTRAP_API_URL over the stored address', async () => {
      await store.write({ apiUrl: 'https://old.example.com', secret: 'made-up-secret' });
      const gate = new CredentialGate({
        store,
        clock,
        log,
        apiUrlOverride: 'https://new.example.com',
      });
      expect((await gate.wait())?.apiUrl).toBe('https://new.example.com');
    });

    it('waits while the relay is not paired, says so once, and picks pairing up', async () => {
      const gate = new CredentialGate({ store, clock, log });
      const waiting = gate.wait();
      const second = gate.wait();
      while (clock.sleeps.length < 3) await new Promise((resolve) => setTimeout(resolve, 2));
      expect(gate.paired).toBe(false);

      await store.write({ apiUrl: 'https://example.com', secret: 'made-up-secret' });
      expect((await waiting)?.secret).toBe('made-up-secret');
      expect((await second)?.secret).toBe('made-up-secret');
      expect(log.lines.filter((line) => line.includes('not paired yet'))).toHaveLength(1);
      expect(clock.sleeps.every((ms) => ms === 5000)).toBe(true);
    });

    it('does not hand out a refused secret again, but does hand out a new one', async () => {
      await store.write({ apiUrl: 'https://example.com', secret: 'old-secret' });
      const gate = new CredentialGate({ store, clock, log });
      const old = await gate.wait();
      if (old === undefined) throw new Error('expected credentials');
      gate.refuse(old);
      expect(gate.paired).toBe(false);
      expect(await gate.wait(AbortSignal.abort())).toBeUndefined();

      await store.write({ apiUrl: 'https://example.com', secret: 'new-secret' });
      expect((await gate.wait())?.secret).toBe('new-secret');
    });

    it('ignores a refusal of credentials it no longer uses', async () => {
      await store.write({ apiUrl: 'https://example.com', secret: 'new-secret' });
      const gate = new CredentialGate({ store, clock, log });
      await gate.wait();
      gate.refuse({ apiUrl: 'https://example.com', secret: 'old-secret' });
      expect(gate.paired).toBe(true);
    });

    it('never writes the secret to the log', async () => {
      await store.write({ apiUrl: 'https://example.com', secret: 'made-up-secret' });
      const gate = new CredentialGate({ store, clock, log });
      const credentials = await gate.wait();
      if (credentials !== undefined) gate.refuse(credentials);
      await gate.wait(AbortSignal.abort());
      expect(log.lines.join('\n')).not.toContain('made-up-secret');
    });

    it('gives up waiting when the relay stops', async () => {
      const gate = new CredentialGate({ store, clock, log });
      const stop = new AbortController();
      const waiting = gate.wait(stop.signal);
      stop.abort();
      expect(await waiting).toBeUndefined();
    });
  });
});
