import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type {
  Item,
  ItemKey,
  PutOptions,
  Query,
  QueryResult,
  Table,
  UpdateOptions,
} from './table.js';

/** The name of the index over (`lpk`, `lsk`) the CDK stack creates. */
export const LIST_INDEX = 'list';

function isConditionFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

/** The `Table` on DynamoDB. Kept thin: everything it decides is in the fake too. */
export class DynamoTable implements Table {
  constructor(
    private readonly tableName: string,
    private readonly client: Pick<DynamoDBDocumentClient, 'send'> = DynamoDBDocumentClient.from(
      new DynamoDBClient({}),
      { marshallOptions: { removeUndefinedValues: true } },
    ),
  ) {}

  async get(key: ItemKey): Promise<Item | undefined> {
    const out = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: key.pk, sk: key.sk } }),
    );
    return out.Item as Item | undefined;
  }

  async put(item: Item, options: PutOptions = {}): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: item,
          ...(options.ifAbsent ? { ConditionExpression: 'attribute_not_exists(pk)' } : {}),
        }),
      );
      return true;
    } catch (error) {
      if (options.ifAbsent && isConditionFailure(error)) return false;
      throw error;
    }
  }

  async update(
    key: ItemKey,
    set: Record<string, unknown>,
    options: UpdateOptions = {},
  ): Promise<boolean> {
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    const removes: string[] = [];
    const conditions = ['attribute_exists(pk)'];
    let n = 0;
    const name = (attribute: string): string => {
      const placeholder = `#n${String(n++)}`;
      names[placeholder] = attribute;
      return placeholder;
    };
    for (const [attribute, value] of Object.entries(set)) {
      if (value === undefined) continue;
      const placeholder = name(attribute);
      const valueName = placeholder.replace('#', ':');
      values[valueName] = value;
      sets.push(`${placeholder} = ${valueName}`);
    }
    for (const attribute of options.remove ?? []) removes.push(name(attribute));
    for (const [attribute, value] of Object.entries(options.ifEquals ?? {})) {
      const placeholder = name(attribute);
      const valueName = placeholder.replace('#', ':');
      values[valueName] = value;
      conditions.push(`${placeholder} = ${valueName}`);
    }
    const expression = [
      sets.length > 0 ? `SET ${sets.join(', ')}` : '',
      removes.length > 0 ? `REMOVE ${removes.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (expression === '') return (await this.get(key)) !== undefined;
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: key.pk, sk: key.sk },
          UpdateExpression: expression,
          ConditionExpression: conditions.join(' AND '),
          ExpressionAttributeNames: names,
          ...(Object.keys(values).length > 0 ? { ExpressionAttributeValues: values } : {}),
        }),
      );
      return true;
    } catch (error) {
      if (isConditionFailure(error)) return false;
      throw error;
    }
  }

  async delete(key: ItemKey): Promise<void> {
    await this.client.send(
      new DeleteCommand({ TableName: this.tableName, Key: { pk: key.pk, sk: key.sk } }),
    );
  }

  async query(query: Query): Promise<QueryResult> {
    const partition = query.index ? 'lpk' : 'pk';
    const sort = query.index ? 'lsk' : 'sk';
    const items: Item[] = [];
    let startKey: Record<string, unknown> | undefined;
    if (query.after) {
      startKey = { pk: query.after.pk, sk: query.after.sk };
      if (query.index) {
        startKey['lpk'] = query.after['lpk'];
        startKey['lsk'] = query.after['lsk'];
      }
    }
    for (;;) {
      const out = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          ...(query.index ? { IndexName: LIST_INDEX } : {}),
          KeyConditionExpression: query.from === undefined ? '#p = :p' : '#p = :p AND #s >= :from',
          ExpressionAttributeNames:
            query.from === undefined ? { '#p': partition } : { '#p': partition, '#s': sort },
          ExpressionAttributeValues:
            query.from === undefined ? { ':p': query.pk } : { ':p': query.pk, ':from': query.from },
          ScanIndexForward: !query.newestFirst,
          ...(query.limit === undefined ? {} : { Limit: query.limit - items.length }),
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      );
      items.push(...((out.Items ?? []) as Item[]));
      startKey = out.LastEvaluatedKey;
      if (!startKey) return { items, cutShort: false };
      if (query.limit !== undefined && items.length >= query.limit) {
        return { items, cutShort: false };
      }
      if (query.deadlineMs !== undefined && Date.now() >= query.deadlineMs) {
        return { items, cutShort: true };
      }
    }
  }

  async count(pk: string): Promise<number> {
    let count = 0;
    let startKey: Record<string, unknown> | undefined;
    do {
      const out = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :p',
          ExpressionAttributeValues: { ':p': pk },
          Select: 'COUNT',
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      );
      count += out.Count ?? 0;
      startKey = out.LastEvaluatedKey;
    } while (startKey);
    return count;
  }
}
