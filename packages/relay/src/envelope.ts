import { createHash, randomUUID } from 'node:crypto';
import { LIMITS, type Envelope, type UnixSeconds } from '@socialtrap/core';
import type { RawItem } from './source.js';

/**
 * Wraps an item in the envelope of `@socialtrap/core`. The id is built from
 * the source's own identifier where it has one, so the same item always gets
 * the same id; otherwise it is a UUID, given once, here, just before the item
 * is written to the queue (docs/api.md, "Envelope").
 */
export function toEnvelope(item: RawItem, now: UnixSeconds): Envelope {
  return {
    id: envelopeId(item),
    source: item.source,
    account: item.account,
    receivedAt: item.receivedAt ?? now,
    raw: item.raw,
  };
}

function envelopeId(item: RawItem): string {
  if (item.id === undefined || item.id === '') return randomUUID();
  const id = `${item.source}:${item.account}:${item.id}`;
  if (id.length <= LIMITS.envelopeId) return id;
  // Too long for the contract: a digest of it is as stable and always fits.
  return `${item.source}:sha256:${createHash('sha256').update(id).digest('hex')}`;
}

/** The size ingest measures: the envelope as UTF-8 JSON. */
export function envelopeBytes(envelope: Envelope): number {
  return Buffer.byteLength(JSON.stringify(envelope), 'utf8');
}
