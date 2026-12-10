/**
 * The heartbeat: one regular request that says the relay is alive, reports
 * every connection, and brings back the commands waiting for the relay
 * (docs/api.md, "POST /relay/heartbeat").
 */
import type { ConnectionReport, HeartbeatRequest, UnixSeconds } from '@socialtrap/core';
import { isUnauthorized, type ApiClient } from './api-client.js';
import { sleepOrWake, Wake, type Clock } from './clock.js';
import type { CommandRunner } from './commands.js';
import { describeError, type Logger } from './log.js';
import type { CredentialGate } from './pairing.js';
import type { Source } from './source.js';
import { RELAY_VERSION } from './version.js';

/** The backend's `nextInSeconds` is obeyed within these bounds. */
export const HEARTBEAT = { minSeconds: 1, maxSeconds: 300, afterFailureSeconds: 30 } as const;

export interface HeartbeatOptions {
  sources: readonly Source[];
  commands: CommandRunner;
  api: ApiClient;
  gate: CredentialGate;
  clock: Clock;
  log: Logger;
  /** When the relay process started. */
  startedAt: UnixSeconds;
  /** How many envelopes wait in the queue. */
  queued: () => number;
  /** When an item was last emitted for a source and account, if ever. */
  lastItemAt?: (source: string, account: string) => UnixSeconds | undefined;
}

export class Heartbeat {
  readonly #options: HeartbeatOptions;
  readonly #wake = new Wake();
  #failing = false;

  constructor(options: HeartbeatOptions) {
    this.#options = options;
  }

  /** Makes the next heartbeat happen at once: a connection changed state. */
  now(): void {
    this.#wake.notify();
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const seconds = await this.beatOnce(signal);
      await sleepOrWake(this.#options.clock, this.#wake, seconds * 1000, signal);
    }
  }

  /** What the relay reports. */
  report(): HeartbeatRequest {
    const { sources, log, lastItemAt } = this.#options;
    const connections: ConnectionReport[] = [];
    for (const source of sources) {
      try {
        for (const connection of source.connections()) {
          const last = connection.lastItemAt ?? lastItemAt?.(connection.source, connection.account);
          connections.push(last === undefined ? connection : { ...connection, lastItemAt: last });
        }
      } catch (error) {
        log.error(
          `source ${source.name} could not report its connections: ${describeError(error)}`,
        );
      }
    }
    return {
      version: RELAY_VERSION,
      startedAt: this.#options.startedAt,
      queued: this.#options.queued(),
      connections,
    };
  }

  /** Sends one heartbeat and returns in how many seconds the next one is due. */
  async beatOnce(signal?: AbortSignal): Promise<number> {
    const { api, gate, commands, log } = this.#options;
    const credentials = await gate.wait(signal);
    if (credentials === undefined) return 0;
    try {
      const response = await api.heartbeat(credentials, this.report());
      if (this.#failing) log.info('the backend answers again');
      this.#failing = false;
      commands.accept(response.commands);
      const next = Number.isFinite(response.nextInSeconds) ? response.nextInSeconds : 30;
      return Math.min(Math.max(next, HEARTBEAT.minSeconds), HEARTBEAT.maxSeconds);
    } catch (error) {
      if (isUnauthorized(error)) {
        gate.refuse(credentials);
        // The next turn waits at the gate until the relay is paired again.
        return 0;
      }
      if (!this.#failing) log.warn(`heartbeat failed (${describeError(error)}); trying again`);
      this.#failing = true;
      return HEARTBEAT.afterFailureSeconds;
    }
  }
}
