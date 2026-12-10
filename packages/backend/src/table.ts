/**
 * The one storage interface the handlers use. It is the small part of
 * DynamoDB this backend needs: one table with a partition key `pk` and a sort
 * key `sk`, and one index (`lpk`, `lsk`) for the message lists.
 *
 * `table-dynamo.ts` is the real one; `testing/memory-table.ts` is the fake
 * the tests run against.
 */

export type Item = Record<string, unknown> & { pk: string; sk: string };

export interface ItemKey {
  pk: string;
  sk: string;
}

export interface PutOptions {
  /** Write only when no item has this key. */
  ifAbsent?: boolean;
}

export interface UpdateOptions {
  /** Attributes to remove. */
  remove?: readonly string[];
  /** Update only when every one of these attributes has this value. */
  ifEquals?: Readonly<Record<string, string | number | boolean>>;
}

export interface Query {
  /** The partition to read: `pk`, or `lpk` when `index` is set. */
  pk: string;
  /** Read the list index instead of the table. */
  index?: 'list';
  /** Only sort keys from this one on (inclusive). */
  from?: string;
  /** Highest sort key first. */
  newestFirst?: boolean;
  /** Stop after this many items. */
  limit?: number;
  /** Continue after this item (one returned by an earlier query). */
  after?: Item;
  /** Stop asking for more pages after this time (`Date.now()` clock). */
  deadlineMs?: number;
}

export interface QueryResult {
  items: Item[];
  /** True when the query stopped at `deadlineMs` with items left unread. */
  cutShort: boolean;
}

export interface Table {
  get(key: ItemKey): Promise<Item | undefined>;
  /** Returns false when `ifAbsent` was asked and an item was there. */
  put(item: Item, options?: PutOptions): Promise<boolean>;
  /**
   * Sets attributes on an existing item. Returns false, changing nothing,
   * when the item does not exist or `ifEquals` does not hold.
   */
  update(key: ItemKey, set: Record<string, unknown>, options?: UpdateOptions): Promise<boolean>;
  delete(key: ItemKey): Promise<void>;
  query(query: Query): Promise<QueryResult>;
  /** How many items a partition of the table holds. */
  count(pk: string): Promise<number>;
}

/** Every item of one partition, in sort-key order. */
export async function all(table: Table, pk: string): Promise<Item[]> {
  return (await table.query({ pk })).items;
}
