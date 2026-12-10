import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { temporaryDirectory } from '../../testing/helpers.js';
import { BookmarkStore } from './bookmarks.js';

// Made-up addresses throughout.

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function store(): Promise<{ bookmarks: BookmarkStore; dir: string }> {
  const temporary = await temporaryDirectory();
  cleanup = temporary.cleanup;
  // A directory that does not exist yet is created on the first write.
  const dir = join(temporary.dir, 'mail');
  return { bookmarks: new BookmarkStore(dir), dir };
}

describe('BookmarkStore', () => {
  it('has no bookmark for an account it has not seen', async () => {
    const { bookmarks } = await store();
    expect(await bookmarks.read('owner@example.com')).toBeUndefined();
    await bookmarks.remove('owner@example.com');
    await bookmarks.keepOnly(new Set());
  });

  it('keeps one bookmark per account across instances', async () => {
    const { bookmarks, dir } = await store();
    await bookmarks.write('owner@example.com', { uidValidity: '7', lastUid: 41 });
    await bookmarks.write('owner@example.com', { uidValidity: '7', lastUid: 42 });
    await bookmarks.write('second/odd:name@example.org', {
      uidValidity: '12345678901',
      lastUid: 3,
    });

    const again = new BookmarkStore(dir);
    expect(await again.read('owner@example.com')).toEqual({ uidValidity: '7', lastUid: 42 });
    expect(await again.read('second/odd:name@example.org')).toEqual({
      uidValidity: '12345678901',
      lastUid: 3,
    });
    const names = await readdir(dir);
    expect(names).toHaveLength(2);
    for (const name of names) expect(name).toMatch(/^bookmark-[0-9a-f]{32}\.json$/);
    // Only the position is stored.
    expect(
      Object.keys(JSON.parse(await readFile(join(dir, names[0] ?? ''), 'utf8')) as object).sort(),
    ).toEqual(['address', 'lastUid', 'uidValidity']);
  });

  it('treats a file it cannot read as no bookmark', async () => {
    const { bookmarks, dir } = await store();
    await bookmarks.write('owner@example.com', { uidValidity: '7', lastUid: 42 });
    const [name = ''] = await readdir(dir);
    await writeFile(join(dir, name), '{"address":"owner@example.com","uidValidity":7');
    expect(await bookmarks.read('owner@example.com')).toBeUndefined();
    await writeFile(
      join(dir, name),
      '{"address":"owner@example.com","uidValidity":"7","lastUid":-1}',
    );
    expect(await bookmarks.read('owner@example.com')).toBeUndefined();
  });

  it('removes one bookmark, or all but the ones to keep', async () => {
    const { bookmarks, dir } = await store();
    for (const address of ['a@example.com', 'b@example.com', 'c@example.com']) {
      await bookmarks.write(address, { uidValidity: '1', lastUid: 1 });
    }
    await writeFile(join(dir, 'something-else.txt'), 'not a bookmark');
    await bookmarks.remove('a@example.com');
    expect(await bookmarks.read('a@example.com')).toBeUndefined();

    await bookmarks.keepOnly(new Set(['c@example.com']));
    expect(await bookmarks.read('b@example.com')).toBeUndefined();
    expect(await bookmarks.read('c@example.com')).toEqual({ uidValidity: '1', lastUid: 1 });
    expect((await readdir(dir)).sort()).toHaveLength(2);
  });
});
