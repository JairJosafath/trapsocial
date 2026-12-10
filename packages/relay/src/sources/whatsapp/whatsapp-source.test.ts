import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalise, type RelayCommand } from '@socialtrap/core';
import { systemClock, type Clock } from '../../clock.js';
import { toEnvelope } from '../../envelope.js';
import { CommandFailure, type RawItem, type SourceContext } from '../../source.js';
import { FakeBaileysConnector, SENDING_MEMBERS, writeCreds } from '../../testing/fake-baileys.js';
import { MemoryLogger, temporaryDirectory, until } from '../../testing/helpers.js';
import { USED_MEMBERS } from './baileys.js';
import { WhatsAppSource, type WhatsAppTuning } from './whatsapp-source.js';

// Every number, name, id and text here is made up. WhatsApp is the fake
// Baileys socket in this process; no real account is involved.

const OWNER = '15550100001';
const FRIEND = '15550100002';
const FRIEND_LID = '987650000000001@lid';

const TUNING: Partial<WhatsAppTuning> = {
  backoff: { firstMs: 5, maxMs: 40 },
  pairTimeoutMs: 2000,
  logoutTimeoutMs: 200,
};

interface Harness {
  context: SourceContext;
  source: WhatsAppSource;
  connector: FakeBaileysConnector;
  items: RawItem[];
  log: MemoryLogger;
  authDir: string;
  sleeps: number[];
  time: number;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function harness(): Promise<Harness> {
  const temporary = await temporaryDirectory();
  cleanups.push(temporary.cleanup);
  const log = new MemoryLogger();
  const connector = new FakeBaileysConnector(log);
  const source = new WhatsAppSource({ connector, tuning: TUNING });
  const h: Harness = {
    context: undefined as unknown as SourceContext,
    source,
    connector,
    items: [],
    log,
    authDir: join(temporary.dir, 'auth'),
    sleeps: [],
    time: 1765300000,
  };
  const clock: Clock = {
    now: () => h.time,
    sleep: (ms, signal) => {
      h.sleeps.push(ms);
      return systemClock.sleep(ms, signal);
    },
  };
  h.context = {
    emit: (item) => {
      h.items.push(item);
      return Promise.resolve();
    },
    statusChanged: () => undefined,
    fetchAccounts: () => Promise.resolve({ mail: [] }),
    sessionDir: temporary.dir,
    log,
    clock,
  };
  cleanups.push(() => source.stop());
  return h;
}

let commandCount = 0;
function command<T extends RelayCommand['type']>(
  type: T,
  payload: Extract<RelayCommand, { type: T }>['payload'],
): RelayCommand {
  commandCount += 1;
  return { id: `c-${String(commandCount)}`, type, payload, createdAt: 1765300000 } as RelayCommand;
}

/** A source with a linked session on disk, started and connected. */
async function linked(): Promise<Harness> {
  const h = await harness();
  await writeCreds(h.authDir, { registered: true, me: { id: `${OWNER}:7@s.whatsapp.net` } });
  await h.source.start(h.context);
  await until(() => h.connector.sockets.length === 1);
  h.connector.last.emit('connection.update', { connection: 'open' });
  return h;
}

async function pair(h: Harness): Promise<string> {
  const opened = h.connector.sockets.length;
  const result = h.source.handleCommand(command('whatsapp.pair', { phoneNumber: `+${OWNER}` }));
  await until(() => h.connector.sockets.length > opened);
  h.connector.last.emit('connection.update', { connection: 'connecting' });
  h.connector.last.emit('connection.update', { qr: 'made-up-qr' });
  const { pairingCode } = (await result) as { pairingCode: string };
  return pairingCode;
}

function first(items: RawItem[]): RawItem {
  const item = items[0];
  if (item === undefined) throw new Error('nothing was forwarded');
  return item;
}

function textMessage(id: string, text: string, extra: Record<string, unknown> = {}): unknown {
  return {
    key: { remoteJid: `${FRIEND}@s.whatsapp.net`, fromMe: false, id },
    messageTimestamp: 1765299990,
    pushName: 'Jane',
    message: { conversation: text },
    ...extra,
  };
}

describe('the WhatsApp source', () => {
  it('holds no connection until it is paired', async () => {
    const h = await harness();
    await h.source.start(h.context);
    expect(h.source.connections()).toEqual([]);
    expect(h.connector.sockets).toEqual([]);
  });

  it('pairs with a code, then connects as the linked number', async () => {
    const h = await harness();
    await h.source.start(h.context);

    expect(await pair(h)).toBe('ABCD-1234');
    expect(h.connector.last.pairingRequests).toEqual([OWNER]);
    expect(h.source.connections()).toMatchObject([
      { source: 'whatsapp', account: `+${OWNER}`, state: 'connecting' },
    ]);

    // The owner types the code; WhatsApp registers the device and restarts the connection.
    await h.connector.completePairing(h.authDir, OWNER);
    await until(() => h.connector.sockets.length === 2);
    h.connector.last.emit('connection.update', { connection: 'open' });
    expect(h.source.connections()).toMatchObject([
      { source: 'whatsapp', account: `+${OWNER}`, state: 'connected' },
    ]);
    // The session lives in the source's own directory.
    expect(h.connector.dirs.every((dir) => dir === h.authDir)).toBe(true);
  });

  it('reports a pairing code that was not entered in time as failed, and forgets the session', async () => {
    const h = await harness();
    await h.source.start(h.context);
    await pair(h);
    h.connector.last.close(408);
    await until(() => h.source.connections()[0]?.state === 'failed');
    expect(h.source.connections()[0]?.error?.code).toBe('failed');
    expect(h.source.connections()[0]?.error?.message).toMatch(/not entered in time/);
    await expect(readdir(h.authDir)).rejects.toThrow();
    // A new code can be asked for.
    expect(await pair(h)).toBe('ABCD-1234');
  });

  it('refuses a phone number that is not in international form', async () => {
    const h = await harness();
    await h.source.start(h.context);
    for (const phoneNumber of ['15550100001', '+12', 'not a number', '']) {
      await expect(
        h.source.handleCommand(command('whatsapp.pair', { phoneNumber })),
      ).rejects.toBeInstanceOf(CommandFailure);
    }
    expect(h.connector.sockets).toEqual([]);
  });

  it('answers unreachable when WhatsApp closes before a code can be asked for', async () => {
    const h = await harness();
    await h.source.start(h.context);
    const result = h.source.handleCommand(command('whatsapp.pair', { phoneNumber: `+${OWNER}` }));
    await until(() => h.connector.sockets.length === 1);
    h.connector.last.close(428);
    await expect(result).rejects.toMatchObject({ code: 'unreachable' });
    expect(h.source.connections()).toEqual([]);
  });

  it('does not pair over a linked session that works', async () => {
    const h = await linked();
    const refused = h.source.handleCommand(command('whatsapp.pair', { phoneNumber: `+${OWNER}` }));
    await expect(refused).rejects.toMatchObject({ code: 'failed' });
    await expect(refused).rejects.toThrow(/linked already/);
  });

  it('connects again by itself with a growing pause after the connection drops', async () => {
    const h = await linked();
    h.connector.last.close(428);
    await until(() => h.connector.sockets.length === 2);
    expect(h.source.connections()[0]?.state).toBe('connecting');
    h.connector.failOpens = 2;
    h.connector.last.close(408);
    await until(() => h.connector.sockets.length === 3);
    expect(h.sleeps).toEqual([5, 10, 20, 40]);
    h.connector.last.emit('connection.update', { connection: 'open' });
    expect(h.source.connections()[0]?.state).toBe('connected');
  });

  it('reconnects at once when WhatsApp asks for a restart', async () => {
    const h = await linked();
    h.connector.last.close(515);
    await until(() => h.connector.sockets.length === 2);
    expect(h.sleeps).toEqual([]);
  });

  it('reports failed unreachable after a long time without a connection, and keeps trying', async () => {
    const h = await linked();
    h.connector.last.close(428);
    await until(() => h.connector.sockets.length === 2);
    h.time += 31 * 60;
    h.connector.last.close(428);
    await until(() => h.source.connections()[0]?.state === 'failed');
    expect(h.source.connections()[0]?.error?.code).toBe('unreachable');
    await until(() => h.connector.sockets.length === 3);
  });

  it('reports loggedOut and deletes the session when WhatsApp unlinks the device', async () => {
    const h = await linked();
    h.connector.last.close(401);
    await until(() => h.source.connections()[0]?.state === 'failed');
    expect(h.source.connections()[0]).toMatchObject({
      account: `+${OWNER}`,
      error: { code: 'loggedOut' },
    });
    await expect(readdir(h.authDir)).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.connector.sockets).toHaveLength(1);
    // Linking again works without unlinking first.
    expect(await pair(h)).toBe('ABCD-1234');
  });

  it.each([
    [440, /Another program/],
    [403, /refused/],
    [411, /no longer accepts/],
  ])('stops and reports failed when the connection closes with %i', async (code, message) => {
    const h = await linked();
    h.connector.last.close(code);
    await until(() => h.source.connections()[0]?.state === 'failed');
    expect(h.source.connections()[0]?.error).toMatchObject({ code: 'failed', message });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.connector.sockets).toHaveLength(1);
  });

  it('forwards new messages and the backlog, with the message id as item id', async () => {
    const h = await linked();
    h.connector.last.emit('messages.upsert', {
      type: 'notify',
      messages: [textMessage('3EB0A1', 'Lunch at noon?')],
    });
    h.connector.last.emit('messages.upsert', {
      type: 'append',
      messages: [textMessage('3EB0A2', 'Sent while you were away')],
    });
    await until(() => h.items.length === 2);
    expect(h.items.map((item) => [item.source, item.account, item.id])).toEqual([
      ['whatsapp', `+${OWNER}`, '3EB0A1'],
      ['whatsapp', `+${OWNER}`, '3EB0A2'],
    ]);
    const envelope = toEnvelope(first(h.items), 1765300000);
    expect(envelope.id).toBe(`whatsapp:+${OWNER}:3EB0A1`);
    expect(normalise(envelope)).toMatchObject({
      outcome: 'message',
      message: {
        platform: 'whatsapp',
        sender: { id: `+${FRIEND}`, name: 'Jane' },
        chat: { type: 'direct', id: `+${FRIEND}` },
        text: 'Lunch at noon?',
        receivedAt: 1765299990,
      },
    });
  });

  it('does not forward stubs without content', async () => {
    const h = await linked();
    h.connector.last.emit('messages.upsert', {
      type: 'notify',
      messages: [
        { key: { remoteJid: `${FRIEND}@s.whatsapp.net`, id: '3EB0B1' }, messageStubType: 2 },
        textMessage('3EB0B1', 'The decrypted one'),
      ],
    });
    await until(() => h.items.length === 1);
    expect(h.items[0]?.raw).toMatchObject({ message: { conversation: 'The decrypted one' } });
  });

  it('fills in the number of a sender addressed by a hidden id', async () => {
    const h = await linked();
    h.connector.last.lids.set(FRIEND_LID, `${FRIEND}@s.whatsapp.net`);
    h.connector.last.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: FRIEND_LID, id: '3EB0C1', addressingMode: 'lid' },
          messageTimestamp: { low: 1765299990, high: 0, unsigned: true },
          message: {
            conversation: 'From a hidden id',
            messageContextInfo: { messageSecret: new Uint8Array([1, 2, 3]) },
          },
        },
      ],
    });
    await until(() => h.items.length === 1);
    const raw = h.items[0]?.raw;
    expect(raw).toEqual({
      key: {
        remoteJid: FRIEND_LID,
        remoteJidAlt: `${FRIEND}@s.whatsapp.net`,
        id: '3EB0C1',
        addressingMode: 'lid',
      },
      messageTimestamp: 1765299990,
      message: { conversation: 'From a hidden id', messageContextInfo: {} },
    });
    const result = normalise(toEnvelope(first(h.items), 1765300000));
    expect(result).toMatchObject({ message: { sender: { id: `+${FRIEND}` } } });
  });

  it('forwards a call that comes in, once', async () => {
    const h = await linked();
    const call = {
      chatId: `${FRIEND}@s.whatsapp.net`,
      from: `${FRIEND}@s.whatsapp.net`,
      id: 'CALL0001',
      date: new Date(1765299995000),
      isVideo: true,
      offline: false,
    };
    h.connector.last.emit('call', [{ ...call, status: 'offer' }]);
    h.connector.last.emit('call', [{ ...call, status: 'ringing' }]);
    h.connector.last.emit('call', [{ ...call, status: 'timeout' }]);
    await until(() => h.items.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.items).toHaveLength(1);
    expect(h.items[0]).toMatchObject({ id: 'call/CALL0001' });
    expect(normalise(toEnvelope(first(h.items), 1765300000))).toMatchObject({
      outcome: 'message',
      message: { kind: 'call', text: '[video call]', receivedAt: 1765299995 },
    });
  });

  it('lists the groups the owner is in', async () => {
    const h = await linked();
    h.connector.last.groups = {
      '120363000000000002@g.us': { id: '120363000000000002@g.us', subject: 'Neighbours' },
      '120363000000000001@g.us': { id: '120363000000000001@g.us', subject: 'Family' },
    };
    expect(await h.source.handleCommand(command('whatsapp.listGroups', {}))).toEqual({
      groups: [
        { id: '120363000000000001@g.us', name: 'Family' },
        { id: '120363000000000002@g.us', name: 'Neighbours' },
      ],
    });
  });

  it('cannot list groups when not linked or not connected', async () => {
    const h = await harness();
    await h.source.start(h.context);
    await expect(h.source.handleCommand(command('whatsapp.listGroups', {}))).rejects.toMatchObject({
      code: 'notLinked',
    });
    const l = await linked();
    l.connector.last.close(428);
    await until(() => l.source.connections()[0]?.state === 'connecting');
    await expect(l.source.handleCommand(command('whatsapp.listGroups', {}))).rejects.toMatchObject({
      code: 'unreachable',
    });
  });

  it('unlinks: logs the device out and deletes the session', async () => {
    const h = await linked();
    const fake = h.connector.last;
    expect(await h.source.handleCommand(command('whatsapp.unlink', {}))).toEqual({});
    expect(fake.loggedOut).toBe(true);
    expect(h.source.connections()).toEqual([]);
    await expect(readdir(h.authDir)).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.connector.sockets).toHaveLength(1);
    await expect(h.source.handleCommand(command('whatsapp.unlink', {}))).rejects.toMatchObject({
      code: 'notLinked',
    });
  });

  it('starts from the session on disk after a restart', async () => {
    const h = await linked();
    expect(h.source.connections()[0]).toMatchObject({ account: `+${OWNER}`, state: 'connected' });
    const creds = JSON.parse(await readFile(join(h.authDir, 'creds.json'), 'utf8')) as unknown;
    expect(creds).toMatchObject({ registered: true });
  });

  it('never sends anything through the owner account', async () => {
    // The whole life of a link, on top of the real Baileys adapter: pairing,
    // a restart, messages, calls, groups, a dropped connection, unlinking.
    const h = await harness();
    await h.source.start(h.context);
    await pair(h);
    await h.connector.completePairing(h.authDir, OWNER);
    await until(() => h.connector.sockets.length === 2);
    h.connector.last.emit('connection.update', { connection: 'open' });
    h.connector.last.lids.set(FRIEND_LID, `${FRIEND}@s.whatsapp.net`);
    h.connector.last.emit('messages.upsert', {
      type: 'notify',
      messages: [
        textMessage('3EB0D1', 'Hello'),
        textMessage('3EB0D2', 'Hi', { key: { remoteJid: FRIEND_LID, id: '3EB0D2' } }),
      ],
    });
    h.connector.last.emit('call', [
      { chatId: FRIEND_LID, from: FRIEND_LID, id: 'CALL0002', status: 'offer', offline: false },
    ]);
    h.connector.last.groups = {
      '120363000000000001@g.us': { id: '120363000000000001@g.us', subject: 'Family' },
    };
    await h.source.handleCommand(command('whatsapp.listGroups', {}));
    await until(() => h.items.length === 3);
    h.connector.last.close(428);
    await until(() => h.connector.sockets.length === 3);
    h.connector.last.emit('connection.update', { connection: 'open' });
    await h.source.handleCommand(command('whatsapp.unlink', {}));

    for (const fake of h.connector.sockets) {
      expect(fake.sent).toEqual([]);
      for (const member of fake.touched) expect(USED_MEMBERS).toContain(member);
      for (const member of SENDING_MEMBERS) expect(fake.touched.has(member)).toBe(false);
    }
  });
});
