import type { SSMClient } from '@aws-sdk/client-ssm';
import { describe, expect, it } from 'vitest';
import { SsmSecretStore } from './secrets-ssm.js';

function fakeClient(...answers: unknown[]) {
  const sent: { name: string; input: unknown }[] = [];
  const send = (command: { constructor: { name: string }; input: unknown }) => {
    sent.push({ name: command.constructor.name, input: command.input });
    const answer = answers.shift() ?? {};
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { client: { send } as unknown as SSMClient, sent };
}

function named(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

describe('secrets in Parameter Store', () => {
  it('reads a decrypted SecureString under the prefix; a missing one is undefined', async () => {
    const { client, sent } = fakeClient({ Parameter: { Value: 'v' } }, named('ParameterNotFound'));
    const store = new SsmSecretStore('/socialtrap', client);
    expect(await store.get('data-key')).toBe('v');
    expect(await store.get('vapid-keys')).toBeUndefined();
    expect(sent[0]).toEqual({
      name: 'GetParameterCommand',
      input: { Name: '/socialtrap/data-key', WithDecryption: true },
    });
  });

  it('creates an encrypted parameter without overwriting an existing one', async () => {
    const { client, sent } = fakeClient({}, named('ParameterAlreadyExists'), named('AccessDenied'));
    const store = new SsmSecretStore('/socialtrap', client);
    expect(await store.create('data-key', 'v')).toBe(true);
    expect(await store.create('data-key', 'w')).toBe(false);
    await expect(store.create('data-key', 'x')).rejects.toThrow('AccessDenied');
    expect(sent[0]).toEqual({
      name: 'PutParameterCommand',
      input: { Name: '/socialtrap/data-key', Value: 'v', Type: 'SecureString', Overwrite: false },
    });
  });
});
