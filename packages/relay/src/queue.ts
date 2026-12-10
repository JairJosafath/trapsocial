/**
 * The queue on disk (design 5.1): every envelope is written here before
 * anything is sent, and removed only when ingest says it has it. One file per
 * envelope, named by a number that only grows, so the order in which items
 * arrived is the order of the file names and survives a restart.
 *
 * A file is written under a temporary name, flushed to the disk and then
 * renamed, so a power cut leaves either the whole envelope or none of it.
 * Nothing is ever deleted that ingest has not answered for: what will never
 * be accepted is moved to the "rejected" folder next to the queue.
 */
import { mkdir, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Envelope } from '@socialtrap/core';
import { isNotFound } from './settings.js';

/** An envelope with its place in the queue. */
export interface QueuedEnvelope {
  seq: number;
  envelope: Envelope;
}

const ENTRY = /^(\d{16})\.json$/;
const TEMPORARY_SUFFIX = '.tmp';

function entryName(seq: number): string {
  return `${String(seq).padStart(16, '0')}.json`;
}

export class DiskQueue {
  readonly #queueDir: string;
  readonly #rejectedDir: string;
  /** The sequence numbers on disk, oldest first. */
  #seqs: number[];
  #next: number;
  /** Writes happen one after another, so the order of `push` is the order on disk. */
  #tail: Promise<unknown> = Promise.resolve();
  #listeners: (() => void)[] = [];

  private constructor(queueDir: string, rejectedDir: string, seqs: number[]) {
    this.#queueDir = queueDir;
    this.#rejectedDir = rejectedDir;
    this.#seqs = seqs;
    this.#next = (seqs.at(-1) ?? 0) + 1;
  }

  /**
   * Opens the queue in `queueDir`, creating it when needed, and picks up
   * whatever a previous run left there. Rejected envelopes go to `rejectedDir`.
   */
  static async open(queueDir: string, rejectedDir: string): Promise<DiskQueue> {
    await mkdir(queueDir, { recursive: true });
    await mkdir(rejectedDir, { recursive: true });
    const seqs: number[] = [];
    for (const name of await readdir(queueDir)) {
      if (name.endsWith(TEMPORARY_SUFFIX)) {
        // Half-written when the relay stopped: its `push` never resolved, so
        // the source still has the item and delivers it again.
        await unlink(join(queueDir, name));
        continue;
      }
      const match = ENTRY.exec(name);
      if (match?.[1] !== undefined) seqs.push(Number(match[1]));
    }
    seqs.sort((a, b) => a - b);
    return new DiskQueue(queueDir, rejectedDir, seqs);
  }

  /** How many envelopes wait to be sent. */
  get size(): number {
    return this.#seqs.length;
  }

  /** Calls `listener` after every envelope that is added. */
  onPush(listener: () => void): void {
    this.#listeners.push(listener);
  }

  /** Adds an envelope at the end. Resolves when it is safely on disk. */
  push(envelope: Envelope): Promise<void> {
    return this.#inOrder(async () => {
      const seq = this.#next;
      const path = join(this.#queueDir, entryName(seq));
      const temporary = `${path}${TEMPORARY_SUFFIX}`;
      const file = await open(temporary, 'w', 0o600);
      try {
        await file.writeFile(JSON.stringify(envelope));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
      await syncDirectory(this.#queueDir);
      this.#next = seq + 1;
      this.#seqs.push(seq);
      for (const listener of this.#listeners) listener();
    });
  }

  /**
   * The oldest envelopes, in order, without removing them: at most `count`,
   * and together at most `maxBytes` of JSON (but always at least one). A file
   * that cannot be read as JSON is moved to the rejected folder and skipped.
   */
  peek(count: number, maxBytes = Number.POSITIVE_INFINITY): Promise<QueuedEnvelope[]> {
    return this.#inOrder(async () => {
      const batch: QueuedEnvelope[] = [];
      let bytes = 0;
      for (const seq of [...this.#seqs]) {
        if (batch.length >= count) break;
        let text: string;
        try {
          text = await readFile(join(this.#queueDir, entryName(seq)), 'utf8');
        } catch (error) {
          if (!isNotFound(error)) throw error;
          this.#forget(seq);
          continue;
        }
        let envelope: Envelope;
        try {
          envelope = JSON.parse(text) as Envelope;
        } catch {
          await this.#moveToRejected(seq, 'the queue file is not valid JSON');
          continue;
        }
        const size = Buffer.byteLength(text, 'utf8');
        if (batch.length > 0 && bytes + size > maxBytes) break;
        bytes += size;
        batch.push({ seq, envelope });
      }
      return batch;
    });
  }

  /** Removes envelopes ingest has answered for. */
  remove(seqs: readonly number[]): Promise<void> {
    return this.#inOrder(async () => {
      for (const seq of seqs) {
        try {
          await unlink(join(this.#queueDir, entryName(seq)));
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
        this.#forget(seq);
      }
      await syncDirectory(this.#queueDir);
    });
  }

  /**
   * Sets aside an envelope that will never be accepted: it leaves the queue
   * and is kept in the rejected folder, with `problem` in a file beside it.
   */
  reject(seq: number, problem: string): Promise<void> {
    return this.#inOrder(() => this.#moveToRejected(seq, problem));
  }

  /**
   * Keeps an envelope that never entered the queue (too large to be sent)
   * in the rejected folder, so that it is not lost without a trace.
   */
  rejectUnqueued(envelope: Envelope, problem: string): Promise<void> {
    return this.#inOrder(async () => {
      const seq = this.#next;
      this.#next = seq + 1;
      const path = join(this.#rejectedDir, entryName(seq));
      await writeFile(path, JSON.stringify(envelope), { mode: 0o600 });
      await this.#writeProblem(seq, problem);
    });
  }

  /** How many envelopes have been set aside. */
  async rejectedCount(): Promise<number> {
    const names = await readdir(this.#rejectedDir);
    return names.filter((name) => ENTRY.test(name)).length;
  }

  async #moveToRejected(seq: number, problem: string): Promise<void> {
    try {
      await rename(join(this.#queueDir, entryName(seq)), join(this.#rejectedDir, entryName(seq)));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    await this.#writeProblem(seq, problem);
    this.#forget(seq);
  }

  async #writeProblem(seq: number, problem: string): Promise<void> {
    const path = join(this.#rejectedDir, entryName(seq).replace(/\.json$/, '.problem.txt'));
    await writeFile(path, `${new Date().toISOString()} ${problem}\n`, { mode: 0o600 });
  }

  #forget(seq: number): void {
    this.#seqs = this.#seqs.filter((other) => other !== seq);
  }

  #inOrder<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task, task);
    this.#tail = result.catch(() => undefined);
    return result;
  }
}

/** Flushes a directory, so a rename or removal in it survives a power cut. */
async function syncDirectory(path: string): Promise<void> {
  let directory;
  try {
    directory = await open(path, 'r');
  } catch {
    return;
  }
  try {
    await directory.sync();
  } catch {
    // Not every file system can flush a directory; the files themselves are flushed.
  } finally {
    await directory.close();
  }
}
