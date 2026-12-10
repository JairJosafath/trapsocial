#!/usr/bin/env node
import { processIo, runCli } from './cli.js';

try {
  process.exitCode = await runCli(process.argv.slice(2), process.env, processIo());
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
}
