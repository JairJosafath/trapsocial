import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AuthenticationState } from 'baileys';
import { FakeBaileys, SENDING_MEMBERS } from '../../testing/fake-baileys.js';
import { MemoryLogger } from '../../testing/helpers.js';
import { adaptSocket, digitsOfJid, quietLogger, socketConfig, USED_MEMBERS } from './baileys.js';
import type { ConnectionUpdate } from './socket.js';

// Every number and text here is made up.

const here = dirname(fileURLToPath(import.meta.url));

describe('the Baileys socket settings', () => {
  const config = socketConfig({} as AuthenticationState, quietLogger(new MemoryLogger()), [
    'Ubuntu',
    'Chrome',
    '22.04',
  ]);

  it('never shows the owner as online', () => {
    expect(config.markOnlineOnConnect).toBe(false);
  });

  it('asks for no history and wants no events of its own', () => {
    expect(config.syncFullHistory).toBe(false);
    expect(config.emitOwnEvents).toBe(false);
    // Left at Baileys' default on purpose: it carries the hidden-id table.
    expect(config.shouldSyncHistoryMessage).toBeUndefined();
  });

  it('has no message store to resend from', async () => {
    expect(await config.getMessage?.({ id: 'X' })).toBeUndefined();
  });
});

describe('the WhatsApp code', () => {
  it('never names a Baileys member that sends', async () => {
    // Besides the test below, a plain look at the source: none of the
    // sending members of a Baileys socket appears in it.
    const files = (await readdir(here)).filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
    );
    expect(files).toContain('baileys.ts');
    for (const file of files) {
      const code = await readFile(join(here, file), 'utf8');
      for (const member of SENDING_MEMBERS) {
        expect(code, `${file} names ${member}`).not.toMatch(new RegExp(`\\b${member}\\b`));
      }
    }
  });
});

describe('the adapted socket', () => {
  function adapted(): { fake: FakeBaileys; saved: number[]; log: MemoryLogger } & {
    socket: ReturnType<typeof adaptSocket>;
  } {
    const fake = new FakeBaileys({ registered: false });
    const saved: number[] = [];
    const log = new MemoryLogger();
    const socket = adaptSocket(
      fake.socket,
      () => {
        saved.push(saved.length);
        return Promise.resolve();
      },
      log,
    );
    return { fake, saved, log, socket };
  }

  it('reports connection changes with the status code of the error that closed it', () => {
    const { fake, socket } = adapted();
    const updates: ConnectionUpdate[] = [];
    socket.onConnection((update) => updates.push(update));
    fake.emit('connection.update', { connection: 'connecting', qr: undefined });
    fake.emit('connection.update', { qr: 'made-up-qr' });
    fake.emit('connection.update', { connection: 'open' });
    fake.close(515);
    expect(updates).toEqual([
      { connection: 'connecting' },
      { qr: true },
      { connection: 'open' },
      { connection: 'close', statusCode: 515, reason: 'Connection Failure' },
    ]);
  });

  it('writes the session whenever Baileys changes it, and waits for it when closing', async () => {
    const { fake, saved, socket } = adapted();
    fake.emit('creds.update', {});
    fake.emit('creds.update', {});
    await socket.close();
    expect(saved).toEqual([0, 1]);
    expect(fake.ended).toBe(true);
  });

  it('tells the linked number and whether pairing is done', async () => {
    const { fake, socket } = adapted();
    expect(socket.accountDigits()).toBeUndefined();
    expect(socket.isRegistered()).toBe(false);
    expect(await socket.requestPairingCode('15550100001')).toBe('ABCD1234');
    expect(socket.accountDigits()).toBe('15550100001');
    fake.creds.registered = true;
    fake.creds.me = { id: '15550100001:7@s.whatsapp.net' };
    expect(socket.isRegistered()).toBe(true);
    expect(socket.accountDigits()).toBe('15550100001');
  });

  it('looks up hidden ids on the Pi only', async () => {
    const { fake, socket } = adapted();
    fake.lids.set('111@lid', '15550100002@s.whatsapp.net');
    expect(await socket.phoneNumberOf('111@lid')).toBe('15550100002@s.whatsapp.net');
    expect(await socket.phoneNumberOf('222@lid')).toBeUndefined();
    for (const member of fake.touched) expect(USED_MEMBERS).toContain(member);
  });
});

describe('the Baileys log', () => {
  it('keeps only the text of errors, never the objects that come with them', () => {
    const log = new MemoryLogger();
    const logger = quietLogger(log);
    logger.info({ message: 'made-up content' }, 'recv message');
    logger.warn({ jid: '15550100002@s.whatsapp.net' }, 'something');
    logger.error({ jid: '15550100002@s.whatsapp.net' }, 'failed to decrypt');
    logger.child({}).error('plain text');
    expect(log.lines).toEqual([
      'warn whatsapp: Baileys reports an error: failed to decrypt',
      'warn whatsapp: Baileys reports an error: plain text',
    ]);
  });
});

describe('digitsOfJid', () => {
  it('reads the number of an address with or without device', () => {
    expect(digitsOfJid('15550100001@s.whatsapp.net')).toBe('15550100001');
    expect(digitsOfJid('15550100001:12@s.whatsapp.net')).toBe('15550100001');
    expect(digitsOfJid('abc@g.us')).toBeUndefined();
    expect(digitsOfJid(undefined)).toBeUndefined();
  });
});

describe('the installed Baileys', () => {
  it('has what the connector uses', async () => {
    const baileys = await import('baileys');
    expect(typeof baileys.makeWASocket).toBe('function');
    // Deprecated in Baileys, still supported; see `baileysConnector`.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(typeof baileys.useMultiFileAuthState).toBe('function');
    expect(typeof baileys.makeCacheableSignalKeyStore).toBe('function');
    expect(baileys.Browsers.ubuntu('Chrome')).toHaveLength(3);
    expect(baileys.DisconnectReason).toMatchObject({
      loggedOut: 401,
      forbidden: 403,
      multideviceMismatch: 411,
      connectionReplaced: 440,
      restartRequired: 515,
    });
  });
});
