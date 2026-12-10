/**
 * Sending pushes. The sender sits behind one small interface (design 4), so
 * a native app could replace Web Push later; `push-webpush.ts` is the real
 * one.
 */
import { createHash } from 'node:crypto';
import type { PushPayload, PushSubscriptionRequest } from '@socialtrap/core';
import type { Deps } from './deps.js';
import { all, type Item } from './table.js';

/** A browser's push subscription. */
export type PushTarget = PushSubscriptionRequest;

/**
 * - `sent`: the push service took it.
 * - `gone`: the push service says the subscription no longer exists.
 * - `failed`: anything else; the subscription is kept.
 */
export type PushOutcome = 'sent' | 'gone' | 'failed';

export interface PushSender {
  /** Never rejects: a failure is an outcome. */
  send(target: PushTarget, payload: PushPayload): Promise<PushOutcome>;
}

const PK = 'PUSH';
const sk = (endpoint: string): string => createHash('sha256').update(endpoint).digest('hex');

type SubscriptionItem = Item & PushTarget & { createdAt: number };

export async function listSubscriptions(deps: Deps): Promise<PushTarget[]> {
  const items = (await all(deps.table, PK)) as SubscriptionItem[];
  return items.map(({ endpoint, keys }) => ({ endpoint, keys }));
}

export function countSubscriptions(deps: Deps): Promise<number> {
  return deps.table.count(PK);
}

export async function getSubscription(
  deps: Deps,
  endpoint: string,
): Promise<PushTarget | undefined> {
  const item = (await deps.table.get({ pk: PK, sk: sk(endpoint) })) as SubscriptionItem | undefined;
  return item && { endpoint: item.endpoint, keys: item.keys };
}

/** Stores a subscription; does nothing if that endpoint is stored already. */
export async function saveSubscription(deps: Deps, target: PushTarget): Promise<void> {
  const existing = await getSubscription(deps, target.endpoint);
  if (existing?.keys.p256dh === target.keys.p256dh && existing.keys.auth === target.keys.auth) {
    return;
  }
  await deps.table.put({
    pk: PK,
    sk: sk(target.endpoint),
    endpoint: target.endpoint,
    keys: { p256dh: target.keys.p256dh, auth: target.keys.auth },
    createdAt: deps.now(),
  });
}

export async function forgetSubscription(deps: Deps, endpoint: string): Promise<void> {
  await deps.table.delete({ pk: PK, sk: sk(endpoint) });
}

/** Sends to one subscription and forgets it when the push service says it is gone. */
export async function pushTo(
  deps: Deps,
  target: PushTarget,
  payload: PushPayload,
): Promise<PushOutcome> {
  let outcome: PushOutcome;
  try {
    outcome = await deps.push.send(target, payload);
  } catch (error) {
    deps.log('push.error', { error: error instanceof Error ? error.message : String(error) });
    outcome = 'failed';
  }
  if (outcome === 'gone') await forgetSubscription(deps, target.endpoint);
  return outcome;
}

/** Sends a push to every subscription. Returns how many the push services took. */
export async function pushToAll(deps: Deps, payload: PushPayload): Promise<number> {
  const targets = await listSubscriptions(deps);
  const outcomes = await Promise.all(targets.map((target) => pushTo(deps, target, payload)));
  const sent = outcomes.filter((outcome) => outcome === 'sent').length;
  deps.log('push', { kind: payload.kind, subscriptions: targets.length, sent });
  return sent;
}
