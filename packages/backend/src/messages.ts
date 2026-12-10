/** Raw payloads and messages in the table (design 5.3 and 5.4). */
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  LIST_TEXT_LENGTH,
  type Envelope,
  type Message,
  type MessageList,
  type MessageListItem,
  type NormalisedMessage,
  type StoredMessage,
  type UnixSeconds,
  type Verdict,
} from '@socialtrap/core';
import type { Deps } from './deps.js';
import { invalid } from './http.js';
import type { Item, ItemKey } from './table.js';

/** Raw payloads and messages are deleted this long after they arrived (design 5.4). */
export const RETENTION_SECONDS = 90 * 24 * 60 * 60;

// --- raw payloads ----------------------------------------------------------

/**
 * - `new`: stored now.
 * - `unfinished`: stored by an earlier request that did not get to the end;
 *   it is processed again, which changes nothing that was already done.
 * - `done`: stored and processed before: a duplicate.
 */
export type RawState = 'new' | 'unfinished' | 'done';

const rawKey = (id: string): ItemKey => ({ pk: `RAW#${id}`, sk: 'RAW' });

/** Stores an envelope's raw payload exactly as received, once per envelope id. */
export async function storeRaw(deps: Deps, envelope: Envelope): Promise<RawState> {
  const now = deps.now();
  const stored = await deps.table.put(
    {
      ...rawKey(envelope.id),
      source: envelope.source,
      account: envelope.account,
      receivedAt: envelope.receivedAt,
      storedAt: now,
      // Compressed, so that a large email costs fewer write units; the JSON
      // inside is the payload as it came.
      raw: gzipSync(JSON.stringify(envelope.raw)),
      state: 'stored',
      ttl: now + RETENTION_SECONDS,
    },
    { ifAbsent: true },
  );
  if (stored) return 'new';
  const existing = await deps.table.get(rawKey(envelope.id));
  return existing?.['state'] === 'done' ? 'done' : 'unfinished';
}

/** Marks a raw payload as processed and notes what became of it. */
export async function finishRaw(deps: Deps, id: string, outcome: string): Promise<void> {
  await deps.table.update(rawKey(id), { state: 'done', outcome });
}

/** A stored envelope, for replaying it after a parser fix. */
export async function readRaw(deps: Deps, id: string): Promise<Envelope | undefined> {
  const item = await deps.table.get(rawKey(id));
  if (!item) return undefined;
  return {
    id,
    source: item['source'] as Envelope['source'],
    account: item['account'] as string,
    receivedAt: item['receivedAt'] as UnixSeconds,
    raw: JSON.parse(gunzipSync(item['raw'] as Uint8Array).toString('utf8')) as unknown,
  };
}

// --- messages --------------------------------------------------------------

type MessageItem = Item & {
  lpk: string;
  lsk: string;
  message: NormalisedMessage & { verdict: Verdict };
  seen: boolean;
  notified: boolean;
};

const UNSEEN = 'UNSEEN';
const messageKeyOf = (key: string): ItemKey => ({ pk: `MSG#${key}`, sk: 'MSG' });
const listPk = (list: MessageList): string => `LIST#${list}`;
const listSk = (receivedAt: UnixSeconds, key: string): string =>
  `${String(Math.max(0, Math.floor(receivedAt))).padStart(12, '0')}#${key}`;

/**
 * The backend's name for a message in the app API. It is made from
 * `platform` + `account` + `id`, so the same message always gets the same
 * key and is stored once, whatever envelope brought it.
 */
export function messageKey(
  message: Pick<NormalisedMessage, 'platform' | 'account' | 'id'>,
): string {
  return createHash('sha256')
    .update(JSON.stringify([message.platform, message.account, message.id]))
    .digest('base64url')
    .slice(0, 22);
}

const toStored = (item: MessageItem): StoredMessage => ({
  ...item.message,
  seen: item.seen,
  key: item.pk.slice('MSG#'.length),
});

export function toListItem(message: StoredMessage): MessageListItem {
  const textTruncated = message.text.length > LIST_TEXT_LENGTH;
  return {
    ...message,
    text: textTruncated ? message.text.slice(0, LIST_TEXT_LENGTH) : message.text,
    textTruncated,
  };
}

export interface StoreMessageResult {
  message: StoredMessage;
  /** False when the message was stored before; `message` is then the stored one. */
  created: boolean;
  /** Whether a push for it has been sent already. */
  notified: boolean;
}

/** Stores a message unless it is stored already. */
export async function storeMessage(deps: Deps, message: Message): Promise<StoreMessageResult> {
  const key = messageKey(message);
  const { seen, ...rest } = message;
  const item: MessageItem = {
    ...messageKeyOf(key),
    lpk: listPk(message.verdict.pass ? 'passed' : 'other'),
    lsk: listSk(message.receivedAt, key),
    message: rest,
    seen,
    notified: false,
    ttl: deps.now() + RETENTION_SECONDS,
  };
  let stored = item;
  const created = await deps.table.put(item, { ifAbsent: true });
  if (!created) {
    stored = ((await deps.table.get(messageKeyOf(key))) as MessageItem | undefined) ?? item;
  }
  if (stored.message.verdict.pass && !stored.seen) {
    // The marker is what "unseen passed" counts; writing it again is harmless.
    await deps.table.put({ pk: UNSEEN, sk: key, ttl: stored['ttl'] });
  }
  return { message: toStored(stored), created, notified: stored.notified };
}

export async function markNotified(deps: Deps, key: string): Promise<void> {
  await deps.table.update(messageKeyOf(key), { notified: true });
}

export async function getMessage(deps: Deps, key: string): Promise<StoredMessage | undefined> {
  const item = (await deps.table.get(messageKeyOf(key))) as MessageItem | undefined;
  return item && toStored(item);
}

/** Passed messages not yet seen: the number for the icon badge. */
export function countUnseenPassed(deps: Deps): Promise<number> {
  return deps.table.count(UNSEEN);
}

function parseCursor(list: MessageList, cursor: string): Item {
  const lsk = Buffer.from(cursor, 'base64url').toString('utf8');
  const match = /^\d{12}#([\w-]{22})$/.exec(lsk);
  if (!match?.[1]) throw invalid('cursor is not one this list returned');
  return { ...messageKeyOf(match[1]), lpk: listPk(list), lsk };
}

export interface MessagePage {
  messages: StoredMessage[];
  nextCursor?: string;
}

/** One page of a list, newest first. */
export async function listMessages(
  deps: Deps,
  list: MessageList,
  limit: number,
  cursor?: string,
): Promise<MessagePage> {
  const { items } = await deps.table.query({
    pk: listPk(list),
    index: 'list',
    newestFirst: true,
    // One more than asked, to know whether there are older messages.
    limit: limit + 1,
    ...(cursor === undefined ? {} : { after: parseCursor(list, cursor) }),
  });
  const page = (items as MessageItem[]).slice(0, limit);
  const last = page.at(-1);
  return {
    messages: page.map(toStored),
    ...(items.length > limit && last
      ? { nextCursor: Buffer.from(last.lsk, 'utf8').toString('base64url') }
      : {}),
  };
}

/**
 * Every stored message received since a time, newest first, from both lists.
 * Stops reading at `deadlineMs`; `complete` says whether it got everything.
 */
export async function messagesSince(
  deps: Deps,
  since: UnixSeconds,
  deadlineMs: number,
): Promise<{ messages: StoredMessage[]; complete: boolean }> {
  const results = await Promise.all(
    (['passed', 'other'] as const).map((list) =>
      deps.table.query({
        pk: listPk(list),
        index: 'list',
        from: listSk(since, ''),
        newestFirst: true,
        deadlineMs,
      }),
    ),
  );
  const messages = results
    .flatMap((result) => result.items as MessageItem[])
    .map(toStored)
    .sort((a, b) => b.receivedAt - a.receivedAt);
  return { messages, complete: results.every((result) => !result.cutShort) };
}

async function markOneSeen(deps: Deps, key: string): Promise<void> {
  await deps.table.update(messageKeyOf(key), { seen: true });
  await deps.table.delete({ pk: UNSEEN, sk: key });
}

async function inBatches<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += 10) {
    await Promise.all(items.slice(start, start + 10).map(work));
  }
}

/** Marks messages seen. Unknown keys are ignored. */
export async function markSeen(deps: Deps, keys: readonly string[]): Promise<void> {
  await inBatches([...new Set(keys)], (key) => markOneSeen(deps, key));
}

export async function markAllPassedSeen(deps: Deps): Promise<void> {
  const { items } = await deps.table.query({ pk: UNSEEN });
  await inBatches(items, (item) => markOneSeen(deps, item.sk));
}
