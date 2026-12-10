/**
 * The command loop's second half: commands arrive in heartbeat responses,
 * each is carried out once by the source that knows its type, and the result
 * goes back with `POST /relay/commands/:id/result` (docs/api.md, "Commands").
 */
import type { CommandResultRequest, RelayCommand, UnixSeconds } from '@socialtrap/core';
import { ApiError, isUnauthorized, type ApiClient } from './api-client.js';
import type { Clock } from './clock.js';
import { describeError, type Logger } from './log.js';
import type { CredentialGate } from './pairing.js';
import { CommandFailure, type Source } from './source.js';

/**
 * How long a command's id is remembered. A command expires in the backend 5
 * minutes after it was created, so it cannot come back after this.
 */
const REMEMBER_SECONDS = 3600;

interface Known {
  since: UnixSeconds;
  /** Set when the command has been carried out. */
  outcome?: CommandResultRequest;
  /** The backend has the outcome, or will never want it. */
  reported: boolean;
  /** A result request is on its way. */
  reporting: boolean;
}

export interface CommandRunnerOptions {
  sources: readonly Source[];
  api: ApiClient;
  gate: CredentialGate;
  clock: Clock;
  log: Logger;
}

export class CommandRunner {
  readonly #sources: readonly Source[];
  readonly #api: ApiClient;
  readonly #gate: CredentialGate;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #known = new Map<string, Known>();
  readonly #running = new Set<Promise<void>>();

  constructor(options: CommandRunnerOptions) {
    this.#sources = options.sources;
    this.#api = options.api;
    this.#gate = options.gate;
    this.#clock = options.clock;
    this.#log = options.log;
  }

  /**
   * Takes the commands of one heartbeat response. The backend repeats a
   * command until it has its result: one seen before is not run again, and
   * one whose result could not be delivered gets its result sent again.
   * Returns at once; the work goes on in the background.
   */
  accept(commands: readonly RelayCommand[]): void {
    this.#forgetOld();
    for (const command of commands) {
      if (!isCommand(command)) continue;
      const known = this.#known.get(command.id);
      if (known === undefined) {
        const fresh: Known = { since: this.#clock.now(), reported: false, reporting: false };
        this.#known.set(command.id, fresh);
        this.#track(this.#run(command, fresh));
      } else if (known.outcome !== undefined && !known.reported && !known.reporting) {
        this.#track(this.#report(command.id, known));
      }
    }
  }

  /** Resolves when no command is being carried out or reported. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running);
  }

  #track(work: Promise<void>): void {
    this.#running.add(work);
    void work.finally(() => this.#running.delete(work));
  }

  async #run(command: RelayCommand, known: Known): Promise<void> {
    known.outcome = await this.#carryOut(command);
    await this.#report(command.id, known);
  }

  async #carryOut(command: RelayCommand): Promise<CommandResultRequest> {
    const source = this.#sources.find((candidate) => candidate.commands.includes(command.type));
    if (source === undefined) {
      this.#log.warn(`command ${command.id}: no source knows the type "${command.type}"`);
      return {
        ok: false,
        error: { code: 'unsupported', message: 'This relay does not know this command.' },
      };
    }
    this.#log.info(`command ${command.id}: ${command.type}`);
    try {
      return { ok: true, result: await source.handleCommand(command) };
    } catch (error) {
      if (error instanceof CommandFailure) {
        this.#log.warn(`command ${command.id} failed: ${error.code}`);
        return { ok: false, error: error.toCommandError() };
      }
      this.#log.error(`command ${command.id} failed: ${describeError(error)}`);
      return { ok: false, error: { code: 'failed', message: describeError(error) } };
    }
  }

  async #report(id: string, known: Known): Promise<void> {
    if (known.outcome === undefined) return;
    known.reporting = true;
    try {
      const credentials = await this.#gate.wait(AbortSignal.abort());
      if (credentials === undefined) return;
      try {
        await this.#api.commandResult(credentials, id, known.outcome);
        known.reported = true;
      } catch (error) {
        if (isUnauthorized(error)) {
          this.#gate.refuse(credentials);
        } else if (isFinal(error)) {
          // `404`: the command is gone. The backend changes nothing; do not retry.
          known.reported = true;
        } else {
          // Not delivered. The command comes back with a later heartbeat and
          // `accept` sends the result again.
          this.#log.warn(`command ${id}: the result was not delivered (${describeError(error)})`);
        }
      }
    } finally {
      known.reporting = false;
    }
  }

  #forgetOld(): void {
    const limit = this.#clock.now() - REMEMBER_SECONDS;
    for (const [id, known] of this.#known) {
      if (known.since < limit && !known.reporting && known.outcome !== undefined) {
        this.#known.delete(id);
      }
    }
  }
}

function isFinal(error: unknown): boolean {
  return (
    error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429
  );
}

/** What arrives over HTTP is checked before it is trusted. */
function isCommand(value: unknown): value is RelayCommand {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['id'] === 'string' && record['id'] !== '' && typeof record['type'] === 'string'
  );
}
