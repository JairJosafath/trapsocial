/**
 * Turns what Baileys delivers into the WhatsApp raw payload (docs/api.md,
 * "WhatsApp raw payload"): the message or call object as JSON, untouched
 * except for what JSON cannot hold or ingest has no use for.
 *
 * - Bytes (media keys, hashes, thumbnails, encrypted payloads) are left out:
 *   they are binary, large, and the backend never downloads media.
 * - Protobuf `Long` numbers become plain numbers; a `Date` becomes ISO 8601.
 * - A sender or caller Baileys names by a hidden id (`…@lid`) gets its number
 *   in the `…Alt` / `callerPn` field when Baileys has the pairing of the two
 *   on the Pi and did not fill the field itself. Nothing is asked of WhatsApp.
 * - An object that is still too large for one envelope loses its quoted
 *   messages (`contextInfo`), then has its longest texts cut.
 */
import { INGEST_LIMITS } from '@socialtrap/core';

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The room for `raw` inside one envelope: the limit less the envelope's other fields. */
export const RAW_BUDGET_BYTES = INGEST_LIMITS.envelopeBytes - 2048;

/** A text longer than this is cut when a payload is too large. */
const CUT_TEXT_CHARS = 16 * 1024;
export const CUT_MARK = '[…]';

const MAX_DEPTH = 32;

function isLong(value: Fields): boolean {
  return (
    typeof value['low'] === 'number' &&
    typeof value['high'] === 'number' &&
    typeof value['unsigned'] === 'boolean'
  );
}

function longToNumber(value: Fields): number {
  const low = value['low'] as number;
  const high = value['high'] as number;
  return value['unsigned'] === true || high >= 0
    ? (high >>> 0) * 2 ** 32 + (low >>> 0)
    : high * 2 ** 32 + (low >>> 0);
}

/** A copy of `value` that is plain JSON, as described above. */
export function toJson(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value !== 'object' || depth > MAX_DEPTH) return undefined;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  if (Array.isArray(value)) {
    return value.map((entry) => toJson(entry, depth + 1)).filter((entry) => entry !== undefined);
  }
  const fields = value as Fields;
  if (isLong(fields)) return longToNumber(fields);
  const copy: Fields = {};
  for (const [name, entry] of Object.entries(fields)) {
    const converted = toJson(entry, depth + 1);
    if (converted !== undefined) copy[name] = converted;
  }
  return copy;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function withoutField(value: unknown, field: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => withoutField(entry, field));
  if (!isRecord(value)) return value;
  const copy: Fields = {};
  for (const [name, entry] of Object.entries(value)) {
    if (name !== field) copy[name] = withoutField(entry, field);
  }
  return copy;
}

function withShortTexts(value: unknown, limit: number): unknown {
  if (typeof value === 'string') {
    return value.length > limit ? `${value.slice(0, limit)}${CUT_MARK}` : value;
  }
  if (Array.isArray(value)) return value.map((entry) => withShortTexts(entry, limit));
  if (!isRecord(value)) return value;
  const copy: Fields = {};
  for (const [name, entry] of Object.entries(value)) copy[name] = withShortTexts(entry, limit);
  return copy;
}

/**
 * The payload, made to fit one envelope; undefined when even cut it does
 * not fit (it is then not sent, and the log says so).
 */
export function fit(raw: unknown, budget = RAW_BUDGET_BYTES): unknown {
  if (jsonBytes(raw) <= budget) return raw;
  let smaller = withoutField(raw, 'contextInfo');
  if (jsonBytes(smaller) <= budget) return smaller;
  for (let limit = CUT_TEXT_CHARS; limit >= 256; limit = Math.floor(limit / 4)) {
    smaller = withShortTexts(smaller, limit);
    if (jsonBytes(smaller) <= budget) return smaller;
  }
  return undefined;
}

/** Looks up the number of a hidden id; see `WhatsAppSocket.phoneNumberOf`. */
export type NumberLookup = (lid: string) => Promise<string | undefined>;

function isHidden(jid: unknown): jid is string {
  return typeof jid === 'string' && /@(hosted\.)?lid$/.test(jid);
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value !== '';
}

async function fillAlt(
  fields: Fields,
  field: string,
  alt: string,
  lookup: NumberLookup,
): Promise<void> {
  const jid = fields[field];
  if (!isHidden(jid) || hasText(fields[alt])) return;
  const number = await lookup(jid);
  if (number !== undefined) fields[alt] = number;
}

/** A Baileys `WAMessage` as its raw payload. */
export async function rawMessage(message: unknown, lookup: NumberLookup): Promise<unknown> {
  const raw = toJson(message);
  if (!isRecord(raw)) return raw;
  const key = raw['key'];
  if (isRecord(key)) {
    await fillAlt(key, 'remoteJid', 'remoteJidAlt', lookup);
    await fillAlt(key, 'participant', 'participantAlt', lookup);
  }
  return fit(raw);
}

/** A Baileys `WACallEvent` as its raw payload. */
export async function rawCall(call: unknown, lookup: NumberLookup): Promise<unknown> {
  const raw = toJson(call);
  if (!isRecord(raw)) return raw;
  await fillAlt(raw, 'from', 'callerPn', lookup);
  return fit(raw);
}
