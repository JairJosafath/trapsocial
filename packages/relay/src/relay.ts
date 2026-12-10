/**
 * The relay: sources on one side, the backend on the other, the queue on
 * disk between them. It makes outgoing connections only.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { INGEST_LIMITS, type RelayAccountsResponse, type UnixSeconds } from '@socialtrap/core';
import { ApiClient, isUnauthorized } from './api-client.js';
import { systemClock, type Clock } from './clock.js';
import { CommandRunner } from './commands.js';
import { envelopeBytes, toEnvelope } from './envelope.js';
import { Forwarder, RETRY } from './forwarder.js';
import { Heartbeat } from './heartbeat.js';
import { consoleLogger, describeError, type Logger } from './log.js';
import { CredentialGate } from './pairing.js';
import { DiskQueue } from './queue.js';
import { SettingsStore } from './settings.js';
import type { RawItem, Source, SourceContext } from './source.js';

/** Where things live below the data directory (the one Docker volume). */
export function dataPaths(dataDir: string): {
  settings: string;
  queue: string;
  rejected: string;
  sessions: string;
} {
  return {
    settings: join(dataDir, 'settings.json'),
    queue: join(dataDir, 'queue'),
    rejected: join(dataDir, 'rejected'),
    sessions: join(dataDir, 'sessions'),
  };
}

export interface RelayOptions {
  /** The data directory: settings, queue, rejected envelopes and sessions. */
  dataDir: string;
  sources: readonly Source[];
  /** `SOCIALTRAP_API_URL`, when set; otherwise the address stored at pairing is used. */
  apiUrl?: string | undefined;
  api?: ApiClient;
  clock?: Clock;
  log?: Logger;
}

export class Relay {
  readonly #sources: readonly Source[];
  readonly #api: ApiClient;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #sessionsDir: string;
  readonly #queue: DiskQueue;
  readonly #gate: CredentialGate;
  readonly #forwarder: Forwarder;
  readonly #heartbeat: Heartbeat;
  readonly #commands: CommandRunner;
  readonly #lastItemAt = new Map<string, UnixSeconds>();
  readonly #stopping = new AbortController();
  #started: Source[] = [];
  #loops: Promise<void>[] = [];

  private constructor(options: RelayOptions, queue: DiskQueue) {
    const paths = dataPaths(options.dataDir);
    this.#sources = options.sources;
    this.#api = options.api ?? new ApiClient();
    this.#clock = options.clock ?? systemClock;
    this.#log = options.log ?? consoleLogger();
    this.#sessionsDir = paths.sessions;
    this.#queue = queue;
    this.#gate = new CredentialGate({
      store: new SettingsStore(paths.settings),
      clock: this.#clock,
      log: this.#log,
      apiUrlOverride: options.apiUrl,
    });
    const shared = { api: this.#api, gate: this.#gate, clock: this.#clock, log: this.#log };
    this.#forwarder = new Forwarder({ ...shared, queue });
    this.#commands = new CommandRunner({ ...shared, sources: this.#sources });
    this.#heartbeat = new Heartbeat({
      ...shared,
      sources: this.#sources,
      commands: this.#commands,
      startedAt: this.#clock.now(),
      queued: () => queue.size,
      lastItemAt: (source, account) => this.#lastItemAt.get(`${source} ${account}`),
    });
  }

  /** Opens the queue, with whatever an earlier run left in it. */
  static async create(options: RelayOptions): Promise<Relay> {
    const paths = dataPaths(options.dataDir);
    const queue = await DiskQueue.open(paths.queue, paths.rejected);
    return new Relay(options, queue);
  }

  /** Envelopes waiting to be sent. */
  get queued(): number {
    return this.#queue.size;
  }

  /** Starts forwarding, the heartbeat and every source. */
  async start(): Promise<void> {
    const signal = this.#stopping.signal;
    if (this.#queue.size > 0) {
      this.#log.info(`${String(this.#queue.size)} envelopes from an earlier run are queued`);
    }
    this.#loops = [this.#forwarder.run(signal), this.#heartbeat.run(signal)];
    for (const source of this.#sources) {
      try {
        const sessionDir = join(this.#sessionsDir, source.name);
        await mkdir(sessionDir, { recursive: true, mode: 0o700 });
        await source.start(this.#contextFor(source, sessionDir));
        this.#started.push(source);
        this.#log.info(`source ${source.name} started`);
      } catch (error) {
        this.#log.error(`source ${source.name} did not start: ${describeError(error)}`);
      }
    }
    this.#heartbeat.now();
  }

  /** Stops the sources, then the loops. What is queued stays on disk. */
  async stop(): Promise<void> {
    for (const source of this.#started) {
      try {
        await source.stop();
      } catch (error) {
        this.#log.error(`source ${source.name} did not stop cleanly: ${describeError(error)}`);
      }
    }
    this.#started = [];
    this.#stopping.abort();
    await Promise.all(this.#loops);
    // A command still being carried out gets a moment to finish and report.
    await Promise.race([this.#commands.idle(), this.#clock.sleep(5_000)]);
  }

  #contextFor(source: Source, sessionDir: string): SourceContext {
    return {
      emit: (item) => this.#emit(source, item),
      statusChanged: () => {
        this.#heartbeat.now();
      },
      fetchAccounts: (signal) => this.#fetchAccounts(signal),
      sessionDir,
      log: this.#log,
      clock: this.#clock,
    };
  }

  async #emit(source: Source, item: RawItem): Promise<void> {
    const envelope = toEnvelope(item, this.#clock.now());
    this.#lastItemAt.set(`${envelope.source} ${envelope.account}`, envelope.receivedAt);
    const bytes = envelopeBytes(envelope);
    if (bytes > INGEST_LIMITS.envelopeBytes) {
      // Ingest would never accept it, and it could make a whole request fail.
      this.#log.error(
        `source ${source.name} emitted an item of ${String(bytes)} bytes, more than ingest accepts. It is kept in the rejected folder.`,
      );
      await this.#queue.rejectUnqueued(
        envelope,
        `larger than ${String(INGEST_LIMITS.envelopeBytes)} bytes: ${String(bytes)}`,
      );
      return;
    }
    await this.#queue.push(envelope);
  }

  async #fetchAccounts(signal?: AbortSignal): Promise<RelayAccountsResponse> {
    const stop =
      signal === undefined
        ? this.#stopping.signal
        : AbortSignal.any([signal, this.#stopping.signal]);
    let delay: number = RETRY.firstMs;
    for (;;) {
      const credentials = await this.#gate.wait(stop);
      if (credentials === undefined) throw new Error('the relay is stopping');
      try {
        return await this.#api.accounts(credentials, stop);
      } catch (error) {
        if (isUnauthorized(error)) {
          this.#gate.refuse(credentials);
          continue;
        }
        if (stop.aborted) throw new Error('the relay is stopping', { cause: error });
        this.#log.warn(`could not fetch the account list (${describeError(error)}); trying again`);
        await this.#clock.sleep(delay, stop);
        delay = Math.min(delay * 2, RETRY.maxMs);
      }
    }
  }
}
