/** Lambda entry point: serves the web app's files from the layer they are deployed in. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LambdaHttpEvent, LambdaHttpResult } from '../http.js';
import { serveSite } from '../site.js';

async function read(path: string): Promise<Uint8Array | undefined> {
  try {
    // `path` comes out of `sitePath`, which lets nothing leave the directory.
    return await readFile(join(process.env['SITE_DIR'] ?? '/opt', path));
  } catch {
    return undefined;
  }
}

export function handler(event: LambdaHttpEvent): Promise<LambdaHttpResult> {
  return serveSite(event.requestContext?.http?.method ?? 'GET', event.rawPath ?? '/', read);
}
