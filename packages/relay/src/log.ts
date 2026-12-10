/**
 * The relay's log: one line per event on standard output, which Docker keeps.
 * Never pass a secret, a password or message content to it.
 */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export function consoleLogger(write: (line: string) => void = defaultWrite): Logger {
  const line = (level: string, message: string): void => {
    write(`${new Date().toISOString()} ${level} ${message}`);
  };
  return {
    info: (message) => {
      line('info ', message);
    },
    warn: (message) => {
      line('warn ', message);
    },
    error: (message) => {
      line('error', message);
    },
  };
}

function defaultWrite(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** A logger that says nothing, for tests. */
export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** What went wrong, as one line, for the log. */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
