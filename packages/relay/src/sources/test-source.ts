/**
 * The built-in test source, for development: it emits made-up items at a
 * steady pace, so the whole path from the relay to the app can be tried
 * without any real account. It is off unless `SOCIALTRAP_TEST_SOURCE_SECONDS`
 * is set, and it is the smallest example of the source interface.
 *
 * Its items travel as source `matrix` (the bridge trial's source, which has
 * no normaliser), so the backend stores their raw payload and makes no
 * message of them.
 */
import type { CommandType, ConnectionReport, RelaySource, UnixSeconds } from '@socialtrap/core';
import { CommandFailure, type Source, type SourceContext } from '../source.js';

export const TEST_SOURCE = { source: 'matrix', account: 'test-source' } as const satisfies {
  source: RelaySource;
  account: string;
};

export interface TestSourceOptions {
  /** Seconds between two items. */
  intervalSeconds: number;
}

export class TestSource implements Source {
  readonly name = 'test';
  readonly commands: readonly CommandType[] = [];
  readonly #intervalSeconds: number;
  #stop: AbortController | undefined;
  #loop: Promise<void> | undefined;
  #since: UnixSeconds = 0;
  #count = 0;

  constructor(options: TestSourceOptions) {
    this.#intervalSeconds = options.intervalSeconds;
  }

  start(context: SourceContext): Promise<void> {
    this.#stop = new AbortController();
    this.#since = context.clock.now();
    this.#loop = this.#run(context, this.#stop.signal);
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    this.#stop?.abort();
    await this.#loop;
    this.#stop = undefined;
  }

  connections(): ConnectionReport[] {
    if (this.#stop === undefined) return [];
    return [{ ...TEST_SOURCE, state: 'connected', since: this.#since }];
  }

  handleCommand(): Promise<never> {
    return Promise.reject(new CommandFailure('unsupported', 'The test source has no commands.'));
  }

  async #run(context: SourceContext, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      this.#count += 1;
      try {
        await context.emit({
          ...TEST_SOURCE,
          // Stable for this item: the run's start and its number in the run.
          id: `${String(this.#since)}-${String(this.#count)}`,
          raw: {
            kind: 'socialtrap.test',
            number: this.#count,
            text: `Made-up test item ${String(this.#count)}`,
          },
        });
      } catch (error) {
        context.log.error(
          `the test source could not queue an item: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await context.clock.sleep(this.#intervalSeconds * 1000, signal);
    }
  }
}
