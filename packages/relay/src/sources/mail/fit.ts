/**
 * Keeps a mail inside what ingest accepts. One envelope is at most
 * `INGEST_LIMITS.envelopeBytes` as JSON (docs/api.md), so a mail that is too
 * large is cut before it is queued: the HTML part first, then the text
 * part, and only then the header block. What was cut is marked, never
 * dropped silently.
 */
import { INGEST_LIMITS, type EmailRaw } from '@socialtrap/core';

/**
 * How much of a mail the relay asks the server for, in bytes. A person
 * reads the beginning; the rest of a very large body stays on the server.
 */
export const FETCH_LIMITS = {
  headers: 32 * 1024,
  plain: 64 * 1024,
  html: 128 * 1024,
} as const;

/**
 * The room for `raw` inside one envelope: the limit less what the
 * envelope's other fields (id, source, account, receivedAt) can take.
 */
export const RAW_BUDGET_BYTES = INGEST_LIMITS.envelopeBytes - 2048;

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** The longest beginning of `text` whose JSON is at most `budget` bytes. */
function longestFitting(text: string, budget: number): string {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}

/**
 * Returns `raw` as it is when its JSON fits in `budget` bytes, and otherwise
 * a copy with bodies cut until it does.
 */
export function fitRaw(raw: EmailRaw, budget: number = RAW_BUDGET_BYTES): EmailRaw {
  let size = jsonBytes(raw);
  if (size <= budget) return raw;

  const fitted: EmailRaw = { ...raw, parts: raw.parts.map((part) => ({ ...part })) };
  const order = [
    ...fitted.parts.filter((part) => part.type !== 'text/plain'),
    ...fitted.parts.filter((part) => part.type === 'text/plain'),
  ];
  for (const part of order) {
    // `"truncated":true,` is added too.
    const over = size - budget + 20;
    const kept = longestFitting(part.body, Math.max(0, jsonBytes(part.body) - over));
    part.body = kept;
    part.truncated = true;
    size = jsonBytes(fitted);
    if (size <= budget) return fitted;
  }
  const over = size - budget + 30;
  fitted.headers = longestFitting(fitted.headers, Math.max(0, jsonBytes(fitted.headers) - over));
  fitted.headersTruncated = true;
  return fitted;
}
