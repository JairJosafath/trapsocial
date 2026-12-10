/**
 * What the relay keeps about itself on the Pi: where the backend is and the
 * secret it got when it was paired. One small JSON file on the data volume,
 * readable by the relay's user only.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface RelaySettings {
  /** The backend's base URL, without a trailing slash. */
  apiUrl?: string;
  /** The relay secret from pairing. */
  secret?: string;
}

export class SettingsStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  get path(): string {
    return this.#path;
  }

  /** The stored settings; empty when the file does not exist or is not readable as settings. */
  async read(): Promise<RelaySettings> {
    let text: string;
    try {
      text = await readFile(this.#path, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return {};
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {};
    }
    if (typeof parsed !== 'object' || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    const settings: RelaySettings = {};
    if (typeof record['apiUrl'] === 'string' && record['apiUrl'] !== '') {
      settings.apiUrl = record['apiUrl'];
    }
    if (typeof record['secret'] === 'string' && record['secret'] !== '') {
      settings.secret = record['secret'];
    }
    return settings;
  }

  /** Replaces the stored settings; the file is swapped in whole. */
  async write(settings: RelaySettings): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temporary = `${this.#path}.tmp`;
    await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.#path);
  }
}

export function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * Checks and tidies a base URL: `https://…` (or `http://` for a development
 * machine), without a trailing slash. Returns undefined for anything else.
 */
export function normaliseApiUrl(input: string): string | undefined {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    return undefined;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
