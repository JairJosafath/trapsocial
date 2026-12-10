/**
 * A stand-in for the backend's `/relay` endpoints as `docs/api.md` describes
 * them, for tests: a real HTTP server on a local port that keeps what it
 * receives in memory and can be told to fail.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  INGEST_LIMITS,
  parseEnvelope,
  type ApiErrorCode,
  type CommandResultRequest,
  type Envelope,
  type HeartbeatRequest,
  type IngestResult,
  type MailAccountSettings,
  type RelayCommand,
} from '@socialtrap/core';

export interface RecordedRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export class FakeBackend {
  /** The secret the relay must send; pairing replaces it. */
  secret = 'fake-relay-secret-0123456789abcdef';
  /** The code `POST /relay/pair` accepts, once. */
  pairingCode: string | undefined;
  /** Envelopes stored, in the order they were accepted. */
  readonly stored: Envelope[] = [];
  /** Ids ingest answers `rejected` for. */
  readonly rejectIds = new Set<string>();
  /** Ids that make a whole ingest request fail with `400`. */
  readonly poisonIds = new Set<string>();
  /** Every heartbeat received. */
  readonly heartbeats: HeartbeatRequest[] = [];
  /** Commands still pending: repeated in every heartbeat response. */
  pending: RelayCommand[] = [];
  /** Results received, by command id; the command is then no longer pending. */
  readonly results = new Map<string, CommandResultRequest[]>();
  nextInSeconds = 30;
  mailAccounts: MailAccountSettings[] = [];
  /** Every request, in order. */
  readonly requests: RecordedRequest[] = [];
  /**
   * Called for every request before it is handled. Returning a status makes
   * the backend answer with that error instead; `'drop'` cuts the connection.
   */
  fail: (request: RecordedRequest) => number | 'drop' | undefined = () => undefined;

  readonly #server: Server;
  #url = '';

  private constructor(server: Server) {
    this.#server = server;
  }

  static async start(): Promise<FakeBackend> {
    const server = createServer();
    const backend = new FakeBackend(server);
    server.on('request', (request, response) => {
      backend.#handle(request, response).catch((error: unknown) => {
        response.statusCode = 500;
        response.end(String(error));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    backend.#url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    return backend;
  }

  /** The base URL, without a trailing slash. It stays known after `stop()`. */
  get url(): string {
    return this.#url;
  }

  get credentials(): { apiUrl: string; secret: string } {
    return { apiUrl: this.url, secret: this.secret };
  }

  /** The ids of what is stored, in order. */
  get storedIds(): string[] {
    return this.stored.map((envelope) => envelope.id);
  }

  requestsTo(path: string): RecordedRequest[] {
    return this.requests.filter((request) => request.path === path);
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) =>
      this.#server.close(() => {
        resolve();
      }),
    );
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown;
    try {
      body = text === '' ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    const recorded: RecordedRequest = {
      method: request.method ?? '',
      path: request.url ?? '',
      authorization: request.headers.authorization,
      body,
    };
    this.requests.push(recorded);

    const failure = this.fail(recorded);
    if (failure === 'drop') {
      request.socket.destroy();
      return;
    }
    if (failure !== undefined) {
      error(response, failure, failure === 429 ? 'rateLimited' : 'internal');
      return;
    }

    const route = `${recorded.method} ${recorded.path}`;
    if (route === 'POST /relay/pair') {
      const code = (body as { code?: unknown } | undefined)?.code;
      if (this.pairingCode === undefined || code !== this.pairingCode) {
        error(response, 401, 'unauthorized');
        return;
      }
      this.pairingCode = undefined;
      this.secret = `paired-secret-${String(this.requests.length)}-0123456789abcdef`;
      json(response, 200, { secret: this.secret });
      return;
    }

    if (recorded.authorization !== `Bearer ${this.secret}`) {
      error(response, 401, 'unauthorized');
      return;
    }

    if (route === 'POST /relay/envelopes') {
      const envelopes = (body as { envelopes?: unknown } | undefined)?.envelopes;
      if (!Array.isArray(envelopes) || envelopes.length > INGEST_LIMITS.envelopes) {
        error(response, 400, 'invalid');
        return;
      }
      if (envelopes.some((envelope: { id?: string }) => this.poisonIds.has(envelope.id ?? ''))) {
        error(response, 400, 'invalid');
        return;
      }
      const results: IngestResult[] = envelopes.map((input: unknown, index) => {
        const parsed = parseEnvelope(input);
        if (!parsed.ok) {
          return { id: String(index), status: 'rejected', problem: parsed.problems.join('; ') };
        }
        const { id } = parsed.value;
        if (this.rejectIds.has(id)) return { id, status: 'rejected', problem: 'not wanted' };
        if (this.stored.some((envelope) => envelope.id === id)) return { id, status: 'duplicate' };
        this.stored.push(parsed.value);
        return { id, status: 'accepted' };
      });
      json(response, 200, { results });
      return;
    }

    if (route === 'POST /relay/heartbeat') {
      this.heartbeats.push(body as HeartbeatRequest);
      json(response, 200, { commands: this.pending, nextInSeconds: this.nextInSeconds });
      return;
    }

    if (route === 'GET /relay/accounts') {
      json(response, 200, { mail: this.mailAccounts });
      return;
    }

    const result = /^POST \/relay\/commands\/([^/]+)\/result$/.exec(route);
    if (result?.[1] !== undefined) {
      const id = decodeURIComponent(result[1]);
      if (!this.pending.some((command) => command.id === id) && !this.results.has(id)) {
        error(response, 404, 'notFound');
        return;
      }
      this.results.set(id, [...(this.results.get(id) ?? []), body as CommandResultRequest]);
      this.pending = this.pending.filter((command) => command.id !== id);
      response.statusCode = 204;
      response.end();
      return;
    }

    error(response, 404, 'notFound');
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(body));
}

function error(response: ServerResponse, status: number, code: ApiErrorCode): void {
  json(response, status, { error: { code, message: `fake backend: ${code}` } });
}
