import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { CorsHttpMethod, HttpApi, HttpMethod, HttpStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { AttributeType, BillingMode, ProjectionType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Code, LayerVersion, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, type NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';

const path = (relative: string): string =>
  fileURLToPath(new URL(`../../${relative}`, import.meta.url));

// From the compiled file (infra/dist/lib) and from the source (infra/lib)
// alike, the repository root is where package-lock.json is.
const ROOT = existsSync(path('package-lock.json')) ? path('') : path('../');
const fromRoot = (relative: string): string => `${ROOT}${relative}`;

export interface SocialTrapStackProps extends StackProps {
  /**
   * The directory with the web app's build output. When it does not exist
   * (the web app was not built), a placeholder page is deployed instead.
   */
  webDist?: string;
  /**
   * Other origins that may call the API from a browser, for developing the
   * web app against a deployed backend (for example `http://localhost:5173`).
   * The deployed web app is served from the API's own address and needs none.
   */
  corsOrigins?: string[];
}

/** How often the watchdog looks at the relay's last heartbeat. */
export const WATCHDOG_EVERY_MINUTES = 5;

/**
 * Everything SocialTrap runs on AWS (design 5.10). Only services with a
 * permanent free allowance at one person's volume, and no always-on compute:
 * Lambda, DynamoDB with provisioned capacity inside the always-free 25 units,
 * an EventBridge schedule, Parameter Store for secrets, CloudWatch Logs, and
 * the API Gateway HTTP API the design asks for.
 */
export class SocialTrapStack extends Stack {
  constructor(scope: Construct, id: string, props: SocialTrapStackProps = {}) {
    super(scope, id, props);

    // --- storage ------------------------------------------------------------
    // One table for everything (see packages/backend/src/table.ts). The
    // always-free allowance is 25 read and 25 write units across the
    // account; table and index together stay inside it.
    const table = new Table(this, 'Table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      sortKey: { name: 'sk', type: AttributeType.STRING },
      billingMode: BillingMode.PROVISIONED,
      readCapacity: 13,
      writeCapacity: 13,
      // Raw payloads and messages delete themselves 90 days after they
      // arrived (design 5.4); sessions and commands when they are over.
      timeToLiveAttribute: 'ttl',
      // The table is the owner's data: `cdk destroy` leaves it in place.
      removalPolicy: RemovalPolicy.RETAIN,
      deletionProtection: true,
    });
    // The message lists, newest first: "passed" and "everything else".
    table.addGlobalSecondaryIndex({
      indexName: 'list',
      partitionKey: { name: 'lpk', type: AttributeType.STRING },
      sortKey: { name: 'lsk', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
      readCapacity: 12,
      writeCapacity: 12,
    });

    // --- secrets ------------------------------------------------------------
    // SecureString parameters under one prefix: the owner's password hash
    // (written by `set-password`), and the Web Push keys and the data key
    // the backend creates for itself. Standard parameters cost nothing and
    // are encrypted with the account's AWS-managed key for Parameter Store.
    const secretsPrefix = `/${this.stackName.toLowerCase()}`;
    const secretsAccess = new PolicyStatement({
      actions: ['ssm:GetParameter', 'ssm:PutParameter'],
      resources: [
        this.formatArn({
          service: 'ssm',
          resource: 'parameter',
          resourceName: `${secretsPrefix.slice(1)}/*`,
        }),
      ],
    });

    // --- the API ------------------------------------------------------------
    const corsOrigins = props.corsOrigins ?? [];
    const api = new HttpApi(this, 'Api', {
      description: 'SocialTrap: the relay, the app API and the web app',
      createDefaultStage: false,
      ...(corsOrigins.length > 0
        ? {
            corsPreflight: {
              allowOrigins: corsOrigins,
              allowMethods: [CorsHttpMethod.ANY],
              allowHeaders: ['authorization', 'content-type'],
              maxAge: Duration.hours(1),
            },
          }
        : {}),
    });
    new HttpStage(this, 'Stage', {
      httpApi: api,
      stageName: '$default',
      autoDeploy: true,
      // A ceiling on what a stranger hammering the address can cost. One
      // person's use is a few requests a second at the very most.
      throttle: { rateLimit: 20, burstLimit: 40 },
    });

    // --- the functions ------------------------------------------------------
    const environment = {
      TABLE_NAME: table.tableName,
      SECRETS_PREFIX: secretsPrefix,
      // The web app is served from the API's own address.
      APP_ORIGIN: api.apiEndpoint,
    };
    const lambda = (
      name: string,
      entry: string,
      description: string,
      overrides: Partial<NodejsFunctionProps> = {},
    ): NodejsFunction =>
      new NodejsFunction(this, name, {
        description,
        entry: fromRoot(`packages/backend/src/handlers/${entry}.ts`),
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        memorySize: 256,
        timeout: Duration.seconds(29),
        environment,
        depsLockFilePath: fromRoot('package-lock.json'),
        projectRoot: ROOT,
        bundling: {
          minify: true,
          sourceMap: false,
          // The AWS SDK is bundled, so the code runs with the version the
          // lockfile names and not whatever the runtime ships that day.
          externalModules: [],
          // Read the shared code from source: no build of packages/core needed.
          esbuildArgs: { '--alias:@socialtrap/core': fromRoot('packages/core/src/index.ts') },
        },
        logGroup: new LogGroup(this, `${name}Logs`, {
          retention: RetentionDays.ONE_MONTH,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
        ...overrides,
      });

    const ingest = lambda('Ingest', 'ingest', 'SocialTrap ingest: POST /relay/envelopes', {
      // A full batch is 25 envelopes of 256 KiB, parsed and compressed.
      memorySize: 512,
    });
    const appApi = lambda('AppApi', 'api', 'SocialTrap app API and relay endpoints');
    const watchdog = lambda('Watchdog', 'watchdog', 'SocialTrap watchdog (design 5.6)', {
      timeout: Duration.seconds(60),
    });
    for (const fn of [ingest, appApi, watchdog]) {
      table.grantReadWriteData(fn);
      fn.addToRolePolicy(secretsAccess);
    }

    // The web app's files travel in a layer and are served by a function:
    // static hosting without S3, which has no permanent free allowance.
    const webDist =
      props.webDist !== undefined && existsSync(props.webDist) ? props.webDist : undefined;
    const site = lambda('Site', 'site', 'SocialTrap web app (static files)', {
      memorySize: 128,
      timeout: Duration.seconds(10),
      environment: { SITE_DIR: '/opt' },
      layers: [
        new LayerVersion(this, 'SiteFiles', {
          description: 'The build output of packages/web',
          code: Code.fromAsset(webDist ?? fromRoot('infra/placeholder-site')),
        }),
      ],
    });

    // --- routes -------------------------------------------------------------
    const appIntegration = new HttpLambdaIntegration('AppApiIntegration', appApi);
    api.addRoutes({
      path: '/relay/envelopes',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('IngestIntegration', ingest),
    });
    for (const prefix of ['/auth', '/app', '/relay']) {
      api.addRoutes({
        path: `${prefix}/{proxy+}`,
        methods: [HttpMethod.ANY],
        integration: appIntegration,
      });
    }
    // Everything else is the web app.
    api.addRoutes({
      path: '/{proxy+}',
      methods: [HttpMethod.GET, HttpMethod.HEAD],
      integration: new HttpLambdaIntegration('SiteIntegration', site),
    });
    api.addRoutes({
      path: '/',
      methods: [HttpMethod.GET, HttpMethod.HEAD],
      integration: new HttpLambdaIntegration('SiteRootIntegration', site),
    });

    // --- the watchdog's schedule -------------------------------------------
    new Rule(this, 'WatchdogSchedule', {
      description: 'Runs the SocialTrap watchdog',
      schedule: Schedule.rate(Duration.minutes(WATCHDOG_EVERY_MINUTES)),
      targets: [new LambdaFunction(watchdog, { retryAttempts: 0 })],
    });

    // --- what the owner needs after a deploy --------------------------------
    new CfnOutput(this, 'AppUrl', {
      description: 'Open this on the iPhone. It is also the base URL of the API.',
      value: api.apiEndpoint,
    });
    new CfnOutput(this, 'SecretsPrefix', {
      description: 'Pass this to set-password as --prefix if it is not /socialtrap.',
      value: secretsPrefix,
    });
    new CfnOutput(this, 'WebApp', {
      description: 'Whether the web app was built when this was synthesised.',
      value:
        webDist === undefined
          ? 'placeholder page (packages/web was not built)'
          : 'packages/web/dist',
    });
  }
}
