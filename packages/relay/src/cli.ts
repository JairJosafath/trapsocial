/**
 * The relay's command line:
 *
 *   socialtrap-relay            run the relay (the default; what the container does)
 *   socialtrap-relay pair CODE  pair with the backend, using the code the app shows
 *   socialtrap-relay status     say whether it is paired and what is queued
 *
 * Environment: `SOCIALTRAP_DATA_DIR` (default `./data`), `SOCIALTRAP_API_URL`
 * (the backend's base URL), `SOCIALTRAP_TEST_SOURCE_SECONDS` (development).
 */
import { createInterface } from 'node:readline/promises';
import { ApiClient } from './api-client.js';
import { consoleLogger, type Logger } from './log.js';
import { pairRelay, PairingError } from './pairing.js';
import { DiskQueue } from './queue.js';
import { dataPaths, Relay } from './relay.js';
import { normaliseApiUrl, SettingsStore } from './settings.js';
import { createSources, type Environment } from './sources/index.js';
import { RELAY_VERSION } from './version.js';
import { SERVICE_NAME } from './index.js';

export interface CliIo {
  /** Prints a line for the person at the terminal. */
  print(line: string): void;
  /** Asks the person a question; undefined when nobody can answer. */
  ask(question: string): Promise<string | undefined>;
  log: Logger;
  api: ApiClient;
  /** Resolves when the process is asked to stop. */
  untilStopped(): Promise<void>;
}

const USAGE = `Usage: socialtrap-relay [run | pair [CODE] | status]`;

/** Runs one command and returns the process's exit code. */
export async function runCli(
  args: readonly string[],
  env: Environment,
  io: CliIo,
): Promise<number> {
  const [command = 'run', ...rest] = args;
  const dataDir = env['SOCIALTRAP_DATA_DIR'] ?? './data';
  const envUrl = env['SOCIALTRAP_API_URL'];
  let apiUrl: string | undefined;
  if (envUrl !== undefined && envUrl.trim() !== '') {
    apiUrl = normaliseApiUrl(envUrl);
    if (apiUrl === undefined) {
      io.print('SOCIALTRAP_API_URL must look like https://example.com/path.');
      return 2;
    }
  }

  switch (command) {
    case 'run':
      return run(dataDir, apiUrl, env, io);
    case 'pair':
      return pair(dataDir, apiUrl, rest[0], io);
    case 'status':
      return status(dataDir, apiUrl, io);
    default:
      io.print(USAGE);
      return 2;
  }
}

async function run(
  dataDir: string,
  apiUrl: string | undefined,
  env: Environment,
  io: CliIo,
): Promise<number> {
  io.log.info(`${SERVICE_NAME} ${RELAY_VERSION} starting; data in ${dataDir}`);
  const sources = createSources(env);
  if (sources.length === 0) {
    io.log.info('no sources are switched on; the relay only reports that it is alive');
  }
  const relay = await Relay.create({ dataDir, sources, apiUrl, api: io.api, log: io.log });
  await relay.start();
  await io.untilStopped();
  io.log.info('stopping');
  await relay.stop();
  io.log.info(`stopped; ${String(relay.queued)} envelopes stay queued on disk`);
  return 0;
}

async function pair(
  dataDir: string,
  envUrl: string | undefined,
  codeArgument: string | undefined,
  io: CliIo,
): Promise<number> {
  const store = new SettingsStore(dataPaths(dataDir).settings);
  const stored = await store.read();
  const apiUrl =
    envUrl ??
    stored.apiUrl ??
    (await io.ask('Address of the backend (the API URL from the AWS setup guide): '));
  if (apiUrl === undefined || apiUrl.trim() === '') {
    io.print('The address of the backend is needed: set SOCIALTRAP_API_URL.');
    return 2;
  }
  const code = codeArgument ?? (await io.ask('Pairing code from the app (Settings, Relay): '));
  if (code === undefined || code.trim() === '') {
    io.print('A pairing code is needed: socialtrap-relay pair CODE');
    return 2;
  }
  try {
    await pairRelay({ api: io.api, store, apiUrl, code });
  } catch (error) {
    if (!(error instanceof PairingError)) throw error;
    io.print(error.message);
    return 1;
  }
  io.print('Paired. A running relay picks this up within a few seconds.');
  return 0;
}

async function status(dataDir: string, envUrl: string | undefined, io: CliIo): Promise<number> {
  const paths = dataPaths(dataDir);
  const settings = await new SettingsStore(paths.settings).read();
  const queue = await DiskQueue.open(paths.queue, paths.rejected);
  const apiUrl = envUrl ?? settings.apiUrl;
  io.print(`Version:  ${RELAY_VERSION}`);
  io.print(`Backend:  ${apiUrl ?? 'not set'}`);
  io.print(`Paired:   ${settings.secret === undefined ? 'no' : 'yes'}`);
  io.print(`Queued:   ${String(queue.size)}`);
  io.print(`Rejected: ${String(await queue.rejectedCount())}`);
  return 0;
}

/** The real terminal, network and signals. */
export function processIo(): CliIo {
  return {
    print: (line) => {
      process.stdout.write(`${line}\n`);
    },
    ask: async (question) => {
      if (!process.stdin.isTTY) return undefined;
      const readline = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await readline.question(question);
      } finally {
        readline.close();
      }
    },
    log: consoleLogger(),
    api: new ApiClient(),
    untilStopped: () =>
      new Promise<void>((resolve) => {
        process.once('SIGTERM', resolve);
        process.once('SIGINT', resolve);
      }),
  };
}
