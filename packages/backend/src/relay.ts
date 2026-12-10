/**
 * The relay's side of the backend: pairing, its secret, and the heartbeat
 * that also carries connection status and the commands waiting for it.
 */
import { randomInt } from 'node:crypto';
import {
  CONNECTION_ERROR_CODES,
  CONNECTION_STATES,
  RELAY_SOURCES,
  type ConnectionReport,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type PairRelayResponse,
  type RelayPairingResponse,
  type RelayStatus,
  type UnixSeconds,
} from '@socialtrap/core';
import {
  APP_SEEN_KEY,
  checkAttempts,
  clearAttempts,
  randomToken,
  recordWrongAttempt,
  sameDigest,
  sha256,
} from './auth.js';
import { pendingCommands } from './commands.js';
import type { Deps } from './deps.js';
import { bearer, invalid, isRecord, unauthorized, type HttpRequest } from './http.js';
import { all, type Item } from './table.js';
import { alertFailedConnections, type AlertsItem } from './watch.js';

export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_CODE_SECONDS = 10 * 60;
/** The relay is online while its last heartbeat is at most this old. */
export const ONLINE_SECONDS = 90;
export const HEARTBEAT_IDLE_SECONDS = 30;
export const HEARTBEAT_BUSY_SECONDS = 3;
/** The relay is asked back quickly this long after the app's last request. */
export const APP_ACTIVE_SECONDS = 2 * 60;

const PK = 'RELAY';
const AUTH_KEY = { pk: PK, sk: 'AUTH' } as const;
const PAIRING_KEY = { pk: PK, sk: 'PAIRING' } as const;
const HEARTBEAT_KEY = { pk: PK, sk: 'HEARTBEAT' } as const;

type AuthItem = Item & { secretHash: string; pairedAt: UnixSeconds };
type PairingItem = Item & { codeHash: string; expiresAt: UnixSeconds };
type HeartbeatItem = Item & HeartbeatRequest & { at: UnixSeconds };

/** Everything the table holds about the relay, read in one query. */
export interface RelayState {
  auth?: AuthItem;
  heartbeat?: HeartbeatItem;
  alerts?: AlertsItem;
  appSeenAt?: UnixSeconds;
}

export async function loadRelayState(deps: Deps): Promise<RelayState> {
  const items = new Map((await all(deps.table, PK)).map((item) => [item.sk, item]));
  const auth = items.get(AUTH_KEY.sk) as AuthItem | undefined;
  const heartbeat = items.get(HEARTBEAT_KEY.sk) as HeartbeatItem | undefined;
  const alerts = items.get('ALERTS') as AlertsItem | undefined;
  const appSeenAt = items.get(APP_SEEN_KEY.sk)?.['at'] as UnixSeconds | undefined;
  return {
    ...(auth ? { auth } : {}),
    ...(heartbeat ? { heartbeat } : {}),
    ...(alerts ? { alerts } : {}),
    ...(appSeenAt === undefined ? {} : { appSeenAt }),
  };
}

// --- pairing ---------------------------------------------------------------

/** What the owner may have typed, as the code was shown. */
const tidyCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase();

/** `POST /app/relay/pairing`: a new code; it replaces one not yet used. */
export async function createPairing(deps: Deps): Promise<RelayPairingResponse> {
  let code = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    code += PAIRING_CODE_ALPHABET.charAt(randomInt(PAIRING_CODE_ALPHABET.length));
  }
  const expiresAt = deps.now() + PAIRING_CODE_SECONDS;
  await deps.table.put({ ...PAIRING_KEY, codeHash: sha256(code), expiresAt, ttl: expiresAt });
  return { code, expiresAt };
}

/** `POST /relay/pair`: the code for a secret. The code works once. */
export async function pairRelay(deps: Deps, code: unknown): Promise<PairRelayResponse> {
  if (typeof code !== 'string' || code === '') throw invalid('code must be a non-empty string');
  await checkAttempts(deps, 'pair');
  const pairing = (await deps.table.get(PAIRING_KEY)) as PairingItem | undefined;
  if (
    !pairing ||
    pairing.expiresAt <= deps.now() ||
    !sameDigest(pairing.codeHash, sha256(tidyCode(code)))
  ) {
    await recordWrongAttempt(deps, 'pair');
    throw unauthorized();
  }
  const secret = randomToken();
  await deps.table.delete(PAIRING_KEY);
  // Replaces the secret of a relay paired before: there is one relay.
  await deps.table.put({ ...AUTH_KEY, secretHash: sha256(secret), pairedAt: deps.now() });
  await clearAttempts(deps, 'pair');
  deps.log('relay.paired');
  return { secret };
}

/** Checks the relay secret of a request; `unauthorized` otherwise. */
export async function requireRelay(deps: Deps, request: HttpRequest): Promise<void> {
  const secret = bearer(request);
  if (secret === undefined) throw unauthorized();
  const auth = (await deps.table.get(AUTH_KEY)) as AuthItem | undefined;
  if (!auth || !sameDigest(auth.secretHash, sha256(secret))) throw unauthorized();
}

export async function isRelayPaired(deps: Deps): Promise<boolean> {
  return (await deps.table.get(AUTH_KEY)) !== undefined;
}

// --- heartbeat -------------------------------------------------------------

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isOneOf = <T extends string>(options: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (options as readonly string[]).includes(value);

function parseConnection(input: unknown, where: string, problems: string[]): ConnectionReport {
  const record = isRecord(input) ? input : {};
  const { source, account, state, since, lastItemAt, error } = record;
  if (!isOneOf(RELAY_SOURCES, source)) {
    problems.push(`${where}.source must be one of ${RELAY_SOURCES.join(', ')}`);
  }
  if (typeof account !== 'string' || account === '' || account.length > 320) {
    problems.push(`${where}.account must be a non-empty string`);
  }
  if (!isOneOf(CONNECTION_STATES, state)) {
    problems.push(`${where}.state must be one of ${CONNECTION_STATES.join(', ')}`);
  }
  if (!isTime(since)) problems.push(`${where}.since must be a time`);
  if (lastItemAt !== undefined && !isTime(lastItemAt)) {
    problems.push(`${where}.lastItemAt must be a time`);
  }
  let parsedError: ConnectionReport['error'];
  if (error !== undefined) {
    if (
      isRecord(error) &&
      isOneOf(CONNECTION_ERROR_CODES, error['code']) &&
      typeof error['message'] === 'string'
    ) {
      parsedError = { code: error['code'], message: error['message'].slice(0, 500) };
    } else {
      problems.push(
        `${where}.error must have a code (${CONNECTION_ERROR_CODES.join(', ')}) and a message`,
      );
    }
  }
  return {
    source: source as ConnectionReport['source'],
    account: account as string,
    state: state as ConnectionReport['state'],
    since: since as number,
    ...(isTime(lastItemAt) ? { lastItemAt } : {}),
    ...(parsedError ? { error: parsedError } : {}),
  };
}

export function parseHeartbeat(body: Record<string, unknown>): HeartbeatRequest {
  const problems: string[] = [];
  const { version, startedAt, queued, connections } = body;
  if (typeof version !== 'string' || version === '' || version.length > 50) {
    problems.push('version must be a string of 1 to 50 characters');
  }
  if (!isTime(startedAt)) problems.push('startedAt must be a time');
  if (!isTime(queued)) problems.push('queued must be a number, 0 or more');
  const parsed: ConnectionReport[] = [];
  if (!Array.isArray(connections) || connections.length > 100) {
    problems.push('connections must be a list of at most 100 connections');
  } else {
    connections.forEach((connection: unknown, index) => {
      parsed.push(parseConnection(connection, `connections[${String(index)}]`, problems));
    });
  }
  if (problems.length > 0) throw invalid(...problems);
  return {
    version: version as string,
    startedAt: startedAt as number,
    queued: queued as number,
    connections: parsed,
  };
}

/** `POST /relay/heartbeat` */
export async function heartbeat(
  deps: Deps,
  body: Record<string, unknown>,
): Promise<HeartbeatResponse> {
  const report = parseHeartbeat(body);
  const now = deps.now();
  const state = await loadRelayState(deps);
  await deps.table.put({ ...HEARTBEAT_KEY, ...report, at: now });
  await alertFailedConnections(deps, report.connections, state.alerts);

  const commands = await pendingCommands(deps);
  const appActive = state.appSeenAt !== undefined && now - state.appSeenAt <= APP_ACTIVE_SECONDS;
  return {
    commands,
    nextInSeconds:
      commands.length > 0 || appActive ? HEARTBEAT_BUSY_SECONDS : HEARTBEAT_IDLE_SECONDS,
  };
}

/** The relay as `GET /app/status` shows it. */
export function relayStatus(state: RelayState, now: UnixSeconds): RelayStatus {
  const { heartbeat: last } = state;
  if (!last) return { paired: state.auth !== undefined, online: false };
  return {
    paired: state.auth !== undefined,
    online: state.auth !== undefined && now - last.at <= ONLINE_SECONDS,
    lastHeartbeatAt: last.at,
    version: last.version,
    startedAt: last.startedAt,
    queued: last.queued,
  };
}
