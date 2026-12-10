/**
 * Requests and responses as the handlers see them, the error responses of
 * `docs/api.md`, and the conversion from and to API Gateway's HTTP API
 * (payload format 2.0).
 */
import type { ApiErrorBody, ApiErrorCode } from '@socialtrap/core';

export interface HttpRequest {
  method: string;
  /** The path as it was sent, still percent-encoded where the caller encoded it. */
  path: string;
  query: Readonly<Record<string, string>>;
  /** Header names in lower case. */
  headers: Readonly<Record<string, string>>;
  body: string | undefined;
}

export interface HttpResponse {
  status: number;
  /** Sent as JSON; absent for `204`. */
  body?: unknown;
}

const STATUS: Readonly<Record<ApiErrorCode, number>> = {
  invalid: 400,
  unauthorized: 401,
  notFound: 404,
  conflict: 409,
  tooLarge: 413,
  rateLimited: 429,
  internal: 500,
};

/** Thrown anywhere in a handler to answer with an `ApiErrorBody`. */
export class ApiError extends Error {
  readonly status: number;

  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly problems?: string[],
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = STATUS[code];
  }

  toResponse(): HttpResponse {
    const body: ApiErrorBody = {
      error: {
        code: this.code,
        message: this.message,
        ...(this.problems ? { problems: this.problems } : {}),
      },
    };
    return { status: this.status, body };
  }
}

export const invalid = (...problems: string[]): ApiError =>
  new ApiError('invalid', 'The request is not what docs/api.md describes.', problems);
export const unauthorized = (): ApiError =>
  new ApiError('unauthorized', 'Missing, unknown or expired credentials.');
export const notFound = (what: string): ApiError => new ApiError('notFound', `No such ${what}.`);
export const conflict = (message: string): ApiError => new ApiError('conflict', message);
export const rateLimited = (): ApiError =>
  new ApiError('rateLimited', 'Too many wrong attempts. Try again in 15 minutes.');

export const ok = (body: unknown): HttpResponse => ({ status: 200, body });
export const noContent = (): HttpResponse => ({ status: 204 });

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value of `Authorization: Bearer <value>`, if the request has one. */
export function bearer(request: HttpRequest): string | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers['authorization'] ?? '');
  return match?.[1];
}

/** The request body as a JSON object; `invalid` when it is anything else. */
export function jsonObject(request: HttpRequest): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(request.body ?? '');
  } catch {
    throw invalid('the body must be JSON');
  }
  if (!isRecord(value)) throw invalid('the body must be a JSON object');
  return value;
}

/** The part of an API Gateway HTTP API event (payload 2.0) the handlers read. */
export interface LambdaHttpEvent {
  rawPath?: string;
  rawQueryString?: string;
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string } };
}

export interface LambdaHttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body?: string;
  isBase64Encoded?: boolean;
}

export function fromLambdaEvent(event: LambdaHttpEvent): HttpRequest {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    if (value !== undefined) headers[name.toLowerCase()] = value;
  }
  const query: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(event.rawQueryString ?? '')) {
    query[name] = value;
  }
  let body: string | undefined;
  if (typeof event.body === 'string') {
    body = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  }
  return {
    method: (event.requestContext?.http?.method ?? 'GET').toUpperCase(),
    path: event.rawPath ?? '/',
    query,
    headers,
    body,
  };
}

export function toLambdaResult(response: HttpResponse): LambdaHttpResult {
  // Nothing the API answers may be kept by a cache: it is the owner's mail.
  const headers: Record<string, string> = { 'cache-control': 'no-store' };
  if (response.body === undefined) return { statusCode: response.status, headers };
  return {
    statusCode: response.status,
    headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(response.body),
  };
}
