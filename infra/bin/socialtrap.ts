import { fileURLToPath } from 'node:url';
import { PRODUCT_NAME } from '@socialtrap/core';
import { App } from 'aws-cdk-lib';
import { SocialTrapStack } from '../lib/socialtrap-stack.js';

const app = new App();

/** A setting from `cdk … -c name=value`, or from the environment. */
function setting(name: string, variable: string): string | undefined {
  const value: unknown = app.node.tryGetContext(name) ?? process.env[variable];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

// The region is the owner's choice (design 8): `-c region=eu-west-1`, or
// whatever the AWS CLI is set to. `cdk synth` works without either.
const region = setting('region', 'CDK_DEFAULT_REGION');
const account = process.env['CDK_DEFAULT_ACCOUNT'];
const corsOrigins = setting('corsOrigins', 'SOCIALTRAP_CORS_ORIGINS');

new SocialTrapStack(app, PRODUCT_NAME, {
  description: 'SocialTrap: one quiet inbox. Ingest, app API, watchdog and the web app.',
  ...(region === undefined
    ? {}
    : { env: { region, ...(account === undefined ? {} : { account }) } }),
  // From infra/dist/bin, where this file runs, to packages/web/dist.
  webDist: fileURLToPath(new URL('../../../packages/web/dist', import.meta.url)),
  ...(corsOrigins === undefined
    ? {}
    : {
        corsOrigins: corsOrigins
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      }),
});
