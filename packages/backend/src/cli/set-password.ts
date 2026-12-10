#!/usr/bin/env node
/**
 * Sets the owner's password: asks for it, hashes it here, and stores only
 * the hash, encrypted, in Parameter Store. Run by the owner after a deploy
 * (docs/setup/aws.md):
 *
 *   npm run set-password -w @socialtrap/backend -- --region eu-west-1
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { SSMClient } from '@aws-sdk/client-ssm';
import { MIN_PASSWORD_LENGTH, hashPassword } from '../password.js';
import { OWNER_PASSWORD_HASH } from '../secrets.js';
import { SsmSecretStore } from '../secrets-ssm.js';

/** Asks a question on the terminal without showing what is typed. */
function ask(question: string): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  return new Promise((resolve) => {
    reader.question(question, (answer) => {
      reader.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      region: { type: 'string' },
      prefix: { type: 'string', default: '/socialtrap' },
    },
  });

  const password = await ask('New password for SocialTrap: ');
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`The password must be at least ${String(MIN_PASSWORD_LENGTH)} characters.`);
  }
  if (process.stdin.isTTY && (await ask('Once more: ')) !== password) {
    throw new Error('The two passwords are not the same.');
  }

  const client = new SSMClient(values.region === undefined ? {} : { region: values.region });
  const store = new SsmSecretStore(values.prefix, client);
  await store.put(OWNER_PASSWORD_HASH, await hashPassword(password), true);
  console.log(`Stored the password's hash in ${values.prefix}/${OWNER_PASSWORD_HASH}.`);
  console.log('Sessions signed in with the old password stay valid until they sign out.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
