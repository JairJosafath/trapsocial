/** What the handler tests share: fake store, fake push sender, a clock, and requests. */
import type {
  Envelope,
  NormalisedMessage,
  NormaliserRegistry,
  PushPayload,
  RouteName,
} from '@socialtrap/core';
import { ROUTES } from '@socialtrap/core';
import type { Deps } from '../deps.js';
import type { HttpRequest, HttpResponse } from '../http.js';
import { hashPassword } from '../password.js';
import type { PushOutcome, PushSender, PushTarget } from '../push.js';
import { handleRequest } from '../router.js';
import { OWNER_PASSWORD_HASH, Secrets, type SecretStore } from '../secrets.js';
import { MemoryTable } from './memory-table.js';

export class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();

  get(name: string): Promise<string | undefined> {
    return Promise.resolve(this.values.get(name));
  }

  create(name: string, value: string): Promise<boolean> {
    if (this.values.has(name)) return Promise.resolve(false);
    this.values.set(name, value);
    return Promise.resolve(true);
  }
}

export class FakePush implements PushSender {
  readonly sent: { target: PushTarget; payload: PushPayload }[] = [];
  /** What the "push service" answers per endpoint; `sent` when not listed. */
  readonly outcomes = new Map<string, PushOutcome>();

  send(target: PushTarget, payload: PushPayload): Promise<PushOutcome> {
    const outcome = this.outcomes.get(target.endpoint) ?? 'sent';
    if (outcome === 'sent') this.sent.push({ target, payload });
    return Promise.resolve(outcome);
  }

  get payloads(): PushPayload[] {
    return this.sent.map((entry) => entry.payload);
  }
}

export const START = 1_765_300_000;
export const PASSWORD = 'correct horse battery staple';
export const PHONE: PushTarget = {
  endpoint: 'https://push.example.com/send/abc',
  keys: { p256dh: 'BPublicKeyOfThePhone', auth: 'authSecret' },
};

/**
 * The test normaliser. A raw payload is `{ message }` (fields laid over a
 * default message), `{ skip }` or `{ broken: true }`. Real normalisers come
 * with steps 6 and 7.
 */
export interface FakeRaw {
  message?: Partial<NormalisedMessage>;
  skip?: 'fromOwner' | 'notAMessage';
  broken?: boolean;
}

function fakeNormaliser(envelope: Envelope) {
  const raw = envelope.raw as FakeRaw;
  if (raw.broken) return { outcome: 'invalid', problem: 'not what the source documents' } as const;
  if (raw.skip) return { outcome: 'skipped', reason: raw.skip } as const;
  const message: NormalisedMessage = {
    platform: envelope.source === 'email' ? 'email' : 'whatsapp',
    account: envelope.account,
    id: envelope.id,
    sender: { id: '+15550100001', name: 'Ada Example' },
    chat: { type: 'direct', id: '+15550100001' },
    kind: 'message',
    text: 'Made-up text',
    receivedAt: envelope.receivedAt,
    ...raw.message,
  };
  return { outcome: 'message', message } as const;
}

/** `whatsapp` and `email` have a normaliser; `matrix` has none, as in core today. */
export const REGISTRY: NormaliserRegistry = { whatsapp: fakeNormaliser, email: fakeNormaliser };

export class Harness {
  readonly table = new MemoryTable();
  readonly secretStore = new MemorySecretStore();
  readonly push = new FakePush();
  readonly logs: { event: string; details: Record<string, unknown> | undefined }[] = [];
  time = START;
  readonly deps: Deps = {
    table: this.table,
    secrets: new Secrets(this.secretStore),
    push: this.push,
    now: () => this.time,
    log: (event, details) => {
      this.logs.push({ event, details });
    },
  };
  token = '';
  relaySecret = '';

  advance(seconds: number): void {
    this.time += seconds;
  }

  /** Sends a request to a route by its contract name. */
  call(
    route: RouteName,
    options: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      /** `owner` and `relay` send the stored credentials; a string is sent as it is. */
      as?: 'owner' | 'relay' | 'nobody' | (string & {});
    } = {},
  ): Promise<HttpResponse> {
    const [method = '', pattern = ''] = ROUTES[route].split(' ');
    const path = pattern.replace(/:(\w+)/g, (_, name: string) =>
      encodeURIComponent(options.params?.[name] ?? ''),
    );
    const as = options.as ?? (pattern.startsWith('/relay/') ? 'relay' : 'owner');
    const credential = as === 'owner' ? this.token : as === 'relay' ? this.relaySecret : as;
    const request: HttpRequest = {
      method,
      path,
      query: options.query ?? {},
      headers: as === 'nobody' ? {} : { authorization: `Bearer ${credential}` },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    };
    return handleRequest(this.deps, request, { registry: REGISTRY });
  }

  /** Like `call`, but the answer must be 200 or 204; returns the body. */
  async ok<T>(...args: Parameters<Harness['call']>): Promise<T> {
    const response = await this.call(...args);
    if (response.status !== 200 && response.status !== 204) {
      throw new Error(
        `${args[0]} answered ${String(response.status)}: ${JSON.stringify(response.body)}`,
      );
    }
    return response.body as T;
  }

  async setPassword(password = PASSWORD): Promise<void> {
    // Small scrypt parameters keep the tests fast; the format is the real one.
    this.secretStore.values.set(
      OWNER_PASSWORD_HASH,
      await hashPassword(password, { N: 16, r: 1, p: 1 }),
    );
  }

  async signIn(): Promise<void> {
    await this.setPassword();
    const body = await this.ok<{ token: string }>('signIn', { body: { password: PASSWORD } });
    this.token = body.token;
  }

  /** Signs in and pairs a relay, as the owner does once. */
  async pair(): Promise<void> {
    if (!this.token) await this.signIn();
    const { code } = await this.ok<{ code: string }>('createRelayPairing');
    const { secret } = await this.ok<{ secret: string }>('pairRelay', { body: { code } });
    this.relaySecret = secret;
  }

  async subscribe(target: PushTarget = PHONE): Promise<void> {
    await this.ok('subscribePush', { body: target });
  }

  envelope(id: string, raw: FakeRaw = {}, overrides: Partial<Envelope> = {}): Envelope {
    return {
      id,
      source: 'whatsapp',
      account: '+15550199999',
      receivedAt: this.time,
      raw,
      ...overrides,
    };
  }

  ingest(...envelopes: unknown[]): Promise<HttpResponse> {
    return this.call('ingest', { body: { envelopes } });
  }

  heartbeat(connections: unknown[] = []): Promise<HttpResponse> {
    return this.call('heartbeat', {
      body: { version: '0.1.0', startedAt: START - 100, queued: 0, connections },
    });
  }
}

/** A harness with the owner signed in and a relay paired. */
export async function ready(): Promise<Harness> {
  const harness = new Harness();
  await harness.pair();
  return harness;
}
