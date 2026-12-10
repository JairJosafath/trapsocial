/**
 * Who signs in how (`docs/api.md`): the owner's password and session tokens,
 * and the limit on wrong attempts that sign-in and relay pairing share.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SignInResponse, UnixSeconds } from '@socialtrap/core';
import type { Deps } from './deps.js';
import { ApiError, bearer, rateLimited, unauthorized, type HttpRequest } from './http.js';
import { verifyPassword } from './password.js';
import type { Item } from './table.js';

export const SESSION_SECONDS = 90 * 24 * 60 * 60;
export const MAX_WRONG_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_SECONDS = 15 * 60;
/** A session's `usedAt` and expiry are written at most this often. */
export const SESSION_TOUCH_SECONDS = 60;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const randomToken = (): string => randomBytes(32).toString('base64url');

/** Compares two hex digests without leaking where they differ. */
export function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

// --- wrong attempts --------------------------------------------------------

export type AttemptKind = 'signIn' | 'pair';
type AttemptItem = Item & { failures: UnixSeconds[]; lockedUntil?: UnixSeconds };

const attemptKey = (kind: AttemptKind) => ({ pk: 'ATTEMPTS', sk: kind });

/** Throws `rateLimited` while the kind is locked after too many wrong attempts. */
export async function checkAttempts(deps: Deps, kind: AttemptKind): Promise<void> {
  const item = (await deps.table.get(attemptKey(kind))) as AttemptItem | undefined;
  if (item?.lockedUntil !== undefined && item.lockedUntil > deps.now()) throw rateLimited();
}

export async function recordWrongAttempt(deps: Deps, kind: AttemptKind): Promise<void> {
  const now = deps.now();
  const item = (await deps.table.get(attemptKey(kind))) as AttemptItem | undefined;
  const failures = [
    ...(item?.failures ?? []).filter((at) => at > now - ATTEMPT_WINDOW_SECONDS),
    now,
  ];
  const locked = failures.length >= MAX_WRONG_ATTEMPTS;
  await deps.table.put({
    ...attemptKey(kind),
    failures: locked ? [] : failures,
    ...(locked ? { lockedUntil: now + ATTEMPT_WINDOW_SECONDS } : {}),
    ttl: now + 2 * ATTEMPT_WINDOW_SECONDS,
  });
  if (locked) deps.log('attempts.locked', { kind });
}

export async function clearAttempts(deps: Deps, kind: AttemptKind): Promise<void> {
  await deps.table.delete(attemptKey(kind));
}

// --- the owner's session ---------------------------------------------------

type SessionItem = Item & { createdAt: UnixSeconds; usedAt: UnixSeconds; expiresAt: UnixSeconds };

const sessionKey = (token: string) => ({ pk: `SESSION#${sha256(token)}`, sk: 'SESSION' });
/** When the app last made an authenticated request; the heartbeat reads it. */
export const APP_SEEN_KEY = { pk: 'RELAY', sk: 'APP_SEEN' } as const;

export async function signIn(deps: Deps, password: unknown): Promise<SignInResponse> {
  if (typeof password !== 'string' || password === '') {
    throw new ApiError('invalid', 'The request is not what docs/api.md describes.', [
      'password must be a non-empty string',
    ]);
  }
  await checkAttempts(deps, 'signIn');
  const hash = await deps.secrets.ownerPasswordHash();
  if (hash === undefined) {
    throw new ApiError(
      'conflict',
      "The owner's password has not been set yet. See docs/setup/aws.md.",
    );
  }
  if (!(await verifyPassword(password, hash))) {
    await recordWrongAttempt(deps, 'signIn');
    throw unauthorized();
  }
  await clearAttempts(deps, 'signIn');

  const now = deps.now();
  const token = randomToken();
  const expiresAt = now + SESSION_SECONDS;
  await deps.table.put({
    ...sessionKey(token),
    createdAt: now,
    usedAt: now,
    expiresAt,
    ttl: expiresAt,
  });
  await deps.table.put({ ...APP_SEEN_KEY, at: now });
  return { token, expiresAt };
}

/**
 * Checks the session token of an app request and returns it; `unauthorized`
 * otherwise. Pushes the session's expiry out, at most once a minute.
 */
export async function requireOwner(deps: Deps, request: HttpRequest): Promise<string> {
  const token = bearer(request);
  if (token === undefined) throw unauthorized();
  const key = sessionKey(token);
  const session = (await deps.table.get(key)) as SessionItem | undefined;
  const now = deps.now();
  if (!session || session.expiresAt <= now) throw unauthorized();
  if (now - session.usedAt >= SESSION_TOUCH_SECONDS) {
    const expiresAt = now + SESSION_SECONDS;
    await deps.table.update(key, { usedAt: now, expiresAt, ttl: expiresAt });
    await deps.table.put({ ...APP_SEEN_KEY, at: now });
  }
  return token;
}

export async function signOut(deps: Deps, token: string): Promise<void> {
  await deps.table.delete(sessionKey(token));
}
