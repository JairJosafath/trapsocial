import type { UnixSeconds } from './message.js';

/**
 * Where a raw payload came from. This is not the platform: an envelope from
 * `email` can become a LinkedIn message once its notification email is parsed.
 *
 * - `whatsapp`: a Baileys message or call object, forwarded by the relay.
 * - `email`: an email's headers and text parts, forwarded by the relay.
 * - `matrix`: a Matrix event from a bridge on the Pi (the bridge trial).
 * - `instagram`: one messaging item of Meta's webhook. The relay never sends
 *   this; the ingest handler wraps the webhook's items itself.
 */
export const ENVELOPE_SOURCES = ['whatsapp', 'email', 'matrix', 'instagram'] as const;
export type EnvelopeSource = (typeof ENVELOPE_SOURCES)[number];

/** The sources the relay may send. */
export const RELAY_SOURCES = ['whatsapp', 'email', 'matrix'] as const;
export type RelaySource = (typeof RELAY_SOURCES)[number];

/**
 * The wrapper around every item on its way to ingest (design 5.1), plus an
 * `id` that makes ingest idempotent.
 */
export interface Envelope {
  /**
   * Chosen by the sender of the envelope; the same item always gets the same
   * id, also when it is sent again. At most 200 characters.
   */
  id: string;
  source: EnvelopeSource;
  /** The linked account it arrived on: `+15550123456`, `owner@example.com`. */
  account: string;
  /** When the relay received it from the source. */
  receivedAt: UnixSeconds;
  /** What the source delivered, untouched. Any JSON value. */
  raw: unknown;
}
