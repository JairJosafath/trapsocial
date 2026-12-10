import type {
  CommandResponse,
  ConnectionReport,
  HeartbeatResponse,
  PairRelayResponse,
  RelayAccountsResponse,
  RelayPairingResponse,
  StatusResponse,
} from '@socialtrap/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Harness, ready } from './testing/harness.js';

let h: Harness;

const pairWith = (code: unknown) => h.call('pairRelay', { body: { code }, as: 'nobody' });
const newCode = () => h.ok<RelayPairingResponse>('createRelayPairing');
const status = () => h.ok<StatusResponse>('status');

describe('pairing the relay', () => {
  beforeEach(async () => {
    h = new Harness();
    await h.signIn();
  });

  it('gives a code of 8 characters from the contract’s alphabet, good for 10 minutes', async () => {
    const { code, expiresAt } = await newCode();
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(expiresAt).toBe(h.time + 600);
  });

  it('exchanges the code for a secret of at least 32 bytes, once', async () => {
    const { code } = await newCode();
    const first = await pairWith(code);
    expect(first.status).toBe(200);
    const { secret } = first.body as PairRelayResponse;
    expect(Buffer.from(secret, 'base64url').length).toBeGreaterThanOrEqual(32);
    expect(JSON.stringify(h.table.dump())).not.toContain(secret);

    expect((await pairWith(code)).status).toBe(401);
    expect((await status()).relay).toEqual({ paired: true, online: false });
  });

  it('accepts the code as a person types it', async () => {
    const { code } = await newCode();
    const typed = ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()} `;
    expect((await pairWith(typed)).status).toBe(200);
  });

  it('refuses a wrong code, an expired one, and one that was replaced', async () => {
    expect((await pairWith('AAAAAAAA')).status).toBe(401);
    const { code: first } = await newCode();
    const { code: second } = await newCode();
    expect((await pairWith(first)).status).toBe(401);
    h.advance(600);
    expect((await pairWith(second)).status).toBe(401);
    expect((await pairWith(42)).status).toBe(400);
    expect((await status()).relay.paired).toBe(false);
  });

  it('answers 429 after 5 wrong codes within 15 minutes', async () => {
    const { code } = await newCode();
    for (let i = 0; i < 5; i++) expect((await pairWith('WRONGCDE')).status).toBe(401);
    expect((await pairWith(code)).status).toBe(429);
  });

  it('replaces the secret when paired again: the relay paired before gets 401', async () => {
    await h.pair();
    const old = h.relaySecret;
    await h.pair();
    expect(h.relaySecret).not.toBe(old);
    expect((await h.call('heartbeat', { as: old, body: {} })).status).toBe(401);
    expect((await h.heartbeat()).status).toBe(200);
  });
});

describe('heartbeat', () => {
  const whatsapp: ConnectionReport = {
    source: 'whatsapp',
    account: '+15550199999',
    state: 'connected',
    since: 1_765_290_012,
    lastItemAt: 1_765_299_990,
  };

  beforeEach(async () => {
    h = await ready();
  });

  it('shows in the status: online for 90 seconds, then stale', async () => {
    await h.heartbeat([whatsapp]);
    h.advance(90);
    expect(await status()).toMatchObject({
      now: h.time,
      relay: {
        paired: true,
        online: true,
        lastHeartbeatAt: h.time - 90,
        version: '0.1.0',
        queued: 0,
      },
      connections: [whatsapp],
    });
    h.advance(1);
    const later = await status();
    expect(later.relay.online).toBe(false);
    expect(later.connections).toEqual([whatsapp]);
  });

  it('asks the relay back every 3 seconds while the app is in use, else every 30', async () => {
    // The owner signed in a moment ago.
    expect(((await h.heartbeat()).body as HeartbeatResponse).nextInSeconds).toBe(3);
    h.advance(121);
    expect((await h.heartbeat()).body).toEqual({ commands: [], nextInSeconds: 30 });
    await h.ok('status');
    expect(((await h.heartbeat()).body as HeartbeatResponse).nextInSeconds).toBe(3);
  });

  it('asks the relay back every 3 seconds while a command is pending', async () => {
    await h.ok('createCommand', { body: { type: 'whatsapp.listGroups', payload: {} } });
    h.advance(200);
    expect(((await h.heartbeat()).body as HeartbeatResponse).nextInSeconds).toBe(3);
  });

  it('answers 400 for a heartbeat that is not what the contract describes', async () => {
    const bad = await h.call('heartbeat', {
      body: {
        version: '',
        startedAt: 'yesterday',
        queued: -1,
        connections: [{ source: 'instagram', account: '', state: 'broken', since: 'x', error: {} }],
      },
    });
    expect(bad.status).toBe(400);
    expect((bad.body as { error: { problems: string[] } }).error.problems).toHaveLength(8);
    expect((await status()).relay.lastHeartbeatAt).toBeUndefined();
  });
});

describe('commands and mail accounts', () => {
  const MAIL = {
    address: 'Owner@Example.com',
    host: 'imap.example.com',
    port: 993,
    username: 'owner@example.com',
    password: 'app password with spaces ',
  };
  const linked = { ...MAIL, address: 'owner@example.com' };

  beforeEach(async () => {
    h = await ready();
  });

  const create = (body: unknown) => h.call('createCommand', { body });
  const pending = async () => ((await h.heartbeat()).body as HeartbeatResponse).commands;
  const view = async (id: string) =>
    (await h.ok<CommandResponse>('getCommand', { params: { id } })).command;
  const answer = (id: string, body: unknown) => h.call('commandResult', { params: { id }, body });
  const accounts = async () => (await h.ok<RelayAccountsResponse>('relayAccounts')).mail;

  it('answers 409 when no relay is paired', async () => {
    h = new Harness();
    await h.signIn();
    expect((await create({ type: 'whatsapp.unlink', payload: {} })).status).toBe(409);
  });

  it('checks a command before creating it', async () => {
    const bad: unknown[] = [
      {},
      { type: 'mail.send', payload: {} },
      { type: 'mail.link', payload: { ...MAIL, port: 0 } },
      { type: 'mail.link', payload: { ...MAIL, port: 70000 } },
      { type: 'mail.link', payload: { ...MAIL, host: ' ' } },
      { type: 'mail.link', payload: { ...MAIL, password: '' } },
      { type: 'mail.link' },
      { type: 'mail.unlink', payload: {} },
      { type: 'whatsapp.pair', payload: { phoneNumber: '15550123456' } },
      { type: 'whatsapp.pair', payload: { phoneNumber: '+1555' } },
      { type: 'whatsapp.pair', payload: { phoneNumber: '+1 555 0123 456' } },
    ];
    for (const body of bad) expect((await create(body)).status, JSON.stringify(body)).toBe(400);
    expect(await pending()).toEqual([]);
  });

  it('carries a command to the relay until its result arrives, oldest first', async () => {
    const first = (
      await h.ok<CommandResponse>('createCommand', {
        body: { type: 'whatsapp.pair', payload: { phoneNumber: '+15550123456' } },
      })
    ).command;
    expect(first).toEqual({
      id: first.id,
      type: 'whatsapp.pair',
      status: 'pending',
      createdAt: h.time,
      expiresAt: h.time + 300,
    });
    h.advance(1);
    const second = (
      await h.ok<CommandResponse>('createCommand', {
        body: { type: 'whatsapp.listGroups', payload: { ignored: true } },
      })
    ).command;

    const expected = [
      {
        id: first.id,
        type: 'whatsapp.pair',
        payload: { phoneNumber: '+15550123456' },
        createdAt: first.createdAt,
      },
      { id: second.id, type: 'whatsapp.listGroups', payload: {}, createdAt: second.createdAt },
    ];
    expect(await pending()).toEqual(expected);
    // It stays in every response until its result arrives.
    expect(await pending()).toEqual(expected);

    expect(
      (await answer(first.id, { ok: true, result: { pairingCode: 'ABCD-1234' } })).status,
    ).toBe(204);
    expect(await pending()).toEqual([expected[1]]);
    expect(await view(first.id)).toMatchObject({
      status: 'done',
      result: { pairingCode: 'ABCD-1234' },
    });
  });

  it('records a failure with its code and message', async () => {
    const { command } = await h.ok<CommandResponse>('createCommand', {
      body: { type: 'whatsapp.unlink', payload: {} },
    });
    const error = { code: 'notLinked', message: 'There is nothing to unlink.' };
    expect((await answer(command.id, { ok: false, error })).status).toBe(204);
    expect(await view(command.id)).toMatchObject({ status: 'failed', error });
  });

  it('expires a command without a result after 5 minutes', async () => {
    const { command } = await h.ok<CommandResponse>('createCommand', {
      body: { type: 'whatsapp.listGroups', payload: {} },
    });
    h.advance(299);
    expect((await view(command.id)).status).toBe('pending');
    h.advance(1);
    expect((await view(command.id)).status).toBe('expired');
    expect(await pending()).toEqual([]);
  });

  it('changes nothing for a result that comes late, twice, or for no command', async () => {
    const { command } = await h.ok<CommandResponse>('createCommand', {
      body: { type: 'whatsapp.pair', payload: { phoneNumber: '+15550123456' } },
    });
    await answer(command.id, { ok: true, result: { pairingCode: 'FIRST' } });
    expect((await answer(command.id, { ok: true, result: { pairingCode: 'SECOND' } })).status).toBe(
      204,
    );
    expect((await view(command.id)).result).toEqual({ pairingCode: 'FIRST' });

    const late = (
      await h.ok<CommandResponse>('createCommand', {
        body: { type: 'whatsapp.unlink', payload: {} },
      })
    ).command;
    h.advance(300);
    expect((await answer(late.id, { ok: true, result: {} })).status).toBe(204);
    expect((await view(late.id)).status).toBe('expired');

    expect((await answer('c-unknown', { ok: true, result: {} })).status).toBe(404);
    expect((await h.call('getCommand', { params: { id: 'c-unknown' } })).status).toBe(404);
  });

  it('answers 400 for a result that is not what the command type returns', async () => {
    const { command } = await h.ok<CommandResponse>('createCommand', {
      body: { type: 'whatsapp.pair', payload: { phoneNumber: '+15550123456' } },
    });
    expect((await answer(command.id, { ok: true, result: {} })).status).toBe(400);
    expect(
      (await answer(command.id, { ok: false, error: { code: 'nope', message: 'x' } })).status,
    ).toBe(400);
    expect((await answer(command.id, {})).status).toBe(400);
    expect((await view(command.id)).status).toBe('pending');
  });

  it('links a mail account: encrypted at rest, never returned to the app, given to the relay', async () => {
    const { command } = await h.ok<CommandResponse>('createCommand', {
      body: { type: 'mail.link', payload: MAIL },
    });
    expect(JSON.stringify(command)).not.toContain('password');
    expect(JSON.stringify(h.table.dump())).not.toContain(MAIL.password);

    // Still pending: it reaches the relay as the command, not as an account.
    expect(await accounts()).toEqual([]);
    expect((await pending())[0]).toMatchObject({ type: 'mail.link', payload: linked });

    await answer(command.id, { ok: true, result: {} });
    expect(await accounts()).toEqual([linked]);
    expect(JSON.stringify(await view(command.id))).not.toContain(MAIL.password);

    // Until the relay reports it, the status shows it as connecting.
    expect((await status()).connections).toEqual([
      { source: 'email', account: 'owner@example.com', state: 'connecting', since: h.time },
    ]);
    const reported = {
      source: 'email',
      account: 'owner@example.com',
      state: 'connected',
      since: h.time,
    };
    await h.heartbeat([reported]);
    expect((await status()).connections).toEqual([reported]);
  });

  it('deletes the mail account again when linking fails or expires', async () => {
    const failed = (
      await h.ok<CommandResponse>('createCommand', {
        body: { type: 'mail.link', payload: MAIL },
      })
    ).command;
    await answer(failed.id, {
      ok: false,
      error: { code: 'authFailed', message: 'The mail server refused the password.' },
    });
    expect(h.table.dump().filter((item) => item.pk === 'MAIL')).toEqual([]);

    await h.ok('createCommand', { body: { type: 'mail.link', payload: MAIL } });
    h.advance(300);
    await h.heartbeat();
    expect(h.table.dump().filter((item) => item.pk === 'MAIL')).toEqual([]);
    expect(await accounts()).toEqual([]);
  });

  it('forgets a mail account when unlinking is asked', async () => {
    const link = (
      await h.ok<CommandResponse>('createCommand', {
        body: { type: 'mail.link', payload: MAIL },
      })
    ).command;
    await answer(link.id, { ok: true, result: {} });

    const unlink = (
      await h.ok<CommandResponse>('createCommand', {
        body: { type: 'mail.unlink', payload: { address: 'OWNER@example.com' } },
      })
    ).command;
    expect(await accounts()).toEqual([]);
    expect((await pending())[0]?.payload).toEqual({ address: 'owner@example.com' });
    await answer(unlink.id, { ok: false, error: { code: 'notLinked', message: 'Not linked.' } });
    expect((await view(unlink.id)).status).toBe('failed');
  });

  it('adds the groups a group list returns, not allowed, and updates names', async () => {
    const listGroups = async (groups: unknown[]) => {
      const { command } = await h.ok<CommandResponse>('createCommand', {
        body: { type: 'whatsapp.listGroups', payload: {} },
      });
      await answer(command.id, { ok: true, result: { groups } });
    };
    await listGroups([
      { id: '1@g.us', name: 'Family' },
      { id: '2@g.us', name: 'Book club' },
    ]);
    await h.ok('updateGroup', {
      params: { platform: 'whatsapp', id: '1@g.us' },
      body: { allowed: true },
    });
    await listGroups([{ id: '1@g.us', name: 'The Family' }]);

    expect(await h.ok('listGroups')).toEqual({
      groups: [
        { platform: 'whatsapp', id: '2@g.us', name: 'Book club', allowed: false },
        { platform: 'whatsapp', id: '1@g.us', name: 'The Family', allowed: true },
      ],
    });
  });
});
