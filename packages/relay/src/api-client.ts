/**
 * The relay's side of the HTTP contract in `docs/api.md`. Outgoing requests
 * only; the relay listens on nothing.
 */
import {
  ROUTES,
  type ApiErrorCode,
  type CommandResultRequest,
  type Envelope,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type IngestRequest,
  type IngestResponse,
  type PairRelayRequest,
  type PairRelayResponse,
  type RelayAccountsResponse,
  type RouteName,
} from '@socialtrap/core';

/** Where the backend is and how the relay proves who it is. */
export interface Credentials {
  apiUrl: string;
  secret: string;
}

/** The backend answered with a status that is not 2xx. */
export class ApiError extends Error {
  readonly status: number;
  /** From the `ApiErrorBody`, when the answer had one. */
  readonly code: ApiErrorCode | undefined;

  constructor(status: number, code: ApiErrorCode | undefined, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** The backend could not be reached, did not answer in time, or answered nonsense. */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  fetch?: FetchLike;
  /** How long one request may take, in milliseconds. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function route(name: RouteName, parameters: Record<string, string> = {}): [string, string] {
  const [method = 'GET', template = '/'] = ROUTES[name].split(' ');
  const path = template.replace(/:([A-Za-z]+)/g, (_, key: string) =>
    encodeURIComponent(parameters[key] ?? ''),
  );
  return [method, path];
}

export class ApiClient {
  readonly #fetch: FetchLike;
  readonly #timeoutMs: number;

  constructor(options: ApiClientOptions = {}) {
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** `POST /relay/pair`: exchanges the one-time code for the relay secret. */
  async pair(apiUrl: string, code: string): Promise<PairRelayResponse> {
    const body: PairRelayRequest = { code };
    const answer = await this.#request(apiUrl, undefined, route('pairRelay'), body);
    if (!isRecord(answer) || typeof answer['secret'] !== 'string' || answer['secret'] === '') {
      throw new NetworkError('the backend answered pairing without a secret');
    }
    return { secret: answer['secret'] };
  }

  /** `POST /relay/envelopes` */
  async ingest(credentials: Credentials, envelopes: Envelope[]): Promise<IngestResponse> {
    const body: IngestRequest = { envelopes };
    const answer = await this.#request(
      credentials.apiUrl,
      credentials.secret,
      route('ingest'),
      body,
    );
    if (!isRecord(answer) || !Array.isArray(answer['results'])) {
      throw new NetworkError('the backend answered ingest without results');
    }
    return answer as unknown as IngestResponse;
  }

  /** `POST /relay/heartbeat` */
  async heartbeat(credentials: Credentials, body: HeartbeatRequest): Promise<HeartbeatResponse> {
    const answer = await this.#request(
      credentials.apiUrl,
      credentials.secret,
      route('heartbeat'),
      body,
    );
    if (!isRecord(answer))
      throw new NetworkError('the backend answered the heartbeat with no body');
    return {
      commands: Array.isArray(answer['commands'])
        ? (answer['commands'] as HeartbeatResponse['commands'])
        : [],
      nextInSeconds: typeof answer['nextInSeconds'] === 'number' ? answer['nextInSeconds'] : 30,
    };
  }

  /** `POST /relay/commands/:id/result` */
  async commandResult(
    credentials: Credentials,
    id: string,
    body: CommandResultRequest,
  ): Promise<void> {
    await this.#request(
      credentials.apiUrl,
      credentials.secret,
      route('commandResult', { id }),
      body,
    );
  }

  /** `GET /relay/accounts` */
  async accounts(credentials: Credentials, signal?: AbortSignal): Promise<RelayAccountsResponse> {
    const answer = await this.#request(
      credentials.apiUrl,
      credentials.secret,
      route('relayAccounts'),
      undefined,
      signal,
    );
    if (!isRecord(answer) || !Array.isArray(answer['mail'])) {
      throw new NetworkError('the backend answered the account list without accounts');
    }
    return answer as unknown as RelayAccountsResponse;
  }

  async #request(
    apiUrl: string,
    secret: string | undefined,
    [method, path]: [string, string],
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (secret !== undefined) headers['Authorization'] = `Bearer ${secret}`;
    const init: RequestInit = { method, headers, redirect: 'error' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    init.signal = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);

    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(`${apiUrl}${path}`, init);
      text = await response.text();
    } catch (error) {
      throw new NetworkError(
        `${method} ${path} did not get an answer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let parsed: unknown;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      // A gateway's own error has no ApiErrorBody; the status still says what to do.
      const error = isRecord(parsed) && isRecord(parsed['error']) ? parsed['error'] : {};
      const code = typeof error['code'] === 'string' ? (error['code'] as ApiErrorCode) : undefined;
      const message = typeof error['message'] === 'string' ? error['message'] : '';
      throw new ApiError(
        response.status,
        code,
        `${method} ${path} answered ${String(response.status)}${message === '' ? '' : `: ${message}`}`,
      );
    }
    if (response.status !== 204 && text !== '' && parsed === undefined) {
      throw new NetworkError(`${method} ${path} answered something that is not JSON`);
    }
    return parsed;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
