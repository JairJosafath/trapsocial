import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskQueue } from './queue.js';
import { envelope, temporaryDirectory } from './testing/helpers.js';

describe('the queue on disk', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let queueDir: string;
  let rejectedDir: string;

  beforeEach(async () => {
    ({ dir, cleanup } = await temporaryDirectory());
    queueDir = join(dir, 'queue');
    rejectedDir = join(dir, 'rejected');
  });
  afterEach(() => cleanup());

  const open = (): Promise<DiskQueue> => DiskQueue.open(queueDir, rejectedDir);
  const ids = async (queue: DiskQueue, count = 100, maxBytes?: number): Promise<string[]> =>
    (await queue.peek(count, maxBytes)).map((entry) => entry.envelope.id);

  describe('order', () => {
    it('hands envelopes back in the order they were pushed', async () => {
      const queue = await open();
      for (const id of ['a', 'b', 'c', 'd']) await queue.push(envelope(id));
      expect(await ids(queue)).toEqual(['a', 'b', 'c', 'd']);
      expect(queue.size).toBe(4);
    });

    it('keeps the order of pushes that were not awaited one by one', async () => {
      const queue = await open();
      const names = Array.from({ length: 40 }, (_, index) => `item-${String(index)}`);
      await Promise.all(names.map((id) => queue.push(envelope(id))));
      expect(await ids(queue)).toEqual(names);
    });

    it('peeks without removing, and only as many as asked', async () => {
      const queue = await open();
      for (const id of ['a', 'b', 'c']) await queue.push(envelope(id));
      expect(await ids(queue, 2)).toEqual(['a', 'b']);
      expect(await ids(queue, 2)).toEqual(['a', 'b']);
      expect(queue.size).toBe(3);
    });

    it('cuts a batch by size, but always hands over at least one', async () => {
      const queue = await open();
      const big = 'x'.repeat(1000);
      for (const id of ['a', 'b', 'c']) await queue.push(envelope(id, { big }));
      expect(await ids(queue, 10, 2500)).toEqual(['a', 'b']);
      expect(await ids(queue, 10, 10)).toEqual(['a']);
    });

    it('goes on with what is left after the oldest are removed', async () => {
      const queue = await open();
      for (const id of ['a', 'b', 'c']) await queue.push(envelope(id));
      const [first, second] = await queue.peek(2);
      await queue.remove([first?.seq ?? -1, second?.seq ?? -1]);
      expect(await ids(queue)).toEqual(['c']);
      expect(queue.size).toBe(1);
      expect(await readdir(queueDir)).toHaveLength(1);
    });

    it('keeps the envelope exactly as it was pushed', async () => {
      const queue = await open();
      const raw = { text: 'made-up «text» with ünicode 🙂', nested: [1, null, { a: true }] };
      await queue.push(envelope('a', raw));
      expect((await queue.peek(1))[0]?.envelope).toEqual(envelope('a', raw));
    });
  });

  describe('persistence', () => {
    it('survives a restart with its order', async () => {
      const before = await open();
      for (const id of ['a', 'b', 'c']) await before.push(envelope(id));

      const after = await open();
      expect(after.size).toBe(3);
      expect(await ids(after)).toEqual(['a', 'b', 'c']);
    });

    it('puts new envelopes behind those of an earlier run', async () => {
      const before = await open();
      await before.push(envelope('a'));
      await before.push(envelope('b'));
      const [first] = await before.peek(1);
      await before.remove([first?.seq ?? -1]);

      const after = await open();
      await after.push(envelope('c'));
      expect(await ids(after)).toEqual(['b', 'c']);
    });

    it('has the envelope on disk when push resolves', async () => {
      const queue = await open();
      await queue.push(envelope('a'));
      const [name] = await readdir(queueDir);
      expect(name).toMatch(/^\d{16}\.json$/);
      expect(JSON.parse(await readFile(join(queueDir, name ?? ''), 'utf8'))).toEqual(envelope('a'));
    });

    it('clears away a file that was half written when the relay stopped', async () => {
      const before = await open();
      await before.push(envelope('a'));
      await writeFile(join(queueDir, '0000000000000002.json.tmp'), '{"id":"hal');

      const after = await open();
      expect(await ids(after)).toEqual(['a']);
      expect(await readdir(queueDir)).toEqual(['0000000000000001.json']);
    });

    it('ignores files that are not its own', async () => {
      await mkdir(queueDir, { recursive: true });
      await writeFile(join(queueDir, 'README.txt'), 'not an envelope');
      const queue = await open();
      expect(queue.size).toBe(0);
      expect(await ids(queue)).toEqual([]);
    });
  });

  describe('what will never be accepted', () => {
    it('moves a rejected envelope to the rejected folder with the reason', async () => {
      const queue = await open();
      for (const id of ['a', 'b', 'c']) await queue.push(envelope(id));
      const [, second] = await queue.peek(2);
      await queue.reject(second?.seq ?? -1, 'not wanted');

      expect(await ids(queue)).toEqual(['a', 'c']);
      expect(await queue.rejectedCount()).toBe(1);
      const kept = await readFile(join(rejectedDir, '0000000000000002.json'), 'utf8');
      expect(JSON.parse(kept)).toEqual(envelope('b'));
      expect(await readFile(join(rejectedDir, '0000000000000002.problem.txt'), 'utf8')).toContain(
        'not wanted',
      );
    });

    it('sets a damaged file aside instead of stopping on it', async () => {
      const before = await open();
      for (const id of ['a', 'b', 'c']) await before.push(envelope(id));
      await writeFile(join(queueDir, '0000000000000002.json'), '{ not json');

      const after = await open();
      expect(await ids(after)).toEqual(['a', 'c']);
      expect(after.size).toBe(2);
      expect(await after.rejectedCount()).toBe(1);
    });

    it('keeps an envelope that never entered the queue', async () => {
      const queue = await open();
      await queue.push(envelope('a'));
      await queue.rejectUnqueued(envelope('too-big'), 'too large');
      await queue.push(envelope('b'));

      expect(await ids(queue)).toEqual(['a', 'b']);
      expect(await queue.rejectedCount()).toBe(1);
    });
  });

  it('tells its listener about every push', async () => {
    const queue = await open();
    let pushes = 0;
    queue.onPush(() => (pushes += 1));
    await queue.push(envelope('a'));
    await queue.push(envelope('b'));
    expect(pushes).toBe(2);
  });
});
