/**
 * Where the mail source is in each mailbox: the last message it handed to
 * the relay, per account. Kept on the data volume so that after a restart
 * or a dropped connection it goes on from there (design 5.2).
 *
 * A bookmark is the mailbox's `UIDVALIDITY` and the highest UID forwarded
 * (RFC 3501 2.3.1.1: within one `UIDVALIDITY`, UIDs only grow). It holds no
 * password and no mail.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isNotFound } from '../../settings.js';

export interface Bookmark {
  /** The mailbox's `UIDVALIDITY`, a number as a string. */
  uidValidity: string;
  /** The highest UID handed to the relay; the next message has a higher one. */
  lastUid: number;
}

interface StoredBookmark extends Bookmark {
  address: string;
}

const FILE = /^bookmark-[0-9a-f]{32}\.json$/;

export class BookmarkStore {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  /** An address can hold characters a file name cannot, so the name is a hash. */
  #path(address: string): string {
    const hash = createHash('sha256').update(address).digest('hex').slice(0, 32);
    return join(this.#dir, `bookmark-${hash}.json`);
  }

  async #load(path: string): Promise<StoredBookmark | undefined> {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
    try {
      const value = JSON.parse(text) as Partial<StoredBookmark> | null;
      if (
        typeof value?.address === 'string' &&
        typeof value.uidValidity === 'string' &&
        typeof value.lastUid === 'number' &&
        Number.isSafeInteger(value.lastUid) &&
        value.lastUid >= 0
      ) {
        return { address: value.address, uidValidity: value.uidValidity, lastUid: value.lastUid };
      }
    } catch {
      // Not JSON: treated like no bookmark.
    }
    return undefined;
  }

  /** The bookmark of an account; undefined when it has none (or an unreadable one). */
  async read(address: string): Promise<Bookmark | undefined> {
    const stored = await this.#load(this.#path(address));
    if (stored?.address !== address) return undefined;
    return { uidValidity: stored.uidValidity, lastUid: stored.lastUid };
  }

  /** Replaces an account's bookmark; the file is swapped in whole. */
  async write(address: string, bookmark: Bookmark): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const path = this.#path(address);
    const temporary = `${path}.tmp`;
    const stored: StoredBookmark = { address, ...bookmark };
    await writeFile(temporary, `${JSON.stringify(stored)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  }

  async remove(address: string): Promise<void> {
    try {
      await unlink(this.#path(address));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  /** Removes the bookmarks of every account that is not in `addresses`. */
  async keepOnly(addresses: ReadonlySet<string>): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.#dir);
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    for (const name of names) {
      if (!FILE.test(name)) continue;
      const path = join(this.#dir, name);
      const stored = await this.#load(path);
      if (stored !== undefined && addresses.has(stored.address)) continue;
      try {
        await unlink(path);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
  }
}
