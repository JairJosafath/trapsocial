/**
 * Pairing, and knowing whether the relay is paired (docs/api.md, "The relay:
 * paired once with a code, then a secret").
 */
import { ApiError, type ApiClient, type Credentials } from './api-client.js';
import type { Clock } from './clock.js';
import type { Logger } from './log.js';
import { normaliseApiUrl, type SettingsStore } from './settings.js';

/** The characters of a pairing code, and how many (docs/api.md). */
const PAIRING_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

/** A code as the owner typed it, tidied; undefined when it cannot be a pairing code. */
export function normalisePairingCode(input: string): string | undefined {
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  return PAIRING_CODE.test(code) ? code : undefined;
}

export class PairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingError';
  }
}

/**
 * Exchanges a pairing code for the relay secret and stores it, with the
 * backend's address, on the Pi. Throws a `PairingError` the owner can read.
 */
export async function pairRelay(options: {
  api: ApiClient;
  store: SettingsStore;
  apiUrl: string;
  code: string;
}): Promise<void> {
  const apiUrl = normaliseApiUrl(options.apiUrl);
  if (apiUrl === undefined) {
    throw new PairingError('The address of the backend must look like https://example.com/path.');
  }
  const code = normalisePairingCode(options.code);
  if (code === undefined) {
    throw new PairingError(
      'A pairing code is 8 letters and digits, as the app shows it under Settings.',
    );
  }
  let secret: string;
  try {
    ({ secret } = await options.api.pair(apiUrl, code));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      throw new PairingError(
        'The backend refused the code: it is wrong, already used, or older than 10 minutes. Ask the app for a new one.',
      );
    }
    if (error instanceof ApiError && error.status === 429) {
      throw new PairingError(
        'Too many wrong codes. Wait 15 minutes and ask the app for a new one.',
      );
    }
    throw new PairingError(
      `Pairing did not work: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  await options.store.write({ apiUrl, secret });
}

const RECHECK_MS = 5_000;

/**
 * Hands out the credentials the loops send with, and holds them back while
 * there are none that work: before the first pairing, and after the backend
 * answered `401` (the relay was paired again elsewhere, docs/api.md). In both
 * cases it looks at the settings file every few seconds, so pairing from a
 * second terminal is picked up without a restart.
 */
export class CredentialGate {
  readonly #store: SettingsStore;
  readonly #clock: Clock;
  readonly #log: Logger;
  /** `SOCIALTRAP_API_URL`, when set: it wins over the stored address. */
  readonly #apiUrlOverride: string | undefined;
  #current: Credentials | undefined;
  #refused: string | undefined;
  #said = false;
  #loading: Promise<Credentials | undefined> | undefined;

  constructor(options: {
    store: SettingsStore;
    clock: Clock;
    log: Logger;
    apiUrlOverride?: string | undefined;
  }) {
    this.#store = options.store;
    this.#clock = options.clock;
    this.#log = options.log;
    this.#apiUrlOverride = options.apiUrlOverride;
  }

  /** Whether there are credentials that have not been refused. */
  get paired(): boolean {
    return this.#current !== undefined;
  }

  /**
   * The backend answered `401` to these credentials: stop using them. The
   * queue is kept; sending starts again when the relay has been paired again.
   */
  refuse(credentials: Credentials): void {
    if (this.#current?.secret !== credentials.secret) return;
    this.#current = undefined;
    this.#refused = credentials.secret;
    this.#said = false;
  }

  /**
   * Credentials to send with. Waits for as long as there are none; resolves
   * with undefined only when `signal` aborts.
   */
  async wait(signal?: AbortSignal): Promise<Credentials | undefined> {
    for (;;) {
      if (this.#current !== undefined) return this.#current;
      if (signal?.aborted === true) return undefined;
      // One read of the file for all the loops that wait together.
      this.#loading ??= this.#load().finally(() => {
        this.#loading = undefined;
      });
      const loaded = await this.#loading;
      if (loaded !== undefined) return loaded;
      await this.#clock.sleep(RECHECK_MS, signal);
    }
  }

  async #load(): Promise<Credentials | undefined> {
    const settings = await this.#store.read();
    const apiUrl = this.#apiUrlOverride ?? settings.apiUrl;
    if (
      apiUrl !== undefined &&
      settings.secret !== undefined &&
      settings.secret !== this.#refused
    ) {
      this.#current = { apiUrl, secret: settings.secret };
      this.#refused = undefined;
      this.#log.info(`paired with ${apiUrl}`);
      return this.#current;
    }
    if (!this.#said) {
      this.#said = true;
      this.#log.warn(
        this.#refused === undefined
          ? 'not paired yet: nothing is sent, everything is kept. Pair the relay with the "pair" command (docs/setup/raspberry-pi.md).'
          : 'the backend refused the relay secret (401): the relay has to be paired again. Nothing is sent, the queue is kept. Use the "pair" command (docs/setup/raspberry-pi.md).',
      );
    }
    return undefined;
  }
}
