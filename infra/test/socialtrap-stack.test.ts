import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { SocialTrapStack, type SocialTrapStackProps } from '../lib/socialtrap-stack.js';

function synth(props: SocialTrapStackProps = {}): Template {
  // No bundling here: the test is about the resources. `cdk synth`, which
  // `npm run build` runs, bundles the real handlers.
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  return Template.fromStack(new SocialTrapStack(app, 'SocialTrap', props));
}

interface Resource {
  Type: string;
  Properties: Record<string, unknown>;
}

describe('the SocialTrap stack', () => {
  let template: Template;
  let resources: Resource[];
  beforeAll(() => {
    template = synth();
    resources = Object.values(template.toJSON()['Resources'] as Record<string, Resource>);
  });

  it('uses only services with a permanent free allowance, and no always-on compute', () => {
    const allowed = new Set([
      'AWS::ApiGatewayV2::Api',
      'AWS::ApiGatewayV2::Integration',
      'AWS::ApiGatewayV2::Route',
      'AWS::ApiGatewayV2::Stage',
      'AWS::DynamoDB::Table',
      'AWS::Events::Rule',
      'AWS::IAM::Policy',
      'AWS::IAM::Role',
      'AWS::Lambda::Function',
      'AWS::Lambda::LayerVersion',
      'AWS::Lambda::Permission',
      'AWS::Logs::LogGroup',
    ]);
    const others = resources.map((r) => r.Type).filter((type) => !allowed.has(type));
    expect(others).toEqual([]);
  });

  it('keeps one table, inside the always-free 25 read and 25 write units', () => {
    template.resourceCountIs('AWS::DynamoDB::Table', 1);
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [
        Match.objectLike({
          IndexName: 'list',
          KeySchema: [
            { AttributeName: 'lpk', KeyType: 'HASH' },
            { AttributeName: 'lsk', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        }),
      ],
    });
    const table = resources.find((r) => r.Type === 'AWS::DynamoDB::Table')?.Properties as {
      BillingMode?: string;
      ProvisionedThroughput: { ReadCapacityUnits: number; WriteCapacityUnits: number };
      GlobalSecondaryIndexes: {
        ProvisionedThroughput: { ReadCapacityUnits: number; WriteCapacityUnits: number };
      }[];
    };
    // On-demand billing has no permanent free allowance.
    expect(table.BillingMode).not.toBe('PAY_PER_REQUEST');
    const throughputs = [
      table.ProvisionedThroughput,
      ...table.GlobalSecondaryIndexes.map((index) => index.ProvisionedThroughput),
    ];
    expect(throughputs.reduce((sum, t) => sum + t.ReadCapacityUnits, 0)).toBeLessThanOrEqual(25);
    expect(throughputs.reduce((sum, t) => sum + t.WriteCapacityUnits, 0)).toBeLessThanOrEqual(25);
  });

  it('lets the table delete items by itself (the 90 days) and keeps it on destroy', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      DeletionProtectionEnabled: true,
    });
    template.hasResource('AWS::DynamoDB::Table', { DeletionPolicy: 'Retain' });
  });

  it('runs ingest, the app API, the watchdog and the web app as Node 22 functions', () => {
    template.resourceCountIs('AWS::Lambda::Function', 4);
    for (const description of ['ingest', 'app API', 'watchdog', 'web app']) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        Description: Match.stringLikeRegexp(description),
        Runtime: 'nodejs22.x',
        Architectures: ['arm64'],
        Handler: 'index.handler',
      });
    }
    template.hasResourceProperties('AWS::Lambda::Function', {
      Description: Match.stringLikeRegexp('ingest'),
      Environment: {
        Variables: {
          TABLE_NAME: Match.anyValue(),
          SECRETS_PREFIX: '/socialtrap',
          APP_ORIGIN: Match.anyValue(),
        },
      },
    });
  });

  it('triggers the watchdog on a schedule', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(5 minutes)',
      State: 'ENABLED',
      Targets: [Match.objectLike({ Arn: Match.anyValue() })],
    });
  });

  it('routes ingest, the API and the web app through one HTTP API with a request ceiling', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', { ProtocolType: 'HTTP' });
    const routes = resources
      .filter((r) => r.Type === 'AWS::ApiGatewayV2::Route')
      .map((r) => r.Properties['RouteKey'])
      .sort();
    expect(routes).toEqual([
      'ANY /app/{proxy+}',
      'ANY /auth/{proxy+}',
      'ANY /relay/{proxy+}',
      'GET /',
      'GET /{proxy+}',
      'HEAD /',
      'HEAD /{proxy+}',
      'POST /relay/envelopes',
    ]);
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AutoDeploy: true,
      DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
    });
    // No route asks API Gateway for authorisation: the handlers check the
    // session token and the relay secret themselves.
    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 0);
  });

  it('gives the functions the table and the secrets under their prefix, nothing wider', () => {
    const statements = resources
      .filter((r) => r.Type === 'AWS::IAM::Policy')
      .flatMap(
        (r) =>
          (
            r.Properties['PolicyDocument'] as {
              Statement: { Action: string | string[]; Resource: unknown }[];
            }
          ).Statement,
      );
    const actions = new Set(statements.flatMap((s) => s.Action));
    for (const action of actions) expect(action).toMatch(/^(dynamodb|ssm):/);
    expect(actions).toContain('ssm:GetParameter');
    expect(actions).toContain('ssm:PutParameter');
    for (const statement of statements) {
      expect(JSON.stringify(statement.Resource)).not.toBe('"*"');
      if (String(statement.Action).includes('ssm:')) {
        expect(JSON.stringify(statement.Resource)).toContain(':parameter/socialtrap/*');
      }
    }
    // The web app's function reads only its own files.
    template.resourceCountIs('AWS::IAM::Policy', 3);
  });

  it('keeps logs for a month', () => {
    template.resourceCountIs('AWS::Logs::LogGroup', 4);
    template.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
  });

  it('tells the owner the address after a deploy', () => {
    template.hasOutput('AppUrl', {});
    template.hasOutput('SecretsPrefix', { Value: '/socialtrap' });
  });
});

describe('settings', () => {
  it('takes the region as a setting and is region-free without one', () => {
    const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
    expect(new SocialTrapStack(app, 'A', { env: { region: 'eu-west-1' } }).region).toBe(
      'eu-west-1',
    );
    expect(JSON.stringify(synth().toJSON())).not.toMatch(/\b(us|eu|ap|sa|ca|me|af)-[a-z]+-\d\b/);
  });

  it('answers browsers on other origins only when told which', () => {
    const [api] = Object.values(
      synth().findResources('AWS::ApiGatewayV2::Api') as Record<string, Resource>,
    );
    expect(api?.Properties['CorsConfiguration']).toBeUndefined();
    synth({ corsOrigins: ['http://localhost:5173'] }).hasResourceProperties(
      'AWS::ApiGatewayV2::Api',
      {
        CorsConfiguration: {
          AllowOrigins: ['http://localhost:5173'],
          AllowHeaders: ['authorization', 'content-type'],
        },
      },
    );
  });

  it('deploys the web app’s build output when there is one, else a placeholder page', () => {
    synth({ webDist: '/nowhere/packages/web/dist' }).hasOutput('WebApp', {
      Value: Match.stringLikeRegexp('placeholder'),
    });
    const dist = mkdtempSync(join(tmpdir(), 'socialtrap-web-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>test</title>');
    const built = synth({ webDist: dist });
    built.hasOutput('WebApp', { Value: 'packages/web/dist' });
    built.resourceCountIs('AWS::Lambda::LayerVersion', 1);
  });
});
