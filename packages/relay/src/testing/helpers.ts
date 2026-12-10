import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Envelope, UnixSeconds } from '@socialtrap/core';
import type { Clock } from '../clock.js';
import type { Logger } from '../log.js';

/**
 * A clock for tests: time stands still unless moved, and `sleep` notes how
 * long it was asked to wait and then returns almost at once.
 */
export class TestClock implements Clock {
  time: UnixSeconds = 1765300000;
  /** Every wait that was asked for, in milliseconds. */
  readonly sleeps: number[] = [];

  now(): UnixSeconds {
    return this.time;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    this.sleeps.push(ms);
    return new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, 2);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

/** A logger that keeps its lines, to check what the owner would read. */
export class MemoryLogger implements Logger {
  readonly lines: string[] = [];
  info(message: string): void {
    this.lines.push(`info ${message}`);
  }
  warn(message: string): void {
    this.lines.push(`warn ${message}`);
  }
  error(message: string): void {
    this.lines.push(`error ${message}`);
  }
}

/** A fresh directory that is removed by `cleanup`. */
export async function temporaryDirectory(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'socialtrap-relay-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * Waits until `condition` holds; fails after `timeoutMs`. The condition may
 * be asynchronous, for state that is only read from disk.
 */
export async function until(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('the condition did not come true in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A made-up envelope. */
export function envelope(id: string, raw: unknown = { text: `made-up item ${id}` }): Envelope {
  return { id, source: 'matrix', account: 'test-account', receivedAt: 1765300000, raw };
}
