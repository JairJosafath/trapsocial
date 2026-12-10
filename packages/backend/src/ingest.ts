/**
 * Ingest (design 5.3). For each envelope, in the order it was sent:
 * store the raw payload, normalise, drop what the owner sent, filter, store
 * the message, push if it passed.
 *
 * Idempotent: an envelope id that was fully handled before is a `duplicate`
 * and changes nothing. One whose handling was cut off (the function died
 * half-way) is handled again from its stored state, and every step of that
 * is safe to repeat.
 */
import {
  INGEST_LIMITS,
  RELAY_SOURCES,
  evaluate,
  normalise,
  normalisers,
  notificationFor,
  parseEnvelope,
  type Envelope,
  type FilterSettings,
  type Group,
  type IngestResponse,
  type IngestResult,
  type NormaliserRegistry,
} from '@socialtrap/core';
import type { Deps } from './deps.js';
import { ApiError, invalid, isRecord } from './http.js';
import { countUnseenPassed, finishRaw, markNotified, storeMessage, storeRaw } from './messages.js';
import { pushToAll } from './push.js';
import { loadFilterSettings, noteGroup } from './settings.js';

/** The largest request body ingest reads: a full batch of full envelopes. */
export const INGEST_BODY_BYTES = INGEST_LIMITS.envelopes * INGEST_LIMITS.envelopeBytes + 4096;

/** The owner's settings, read once per request and only if a message needs them. */
class SettingsOnce {
  private loaded: Promise<FilterSettings> | undefined;

  constructor(private readonly deps: Deps) {}

  get(): Promise<FilterSettings> {
    this.loaded ??= loadFilterSettings(this.deps);
    return this.loaded;
  }

  /** Puts a group this request added or renamed into the settings it uses. */
  async withGroup(group: Group): Promise<FilterSettings> {
    const settings = await this.get();
    const groups = [
      ...settings.groups.filter((g) => !(g.platform === group.platform && g.id === group.id)),
      group,
    ];
    const next = { ...settings, groups };
    this.loaded = Promise.resolve(next);
    return next;
  }
}

/** Steps 2 to 5 for one stored envelope. Returns what became of it. */
async function handle(
  deps: Deps,
  envelope: Envelope,
  settings: SettingsOnce,
  registry: NormaliserRegistry,
): Promise<string> {
  const normalised = normalise(envelope, registry);
  if (normalised.outcome !== 'message') {
    // The raw payload stays stored, so it can be replayed after a fix.
    if (normalised.outcome === 'invalid') {
      deps.log('ingest.invalid', { id: envelope.id, problem: normalised.problem });
    }
    return normalised.outcome === 'skipped' ? `skipped: ${normalised.reason}` : normalised.outcome;
  }
  const { message } = normalised;

  let current = await settings.get();
  if (message.chat.type === 'group') {
    const group = await noteGroup(deps, message.platform, message.chat.id, message.chat.name);
    current = await settings.withGroup(group);
  }

  const verdict = evaluate(message, current);
  const stored = await storeMessage(deps, { ...message, verdict, seen: false });

  // The stored verdict decides, not the one just computed: a message that
  // was stored before keeps the verdict it got then.
  if (stored.message.verdict.pass && !stored.notified && !stored.message.seen) {
    await pushToAll(deps, {
      kind: 'message',
      ...notificationFor(stored.message),
      messageKey: stored.message.key,
      unseenPassed: await countUnseenPassed(deps),
    });
    await markNotified(deps, stored.message.key);
  }
  return `message: ${stored.message.key}`;
}

async function ingestOne(
  deps: Deps,
  input: unknown,
  index: number,
  settings: SettingsOnce,
  registry: NormaliserRegistry,
): Promise<IngestResult> {
  const id =
    isRecord(input) && typeof input['id'] === 'string' && input['id'] !== ''
      ? input['id']
      : String(index);
  const reject = (problem: string): IngestResult => ({ id, status: 'rejected', problem });

  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > INGEST_LIMITS.envelopeBytes) {
    return reject(`larger than ${String(INGEST_LIMITS.envelopeBytes)} bytes`);
  }
  const parsed = parseEnvelope(input);
  if (!parsed.ok) return reject(parsed.problems.join('; '));
  const envelope = parsed.value;
  if (!(RELAY_SOURCES as readonly string[]).includes(envelope.source)) {
    return reject(`a relay may send only these sources: ${RELAY_SOURCES.join(', ')}`);
  }

  // 1. The raw payload, before anything looks inside it.
  if ((await storeRaw(deps, envelope)) === 'done') return { id, status: 'duplicate' };
  const outcome = await handle(deps, envelope, settings, registry);
  await finishRaw(deps, envelope.id, outcome);
  return { id, status: 'accepted' };
}

/** `POST /relay/envelopes` */
export async function ingest(
  deps: Deps,
  rawBody: string | undefined,
  registry: NormaliserRegistry = normalisers,
): Promise<IngestResponse> {
  if (rawBody !== undefined && Buffer.byteLength(rawBody, 'utf8') > INGEST_BODY_BYTES) {
    throw new ApiError('tooLarge', 'The request body is too large.');
  }
  let body: unknown;
  try {
    body = JSON.parse(rawBody ?? '');
  } catch {
    throw invalid('the body must be JSON');
  }
  const envelopes = isRecord(body) ? body['envelopes'] : undefined;
  if (!Array.isArray(envelopes)) throw invalid('envelopes must be a list');
  if (envelopes.length > INGEST_LIMITS.envelopes) {
    throw invalid(`at most ${String(INGEST_LIMITS.envelopes)} envelopes per request`);
  }

  const settings = new SettingsOnce(deps);
  const results: IngestResult[] = [];
  // One after the other: the contract promises the order they were sent in.
  for (const [index, input] of (envelopes as unknown[]).entries()) {
    results.push(await ingestOne(deps, input, index, settings, registry));
  }
  deps.log('ingest', {
    envelopes: results.length,
    accepted: results.filter((r) => r.status === 'accepted').length,
    duplicate: results.filter((r) => r.status === 'duplicate').length,
    rejected: results.filter((r) => r.status === 'rejected').length,
  });
  return { results };
}
