import type { UnixSeconds } from '@socialtrap/core';

/** Time as the relay sees it; tests replace it. */
export interface Clock {
  /** Whole seconds since the Unix epoch, as everywhere in the contract. */
  now(): UnixSeconds;
  /**
   * Resolves after `ms` milliseconds, or at once when `signal` aborts. It
   * never rejects: the caller checks the signal itself.
   */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Math.floor(Date.now() / 1000),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    }),
};

/**
 * Something loops wait on until they are told there is work. A `notify()`
 * that arrives while nobody waits is remembered, so no wake-up is lost.
 */
export class Wake {
  #pending = false;
  #waiters: (() => void)[] = [];

  notify(): void {
    const waiters = this.#waiters;
    if (waiters.length === 0) {
      this.#pending = true;
      return;
    }
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  /** Resolves on the next (or a remembered) `notify()`, or when `signal` aborts. */
  wait(signal?: AbortSignal): Promise<void> {
    if (this.#pending) {
      this.#pending = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const done = (): void => {
        signal?.removeEventListener('abort', done);
        this.#waiters = this.#waiters.filter((waiter) => waiter !== done);
        resolve();
      };
      this.#waiters.push(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

/** Waits for `ms` or for `wake`, whichever comes first. */
export async function sleepOrWake(
  clock: Clock,
  wake: Wake,
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  const inner = new AbortController();
  const stop = (): void => {
    inner.abort();
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    await Promise.race([clock.sleep(ms, inner.signal), wake.wait(inner.signal)]);
  } finally {
    signal.removeEventListener('abort', stop);
    inner.abort();
  }
}
