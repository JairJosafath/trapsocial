import { GetParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import type { SecretStore } from './secrets.js';

const named = (error: unknown, name: string): boolean =>
  error instanceof Error && error.name === name;

/**
 * Secrets as SecureString parameters in Systems Manager Parameter Store,
 * under one prefix (`/socialtrap/…`). Standard parameters are free, and they
 * are encrypted with the account's AWS-managed key for Parameter Store.
 */
export class SsmSecretStore implements SecretStore {
  constructor(
    private readonly prefix: string,
    private readonly client: SSMClient = new SSMClient({}),
  ) {}

  async get(name: string): Promise<string | undefined> {
    try {
      const out = await this.client.send(
        new GetParameterCommand({ Name: `${this.prefix}/${name}`, WithDecryption: true }),
      );
      return out.Parameter?.Value;
    } catch (error) {
      if (named(error, 'ParameterNotFound')) return undefined;
      throw error;
    }
  }

  async create(name: string, value: string): Promise<boolean> {
    try {
      await this.put(name, value, false);
      return true;
    } catch (error) {
      if (named(error, 'ParameterAlreadyExists')) return false;
      throw error;
    }
  }

  /** Writes a value; with `overwrite`, also over an existing one. */
  async put(name: string, value: string, overwrite: boolean): Promise<void> {
    await this.client.send(
      new PutParameterCommand({
        Name: `${this.prefix}/${name}`,
        Value: value,
        Type: 'SecureString',
        Overwrite: overwrite,
      }),
    );
  }
}
