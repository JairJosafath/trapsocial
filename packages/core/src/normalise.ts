/**
 * The normaliser interface and the registry keyed by envelope source. The
 * implementations come with their sources: email in step 6, WhatsApp in
 * step 7. Each adds its function to `normalisers` below.
 */
import type { Envelope, EnvelopeSource } from './envelope.js';
import { normaliseEmail } from './email/normalise.js';
import type { NormalisedMessage } from './message.js';
import { normaliseWhatsApp } from './whatsapp/normalise.js';

/**
 * Why an item is not a message to store:
 * - `fromOwner`: the owner sent it (design 5.3: dropped).
 * - `notAMessage`: receipts, reactions, typing, protocol and status items.
 */
export const SKIP_REASONS = ['fromOwner', 'notAMessage'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export type NormaliseResult =
  /** The raw payload is a message or a call. */
  | { outcome: 'message'; message: NormalisedMessage }
  /** The raw payload is understood and is nothing to store as a message. */
  | { outcome: 'skipped'; reason: SkipReason }
  /** The raw payload is not what the source's documentation describes. */
  | { outcome: 'invalid'; problem: string }
  /** No normaliser is registered for the envelope's source. */
  | { outcome: 'unsupported'; source: string };

/**
 * Turns one envelope into the common message record. Pure: no I/O, no clock.
 * It reports a payload it cannot read as `invalid` instead of throwing.
 */
export type Normaliser = (envelope: Envelope) => NormaliseResult;

export type NormaliserRegistry = Readonly<Partial<Record<EnvelopeSource, Normaliser>>>;

/** The normalisers that exist. */
export const normalisers: NormaliserRegistry = {
  email: normaliseEmail,
  whatsapp: normaliseWhatsApp,
};

/**
 * Normalises an envelope with the normaliser registered for its source. Never
 * throws: a normaliser that throws anyway is reported as `invalid`, so one bad
 * payload cannot stop ingest.
 */
export function normalise(
  envelope: Envelope,
  registry: NormaliserRegistry = normalisers,
): NormaliseResult {
  const normaliser = Object.hasOwn(registry, envelope.source)
    ? registry[envelope.source]
    : undefined;
  if (!normaliser) return { outcome: 'unsupported', source: envelope.source };
  try {
    return normaliser(envelope);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { outcome: 'invalid', problem: `normaliser failed: ${detail}` };
  }
}
