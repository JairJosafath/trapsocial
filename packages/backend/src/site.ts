/**
 * Serving the web app's build output (static files) from a Lambda, so the
 * app needs no storage service of its own. Pure apart from the `read`
 * function it is given.
 */
import type { LambdaHttpResult } from './http.js';

const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
};

/** Reads a file of the site by its path below the site's root; undefined if there is none. */
export type ReadSiteFile = (path: string) => Promise<Uint8Array | undefined>;

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
} as const;

/** The file path a request path names, or undefined for one that must not be served. */
export function sitePath(requestPath: string): string | undefined {
  let path: string;
  try {
    path = decodeURIComponent(requestPath);
  } catch {
    return undefined;
  }
  const segments = path.split('/').filter((segment) => segment !== '');
  if (segments.some((s) => s === '..' || s === '.' || s.includes('\\') || s.includes('\0'))) {
    return undefined;
  }
  return segments.length === 0 ? 'index.html' : segments.join('/');
}

function fileResponse(path: string, content: Uint8Array): LambdaHttpResult {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  // Vite puts a content hash in the name of everything under assets/, so
  // those can be kept for good. Everything else (the page, the service
  // worker, the manifest) is checked again on every load.
  const cacheControl = path.startsWith('assets/')
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';
  return {
    statusCode: 200,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': TYPES[extension] ?? 'application/octet-stream',
      'cache-control': cacheControl,
    },
    body: Buffer.from(content).toString('base64'),
    isBase64Encoded: true,
  };
}

const notFound = (): LambdaHttpResult => ({
  statusCode: 404,
  headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' },
  body: 'Not found',
});

/**
 * Answers a GET for a file of the site. A path that names no file and does
 * not look like a file (no extension) gets the page, so the app's own
 * addresses work when opened directly.
 */
export async function serveSite(
  method: string,
  requestPath: string,
  read: ReadSiteFile,
): Promise<LambdaHttpResult> {
  if (method !== 'GET' && method !== 'HEAD') {
    return { statusCode: 405, headers: { ...SECURITY_HEADERS, allow: 'GET, HEAD' } };
  }
  const path = sitePath(requestPath);
  if (path === undefined) return notFound();
  const content = await read(path);
  if (content) return fileResponse(path, content);
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  if (lastSegment.includes('.')) return notFound();
  const page = await read('index.html');
  return page ? fileResponse('index.html', page) : notFound();
}
