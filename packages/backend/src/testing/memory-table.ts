import type {
  Item,
  ItemKey,
  PutOptions,
  Query,
  QueryResult,
  Table,
  UpdateOptions,
} from '../table.js';

const id = (key: ItemKey): string => `${key.pk}\u0000${key.sk}`;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The fake table the tests use. It behaves like the DynamoDB table for
 * everything the `Table` interface promises, and counts its reads and writes
 * so tests can say "nothing changed".
 */
export class MemoryTable implements Table {
  readonly items = new Map<string, Item>();
  writes = 0;

  /** A copy of every item, for assertions. */
  dump(): Item[] {
    return [...this.items.values()].map((item) => structuredClone(item));
  }

  get(key: ItemKey): Promise<Item | undefined> {
    const item = this.items.get(id(key));
    return Promise.resolve(item ? structuredClone(item) : undefined);
  }

  put(item: Item, options: PutOptions = {}): Promise<boolean> {
    if (options.ifAbsent && this.items.has(id(item))) return Promise.resolve(false);
    const clean = Object.fromEntries(
      Object.entries(item).filter(([, value]) => value !== undefined),
    ) as Item;
    this.items.set(id(item), structuredClone(clean));
    this.writes += 1;
    return Promise.resolve(true);
  }

  update(
    key: ItemKey,
    set: Record<string, unknown>,
    options: UpdateOptions = {},
  ): Promise<boolean> {
    const item = this.items.get(id(key));
    if (!item) return Promise.resolve(false);
    for (const [name, value] of Object.entries(options.ifEquals ?? {})) {
      if (item[name] !== value) return Promise.resolve(false);
    }
    for (const [name, value] of Object.entries(set)) {
      if (value !== undefined) item[name] = structuredClone(value);
    }
    for (const name of options.remove ?? []) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the fake mirrors DynamoDB's REMOVE of a named attribute
      delete item[name];
    }
    this.writes += 1;
    return Promise.resolve(true);
  }

  delete(key: ItemKey): Promise<void> {
    if (this.items.delete(id(key))) this.writes += 1;
    return Promise.resolve();
  }

  query(query: Query): Promise<QueryResult> {
    const partition = query.index ? 'lpk' : 'pk';
    const sort = query.index ? 'lsk' : 'sk';
    const sortOf = (item: Item): string => String(item[sort]);
    const order = (a: Item, b: Item): number =>
      compare(sortOf(a), sortOf(b)) || compare(a.pk, b.pk) || compare(a.sk, b.sk);

    let items = [...this.items.values()]
      .filter((item) => item[partition] === query.pk && typeof item[sort] === 'string')
      .filter((item) => query.from === undefined || sortOf(item) >= query.from)
      .sort(order);
    if (query.newestFirst) items.reverse();
    const { after } = query;
    if (after) {
      items = items.filter((item) =>
        query.newestFirst ? order(item, after) < 0 : order(item, after) > 0,
      );
    }
    if (query.limit !== undefined) items = items.slice(0, query.limit);
    return Promise.resolve({ items: items.map((item) => structuredClone(item)), cutShort: false });
  }

  count(pk: string): Promise<number> {
    let count = 0;
    for (const item of this.items.values()) if (item.pk === pk) count += 1;
    return Promise.resolve(count);
  }
}
