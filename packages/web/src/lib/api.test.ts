import { ROUTES, type RouteName } from '@socialtrap/core';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, buildRequest, createApi, errorText, type FetchLike } from './api.js';

function respond(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function apiWith(fetch: FetchLike, token: string | null = 'token-1') {
  const onUnauthorized = vi.fn();
  const api = createApi({
    baseUrl: 'https://api.invalid',
    fetch,
    getToken: () => token,
    onUnauthorized,
  });
  return { api, onUnauthorized };
}

describe('buildRequest', () => {
  it('takes method and path from the contract', () => {
    expect(buildRequest('status')).toEqual({ method: 'GET', path: '/app/status' });
    expect(buildRequest('reorderRules')).toEqual({ method: 'PUT', path: '/app/rules/order' });
  });

  it('percent-encodes path parameters: group ids contain @', () => {
    expect(
      buildRequest('updateGroup', { params: { platform: 'whatsapp', id: '1203630@g.us' } }).path,
    ).toBe('/app/groups/whatsapp/1203630%40g.us');
    expect(buildRequest('getMessage', { params: { key: 'email~a@b.example~<1/2>' } }).path).toBe(
      '/app/messages/email~a%40b.example~%3C1%2F2%3E',
    );
  });

  it('adds the query and leaves out what is undefined', () => {
    expect(
      buildRequest('listMessages', { query: { list: 'passed', limit: 20, cursor: undefined } })
        .path,
    ).toBe('/app/messages?list=passed&limit=20');
  });

  it('refuses a route whose parameter is missing', () => {
    expect(() => buildRequest('deleteRule')).toThrow(/id/);
  });

  it('knows every route of the contract', () => {
    for (const name of Object.keys(ROUTES) as RouteName[]) {
      const params = { key: 'k', id: 'i', platform: 'email' };
      expect(buildRequest(name, { params }).path.startsWith('/')).toBe(true);
    }
  });
});

describe('the client', () => {
  it('sends the session token as a bearer token and JSON bodies', async () => {
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(respond(200, { unseenPassed: 0 })));
    const { api } = apiWith(fetch);
    await api.markSeen({ keys: ['a'] });
    expect(fetch).toHaveBeenCalledWith('https://api.invalid/app/messages/seen', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-1', 'Content-Type': 'application/json' },
      body: '{"keys":["a"]}',
    });
  });

  it('sends no token with sign-in', async () => {
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(respond(200, { token: 't', expiresAt: 1 })),
    );
    const { api } = apiWith(fetch, 'stale');
    await api.signIn('pw');
    expect(fetch.mock.calls[0]?.[1]?.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('returns nothing for 204', async () => {
    const { api } = apiWith(() => Promise.resolve(respond(204)));
    await expect(api.deleteRule('r-1')).resolves.toBeUndefined();
  });

  it('turns an error body into an ApiError with its problems', async () => {
    const body = {
      error: { code: 'invalid', message: 'no', problems: ['name must be a non-empty string'] },
    };
    const { api, onUnauthorized } = apiWith(() => Promise.resolve(respond(400, body)));
    const error = await api.createPerson({ name: '', identities: [] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'invalid', status: 400, problems: body.error.problems });
    expect(errorText(error)).toBe('That was not accepted. name must be a non-empty string.');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('on 401 anywhere tells the app to drop its token', async () => {
    const body = { error: { code: 'unauthorized', message: 'expired' } };
    const { api, onUnauthorized } = apiWith(() => Promise.resolve(respond(401, body)));
    await expect(api.status()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it('a wrong password is a 401 that drops nothing', async () => {
    const body = { error: { code: 'unauthorized', message: 'wrong password' } };
    const { api, onUnauthorized } = apiWith(() => Promise.resolve(respond(401, body)));
    await expect(api.signIn('nope')).rejects.toMatchObject({ code: 'unauthorized' });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('treats an error without the contract body like internal', async () => {
    const { api } = apiWith(() =>
      Promise.resolve(new Response('<html>Bad Gateway</html>', { status: 502 })),
    );
    await expect(api.status()).rejects.toMatchObject({ code: 'internal', status: 502 });
  });

  it('reports a request that got no answer as a network error', async () => {
    const { api } = apiWith(() => Promise.reject(new TypeError('Failed to fetch')));
    const error = await api.status().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'network' });
    expect(errorText(error)).toMatch(/No connection/);
  });
});
