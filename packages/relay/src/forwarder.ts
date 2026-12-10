/**
 * The forwarder: takes envelopes from the queue, oldest first, and POSTs them
 * to ingest. An envelope leaves the queue only when ingest has answered for
 * it (docs/api.md, "POST /relay/envelopes").
 */
import { INGEST_LIMITS } from '@socialtrap/core';
import { ApiError, isUnauthorized, type ApiClient, type Credentials } from './api-client.js';
import { Wake, type Clock } from './clock.js';
import { describeError, type Logger } from './log.js';
import type { CredentialGate } from './pairing.js';
import type { DiskQueue, QueuedEnvelope } from './queue.js';

/**
 * The most JSON one request carries. 25 envelopes of 256 KiB would be more
 * than a Lambda accepts in one request (6 MB), so a batch is also cut by size.
 */
export const MAX_BATCH_BYTES = 1024 * 1024;

/** The wait after a failed request: 1 s, doubling to at most 5 minutes. */
export const RETRY = { firstMs: 1_000, maxMs: 300_000 } as const;

/**
 * - `empty`: there was nothing to send.
 * - `sent`: ingest answered for every envelope of the batch.
 * - `retry`: nothing is known to be stored; the same envelopes go again later.
 * - `unauthorized`: the backend refused the secret; sending waits for pairing.
 * - `stopped`: the relay is shutting down.
 */
export type FlushOutcome = 'empty' | 'sent' | 'retry' | 'unauthorized' | 'stopped';

export interface ForwarderOptions {
  queue: DiskQueue;
  api: ApiClient;
  gate: CredentialGate;
  clock: Clock;
  log: Logger;
}

export class Forwarder {
  readonly #queue: DiskQueue;
  readonly #api: ApiClient;
  readonly #gate: CredentialGate;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #wake = new Wake();

  constructor(options: ForwarderOptions) {
    this.#queue = options.queue;
    this.#api = options.api;
    this.#gate = options.gate;
    this.#clock = options.clock;
    this.#log = options.log;
    this.#queue.onPush(() => {
      this.#wake.notify();
    });
  }

  /** Sends until `signal` aborts: at once when something is queued, with growing waits after a failure. */
  async run(signal: AbortSignal): Promise<void> {
    let delay: number = RETRY.firstMs;
    while (!signal.aborted) {
      if (this.#queue.size === 0) {
        await this.#wake.wait(signal);
        continue;
      }
      let outcome: FlushOutcome;
      try {
        outcome = await this.flushOnce(signal);
      } catch (error) {
        // The disk failed under the queue. Keep trying: nothing was removed.
        this.#log.error(`the queue could not be read or changed: ${describeError(error)}`);
        outcome = 'retry';
      }
      if (outcome === 'stopped') return;
      if (outcome === 'retry') {
        await this.#clock.sleep(delay, signal);
        delay = Math.min(delay * 2, RETRY.maxMs);
      } else {
        delay = RETRY.firstMs;
      }
    }
  }

  /** Sends the oldest batch once. */
  async flushOnce(signal?: AbortSignal): Promise<FlushOutcome> {
    const credentials = await this.#gate.wait(signal);
    if (credentials === undefined) return 'stopped';
    const batch = await this.#queue.peek(INGEST_LIMITS.envelopes, MAX_BATCH_BYTES);
    if (batch.length === 0) return 'empty';
    return this.#send(credentials, batch);
  }

  async #send(credentials: Credentials, batch: QueuedEnvelope[]): Promise<FlushOutcome> {
    let results;
    try {
      ({ results } = await this.#api.ingest(
        credentials,
        batch.map((entry) => entry.envelope),
      ));
    } catch (error) {
      if (isUnauthorized(error)) {
        this.#gate.refuse(credentials);
        return 'unauthorized';
      }
      if (error instanceof ApiError && (error.status === 400 || error.status === 413)) {
        return this.#findTheOneAtFault(credentials, batch, error);
      }
      this.#log.warn(
        `could not forward (${describeError(error)}); ${String(this.#queue.size)} queued, trying again`,
      );
      return 'retry';
    }

    if (results.length !== batch.length) {
      this.#log.warn('ingest answered with a different number of results; sending again');
      return 'retry';
    }
    const stored: number[] = [];
    let unknown = false;
    for (const [index, entry] of batch.entries()) {
      // Results come in the order of the request; ids are not needed to match them.
      const result = results[index];
      if (result?.status === 'accepted' || result?.status === 'duplicate') {
        stored.push(entry.seq);
      } else if (result?.status === 'rejected') {
        const problem = typeof result.problem === 'string' ? result.problem : 'no reason given';
        this.#log.error(
          `ingest rejected envelope ${entry.envelope.id}: ${problem}. It is kept in the rejected folder.`,
        );
        await this.#queue.reject(entry.seq, `rejected by ingest: ${problem}`);
      } else {
        unknown = true;
      }
    }
    await this.#queue.remove(stored);
    if (unknown) {
      this.#log.warn('ingest answered with a status this relay does not know; sending again');
      return 'retry';
    }
    return 'sent';
  }

  /**
   * `400` or `413` for a whole request: one envelope in it makes the request
   * bad. Send them one per request; the one that still fails is set aside.
   */
  async #findTheOneAtFault(
    credentials: Credentials,
    batch: QueuedEnvelope[],
    error: ApiError,
  ): Promise<FlushOutcome> {
    const [only] = batch;
    if (batch.length === 1 && only !== undefined) {
      this.#log.error(
        `ingest refused envelope ${only.envelope.id} (${error.message}). It is kept in the rejected folder.`,
      );
      await this.#queue.reject(only.seq, `refused by ingest: ${error.message}`);
      return 'sent';
    }
    for (const entry of batch) {
      const outcome = await this.#send(credentials, [entry]);
      if (outcome !== 'sent') return outcome;
    }
    return 'sent';
  }
}
