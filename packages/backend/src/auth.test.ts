import type { SignInResponse } from '@socialtrap/core';
import { ROUTES, type RouteName } from '@socialtrap/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { SESSION_SECONDS } from './auth.js';
import { hashPassword, verifyPassword } from './password.js';
import { handleRequest } from './router.js';
import { Harness, PASSWORD, ready } from './testing/harness.js';

const DAY = 24 * 60 * 60;
let h: Harness;

beforeEach(async () => {
  h = new Harness();
  await h.setPassword();
});

const signIn = (password: unknown) => h.call('signIn', { body: { password }, as: 'nobody' });

describe('the owner signs in with one password', () => {
  it('exchanges the password for a token that lasts 90 days', async () => {
    const response = await signIn(PASSWORD);
    expect(response.status).toBe(200);
    const body = response.body as SignInResponse;
    expect(body.expiresAt).toBe(h.time + SESSION_SECONDS);
    expect(body.token.length).toBeGreaterThanOrEqual(43);

    h.token = body.token;
    expect((await h.call('status')).status).toBe(200);
  });

  it('stores neither the password nor the token', async () => {
    const { token } = (await signIn(PASSWORD)).body as SignInResponse;
    const stored = JSON.stringify([h.table.dump(), [...h.secretStore.values]]);
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain(token);
  });

  it('answers 401 for a wrong password and 400 for none', async () => {
    const wrong = await signIn('wrong');
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ error: { code: 'unauthorized' } });
    expect((await signIn('')).status).toBe(400);
    expect((await signIn(undefined)).status).toBe(400);
  });

  it('answers 409 while no password has been set', async () => {
    h.secretStore.values.clear();
    const response = await signIn(PASSWORD);
    expect(response.status).toBe(409);
  });

  it('locks sign-in for 15 minutes after 5 wrong passwords, also for the right one', async () => {
    for (let i = 0; i < 5; i++) expect((await signIn('wrong')).status).toBe(401);
    expect((await signIn(PASSWORD)).status).toBe(429);
    h.advance(15 * 60 - 1);
    expect((await signIn(PASSWORD)).status).toBe(429);
    h.advance(1);
    expect((await signIn(PASSWORD)).status).toBe(200);
  });

  it('does not lock when the wrong passwords are spread over more than 15 minutes', async () => {
    for (let i = 0; i < 8; i++) {
      expect((await signIn('wrong')).status).toBe(401);
      h.advance(4 * 60);
    }
    expect((await signIn(PASSWORD)).status).toBe(200);
  });

  it('forgets wrong passwords after a right one', async () => {
    for (let i = 0; i < 4; i++) await signIn('wrong');
    expect((await signIn(PASSWORD)).status).toBe(200);
    for (let i = 0; i < 4; i++) await signIn('wrong');
    expect((await signIn(PASSWORD)).status).toBe(200);
  });
});

describe('the session', () => {
  beforeEach(async () => {
    await h.signIn();
  });

  it('lasts 90 days from its last use', async () => {
    h.advance(89 * DAY);
    expect((await h.call('status')).status).toBe(200);
    h.advance(89 * DAY);
    expect((await h.call('status')).status).toBe(200);
    h.advance(90 * DAY);
    expect((await h.call('status')).status).toBe(401);
  });

  it('ends at once on sign-out', async () => {
    expect((await h.call('signOut')).status).toBe(204);
    expect((await h.call('status')).status).toBe(401);
  });

  it('is refused without a token or with an unknown one', async () => {
    expect((await h.call('status', { as: 'nobody' })).status).toBe(401);
    expect((await h.call('status', { as: 'made-up-token' })).status).toBe(401);
  });

  it('does not write on every request', async () => {
    await h.call('status');
    const writes = h.table.writes;
    await h.call('status');
    await h.call('listPeople');
    expect(h.table.writes).toBe(writes);
  });
});

describe('two callers, two secrets', () => {
  it('guards every route: the relay’s secret is refused on /app, the token on /relay', async () => {
    h = await ready();
    const open: RouteName[] = ['signIn', 'pairRelay'];
    const params = { id: 'x', key: 'x', platform: 'whatsapp' };
    for (const name of Object.keys(ROUTES) as RouteName[]) {
      if (open.includes(name)) continue;
      const isRelay = ROUTES[name].includes(' /relay/');
      expect((await h.call(name, { params, as: 'nobody' })).status, name).toBe(401);
      expect((await h.call(name, { params, as: isRelay ? 'owner' : 'relay' })).status, name).toBe(
        401,
      );
      // With the right credential the route is found and not refused.
      // (Signing out is left out: it would end the session the loop uses.)
      if (name === 'signOut') continue;
      const right = await h.call(name, { params, as: isRelay ? 'relay' : 'owner', body: {} });
      expect(right.status, name).not.toBe(401);
      expect(right.status, name).not.toBe(500);
    }
  });

  it('answers 404 for a route the contract does not have', async () => {
    const unknown = await handleRequest(h.deps, {
      method: 'GET',
      path: '/app/nothing',
      query: {},
      headers: {},
      body: undefined,
    });
    expect(unknown).toEqual({
      status: 404,
      body: { error: { code: 'notFound', message: 'No such route.' } },
    });
  });
});

describe('the password hash', () => {
  it('verifies the password it was made from and nothing else', async () => {
    const hash = await hashPassword('s3cret-enough-password');
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$[\w-]+\$[\w-]+$/);
    expect(await verifyPassword('s3cret-enough-password', hash)).toBe(true);
    expect(await verifyPassword('s3cret-enough-passwore', hash)).toBe(false);
    expect(await hashPassword('s3cret-enough-password')).not.toBe(hash);
  });

  it('is false, not an error, for a stored value that is not a hash', async () => {
    for (const stored of [
      '',
      'plain',
      'scrypt$x$8$1$c2FsdA$aGFzaA',
      'scrypt$1048577000$8$1$c2FsdA$aGFzaA',
    ]) {
      expect(await verifyPassword('anything', stored)).toBe(false);
    }
  });
});
