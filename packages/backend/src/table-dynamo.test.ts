import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import { DynamoTable } from './table-dynamo.js';

/** Stands in for the DynamoDB client: records each command and answers from a script. */
function fakeClient(...answers: unknown[]) {
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const send = (command: { constructor: { name: string }; input: unknown }) => {
    sent.push({ name: command.constructor.name, input: command.input as Record<string, unknown> });
    const answer = answers.shift() ?? {};
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { client: { send } as unknown as Pick<DynamoDBDocumentClient, 'send'>, sent };
}

function conditionFailed(): Error {
  const error = new Error('The conditional request failed');
  error.name = 'ConditionalCheckFailedException';
  return error;
}

describe('the table on DynamoDB', () => {
  it('gets by key', async () => {
    const { client, sent } = fakeClient({ Item: { pk: 'A', sk: 'B', n: 1 } }, {});
    const table = new DynamoTable('T', client);
    expect(await table.get({ pk: 'A', sk: 'B' })).toEqual({ pk: 'A', sk: 'B', n: 1 });
    expect(await table.get({ pk: 'A', sk: 'C' })).toBeUndefined();
    expect(sent[0]).toEqual({
      name: 'GetCommand',
      input: { TableName: 'T', Key: { pk: 'A', sk: 'B' } },
    });
  });

  it('puts, and with ifAbsent reports an existing item instead of failing', async () => {
    const { client, sent } = fakeClient({}, {}, conditionFailed(), new Error('throttled'));
    const table = new DynamoTable('T', client);
    expect(await table.put({ pk: 'A', sk: 'B' })).toBe(true);
    expect(sent[0]?.input).toEqual({ TableName: 'T', Item: { pk: 'A', sk: 'B' } });

    expect(await table.put({ pk: 'A', sk: 'B' }, { ifAbsent: true })).toBe(true);
    expect(sent[1]?.input['ConditionExpression']).toBe('attribute_not_exists(pk)');
    expect(await table.put({ pk: 'A', sk: 'B' }, { ifAbsent: true })).toBe(false);
    await expect(table.put({ pk: 'A', sk: 'B' }, { ifAbsent: true })).rejects.toThrow('throttled');
  });

  it('updates only an existing item, with sets, removes and conditions', async () => {
    const { client, sent } = fakeClient({}, conditionFailed());
    const table = new DynamoTable('T', client);
    const changed = await table.update(
      { pk: 'A', sk: 'B' },
      { status: 'done', skipped: undefined, ttl: 5 },
      { remove: ['lpk'], ifEquals: { status: 'pending' } },
    );
    expect(changed).toBe(true);
    expect(sent[0]?.input).toEqual({
      TableName: 'T',
      Key: { pk: 'A', sk: 'B' },
      UpdateExpression: 'SET #n0 = :n0, #n1 = :n1 REMOVE #n2',
      ConditionExpression: 'attribute_exists(pk) AND #n3 = :n3',
      ExpressionAttributeNames: { '#n0': 'status', '#n1': 'ttl', '#n2': 'lpk', '#n3': 'status' },
      ExpressionAttributeValues: { ':n0': 'done', ':n1': 5, ':n3': 'pending' },
    });
    expect(await table.update({ pk: 'A', sk: 'B' }, { seen: true })).toBe(false);
  });

  it('queries a partition, following pages until the end', async () => {
    const { client, sent } = fakeClient(
      { Items: [{ pk: 'P', sk: '1' }], LastEvaluatedKey: { pk: 'P', sk: '1' } },
      { Items: [{ pk: 'P', sk: '2' }] },
    );
    const result = await new DynamoTable('T', client).query({ pk: 'P' });
    expect(result).toEqual({
      items: [
        { pk: 'P', sk: '1' },
        { pk: 'P', sk: '2' },
      ],
      cutShort: false,
    });
    expect(sent[0]?.input).toEqual({
      TableName: 'T',
      KeyConditionExpression: '#p = :p',
      ExpressionAttributeNames: { '#p': 'pk' },
      ExpressionAttributeValues: { ':p': 'P' },
      ScanIndexForward: true,
    });
    expect(sent[1]?.input['ExclusiveStartKey']).toEqual({ pk: 'P', sk: '1' });
  });

  it('queries the list index newest first, from a sort key, after an item, up to a limit', async () => {
    const { client, sent } = fakeClient({
      Items: [
        { pk: 'MSG#b', sk: 'MSG' },
        { pk: 'MSG#a', sk: 'MSG' },
      ],
      LastEvaluatedKey: { pk: 'MSG#a' },
    });
    const after = { pk: 'MSG#c', sk: 'MSG', lpk: 'LIST#passed', lsk: '3#c', text: 'not a key' };
    const result = await new DynamoTable('T', client).query({
      pk: 'LIST#passed',
      index: 'list',
      from: '1#',
      newestFirst: true,
      limit: 2,
      after,
    });
    expect(result.items).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.input).toEqual({
      TableName: 'T',
      IndexName: 'list',
      KeyConditionExpression: '#p = :p AND #s >= :from',
      ExpressionAttributeNames: { '#p': 'lpk', '#s': 'lsk' },
      ExpressionAttributeValues: { ':p': 'LIST#passed', ':from': '1#' },
      ScanIndexForward: false,
      Limit: 2,
      ExclusiveStartKey: { pk: 'MSG#c', sk: 'MSG', lpk: 'LIST#passed', lsk: '3#c' },
    });
  });

  it('stops reading pages at the deadline and says so', async () => {
    const { client, sent } = fakeClient(
      { Items: [{ pk: 'P', sk: '1' }], LastEvaluatedKey: { pk: 'P', sk: '1' } },
      { Items: [{ pk: 'P', sk: '2' }] },
    );
    const result = await new DynamoTable('T', client).query({
      pk: 'P',
      deadlineMs: Date.now() - 1,
    });
    expect(result).toEqual({ items: [{ pk: 'P', sk: '1' }], cutShort: true });
    expect(sent).toHaveLength(1);
  });

  it('counts a partition over all its pages without reading the items', async () => {
    const { client, sent } = fakeClient(
      { Count: 3, LastEvaluatedKey: { pk: 'P', sk: '3' } },
      { Count: 2 },
    );
    expect(await new DynamoTable('T', client).count('P')).toBe(5);
    expect(sent[0]?.input['Select']).toBe('COUNT');
  });

  it('deletes by key', async () => {
    const { client, sent } = fakeClient();
    await new DynamoTable('T', client).delete({ pk: 'A', sk: 'B' });
    expect(sent).toEqual([
      { name: 'DeleteCommand', input: { TableName: 'T', Key: { pk: 'A', sk: 'B' } } },
    ]);
  });
});
