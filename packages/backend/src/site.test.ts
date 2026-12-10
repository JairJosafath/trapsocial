import { describe, expect, it } from 'vitest';
import { serveSite, sitePath, type ReadSiteFile } from './site.js';

const FILES: Record<string, string> = {
  'index.html': '<!doctype html><title>SocialTrap</title>',
  'sw.js': 'self.addEventListener("push", () => {});',
  'manifest.webmanifest': '{}',
  'assets/index-abc123.js': 'console.log(1)',
  'icons/icon-192.png': '\u0089PNG',
};
const read: ReadSiteFile = (path) =>
  Promise.resolve(path in FILES ? Buffer.from(FILES[path] ?? '', 'latin1') : undefined);
const text = (body: string | undefined) => Buffer.from(body ?? '', 'base64').toString('latin1');

describe('serving the web app', () => {
  it('serves the page at the root, checked again on every load', async () => {
    const response = await serveSite('GET', '/', read);
    expect(response.statusCode).toBe(200);
    expect(response.isBase64Encoded).toBe(true);
    expect(text(response.body)).toBe(FILES['index.html']);
    expect(response.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
  });

  it('serves files with their type; hashed assets may be kept for good', async () => {
    const asset = await serveSite('GET', '/assets/index-abc123.js', read);
    expect(asset.headers).toMatchObject({
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    expect((await serveSite('GET', '/sw.js', read)).headers['cache-control']).toBe('no-cache');
    expect((await serveSite('GET', '/manifest.webmanifest', read)).headers['content-type']).toBe(
      'application/manifest+json; charset=utf-8',
    );
    const icon = await serveSite('GET', '/icons/icon-192.png', read);
    expect(icon.headers['content-type']).toBe('image/png');
    expect(text(icon.body)).toBe(FILES['icons/icon-192.png']);
  });

  it('serves the page for an address of the app, and 404 for a file that is not there', async () => {
    expect(text((await serveSite('GET', '/settings/rules', read)).body)).toBe(FILES['index.html']);
    expect((await serveSite('GET', '/assets/missing.js', read)).statusCode).toBe(404);
    expect((await serveSite('GET', '/favicon.ico', read)).statusCode).toBe(404);
  });

  it('lets nothing leave the site’s directory', async () => {
    const seen: string[] = [];
    const spy: ReadSiteFile = (path) => {
      seen.push(path);
      return read(path);
    };
    for (const path of [
      '/../etc/passwd',
      '/%2e%2e/secret',
      '/a/%2E%2E/%2E%2E/b',
      '/..%5c..%5cx',
      '/%00',
      '/%zz',
    ]) {
      expect((await serveSite('GET', path, spy)).statusCode, path).toBe(404);
    }
    expect(seen).toEqual([]);
    expect(sitePath('//assets//x.js')).toBe('assets/x.js');
  });

  it('answers only GET and HEAD', async () => {
    expect((await serveSite('POST', '/', read)).statusCode).toBe(405);
    expect((await serveSite('HEAD', '/', read)).statusCode).toBe(200);
  });
});
