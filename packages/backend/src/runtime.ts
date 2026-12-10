/** The real `Deps` of a Lambda, built once per container from its environment. */
import type { Deps } from './deps.js';
import { WebPushSender } from './push-webpush.js';
import { Secrets } from './secrets.js';
import { SsmSecretStore } from './secrets-ssm.js';
import { DynamoTable } from './table-dynamo.js';

function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

function log(event: string, details: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...details }));
}

let deps: Deps | undefined;

/**
 * Reads `TABLE_NAME` (the DynamoDB table), `SECRETS_PREFIX` (where in
 * Parameter Store the secrets are) and `APP_ORIGIN` (the web app's address,
 * which Web Push gives the push service as the sender's contact).
 */
export function runtimeDeps(): Deps {
  if (!deps) {
    const secrets = new Secrets(new SsmSecretStore(env('SECRETS_PREFIX')));
    deps = {
      table: new DynamoTable(env('TABLE_NAME')),
      secrets,
      push: new WebPushSender(secrets, env('APP_ORIGIN'), log),
      now: () => Math.floor(Date.now() / 1000),
      log,
    };
  }
  return deps;
}
