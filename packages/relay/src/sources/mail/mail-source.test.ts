import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  INGEST_LIMITS,
  normalise,
  type EmailRaw,
  type Envelope,
  type MailAccountSettings,
  type RelayCommand,
} from '@socialtrap/core';
import { systemClock, type Clock } from '../../clock.js';
import { envelopeBytes, toEnvelope } from '../../envelope.js';
import { CommandFailure, type RawItem, type SourceContext } from '../../source.js';
import { FakeImapServer, type FakeImapOptions } from '../../testing/fake-imap-server.js';
import { MemoryLogger, temporaryDirectory, until } from '../../testing/helpers.js';
import type { MailTuning } from './account.js';
import { BookmarkStore } from './bookmarks.js';
import { FETCH_LIMITS } from './fit.js';
import { MailSource } from './mail-source.js';

// Every name, address, password and text here is made up. The mail server is
// the fake one in this process; no real account is involved.

const ADDRESS = 'owner@example.com';
const PASSWORD = 'made-up app password';

function eml(...lines: string[]): string {
  return lines.join('\r\n');
}

function plainMail(subject: string, text = `Text of ${subject}.`): string {
  return eml(
    'From: Jane Doe <jane@example.com>',
    `To: ${ADDRESS}`,
    `Subject: ${subject}`,
    `Message-ID: <${subject.toLowerCase().replace(/\W+/g, '-')}@mail.example.com>`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    text,
    '',
  );
}

const WITH_ATTACHMENT = eml(
  'From: =?UTF-8?Q?J=C3=B6rg_M=C3=BCller?= <joerg@example.com>',
  `To: ${ADDRESS}`,
  'Subject: The report',
  'Message-ID: <report-1@mail.example.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="outer"',
  '',
  '--outer',
  'Content-Type: multipart/alternative; boundary="inner"',
  '',
  '--inner',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'The report is attached. Gr=C3=BC=C3=9Fe, J=C3=B6rg',
  '--inner',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>The report is <b>attached</b>.</p>',
  '--inner--',
  '--outer',
  'Content-Type: application/pdf; name="report.pdf"',
  'Content-Disposition: attachment; filename="report.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'QVRUQUNITUVOVC1CWVRFUy1NVVNULU5PVC1CRS1GRVRDSEVE',
  '--outer--',
  '',
);

const TUNING: Partial<MailTuning> = {
  secure: false,
  backoff: { firstMs: 5, maxMs: 40 },
  authRetryMs: 10,
  resyncMs: 60 * 60 * 1000,
  idleAfterMs: 20,
  connectTimeoutMs: 2000,
};

interface Harness {
  context: SourceContext;
  items: RawItem[];
  log: MemoryLogger;
  sessionDir: string;
  /** What `GET /relay/accounts` answers. */
  accounts: MailAccountSettings[];
  /** Pauses the source asked the clock for, in milliseconds. */
  sleeps: number[];
  statusChanges: number;
  /** The relay's clock; tests move it. */
  time: number;
  /** When set, queueing an item fails this many times. */
  failEmits: number;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function harness(sessionDir?: string): Promise<Harness> {
  let dir = sessionDir;
  if (dir === undefined) {
    const temporary = await temporaryDirectory();
    cleanups.push(temporary.cleanup);
    dir = temporary.dir;
  }
  const h: Harness = {
    context: undefined as unknown as SourceContext,
    items: [],
    log: new MemoryLogger(),
    sessionDir: dir,
    accounts: [],
    sleeps: [],
    statusChanges: 0,
    time: 1765300000,
    failEmits: 0,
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
      if (h.failEmits > 0) {
        h.failEmits -= 1;
        return Promise.reject(new Error('the disk is full'));
      }
      h.items.push(item);
      return Promise.resolve();
    },
    statusChanged: () => {
      h.statusChanges += 1;
    },
    fetchAccounts: () => Promise.resolve({ mail: h.accounts }),
    sessionDir: dir,
    log: h.log,
    clock,
  };
  return h;
}

async function imapServer(options: Partial<FakeImapOptions> = {}): Promise<FakeImapServer> {
  const server = await FakeImapServer.start({ user: ADDRESS, password: PASSWORD, ...options });
  cleanups.push(() => server.stop());
  return server;
}

async function startSource(h: Harness, tuning: Partial<MailTuning> = {}): Promise<MailSource> {
  const source = new MailSource({ tuning: { ...TUNING, ...tuning }, linkTimeoutMs: 3000 });
  cleanups.push(() => source.stop());
  await source.start(h.context);
  return source;
}

function settingsFor(server: FakeImapServer, password = PASSWORD): MailAccountSettings {
  return { address: ADDRESS, host: server.host, port: server.port, username: ADDRESS, password };
}

let commandNumber = 0;

function linkCommand(settings: MailAccountSettings): RelayCommand {
  commandNumber += 1;
  return {
    id: `c-${String(commandNumber)}`,
    type: 'mail.link',
    createdAt: 1765300000,
    payload: settings,
  };
}

function unlinkCommand(address = ADDRESS): RelayCommand {
  commandNumber += 1;
  return {
    id: `c-${String(commandNumber)}`,
    type: 'mail.unlink',
    createdAt: 1765300000,
    payload: { address },
  };
}

/** Links the account and waits until the connection idles on the inbox. */
async function linked(h: Harness, server: FakeImapServer, tuning: Partial<MailTuning> = {}) {
  const source = await startSource(h, tuning);
  await source.handleCommand(linkCommand(settingsFor(server)));
  await until(() => server.idling === 1);
  return source;
}

function rawOf(item: RawItem | undefined): EmailRaw {
  if (item === undefined) throw new Error('no item');
  return item.raw as EmailRaw;
}

/** The envelope the relay would queue for the item at `index`. */
function envelopeOf(h: Harness, index: number): Envelope {
  const item = h.items[index];
  if (item === undefined) throw new Error('no item');
  return toEnvelope(item, h.time);
}

function subjectsOf(h: Harness): string[] {
  return h.items.map((item) => /^Subject: (.*)$/m.exec(rawOf(item).headers)?.[1]?.trim() ?? '');
}

/** The pauses before reconnecting, without the long waits between two looks at the inbox. */
function pausesOf(h: Harness): number[] {
  return h.sleeps.filter((ms) => ms < 1000);
}

async function failureOf(work: Promise<unknown>): Promise<CommandFailure> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CommandFailure) return error;
    throw error;
  }
  throw new Error('the command did not fail');
}

describe('the mail source: forwarding', () => {
  it('forwards a new message with its headers and text parts, and never its attachments', async () => {
    const server = await imapServer();
    server.addMessage(plainMail('Old mail from before linking'));
    const h = await harness();
    const source = await linked(h, server);

    expect(source.connections()).toEqual([
      { source: 'email', account: ADDRESS, state: 'connected', since: h.time },
    ]);
    // Linking does not flood the app with the inbox's history.
    expect(h.items).toEqual([]);

    server.addMessage(WITH_ATTACHMENT, { internalDate: new Date('2025-12-09T17:10:00Z') });
    await until(() => h.items.length === 1);

    const item = h.items[0];
    expect(item).toMatchObject({ source: 'email', account: ADDRESS, id: '7-2' });
    const raw = rawOf(item);
    expect(raw).toMatchObject({
      mailbox: 'INBOX',
      uidValidity: '7',
      uid: 2,
      internalDate: 1765300200,
      size: Buffer.byteLength(WITH_ATTACHMENT, 'latin1'),
    });
    expect(raw).not.toHaveProperty('gmail');
    expect(raw.headers).toContain('Subject: The report\r\n');
    expect(raw.headers).toContain('From: =?UTF-8?Q?J=C3=B6rg_M=C3=BCller?= <joerg@example.com>');
    // Untouched: still transfer-encoded, exactly as the server holds it.
    expect(raw.parts).toEqual([
      {
        part: '1.1',
        type: 'text/plain',
        parameters: { charset: 'utf-8' },
        encoding: 'quoted-printable',
        size: 50,
        body: 'The report is attached. Gr=C3=BC=C3=9Fe, J=C3=B6rg',
      },
      {
        part: '1.2',
        type: 'text/html',
        parameters: { charset: 'utf-8' },
        encoding: '7bit',
        size: 37,
        body: '<p>The report is <b>attached</b>.</p>',
      },
    ]);
    expect(JSON.stringify(raw)).not.toContain('QVRUQUNITUVOVC1CWVRFUy1NVVNULU5PVC1CRS1GRVRDSEVE');

    // The attachment (part 2) and the whole message were never asked for.
    const fetches = server.commands.filter((command) => command.startsWith('UID FETCH'));
    expect(fetches.join('\n')).not.toMatch(/\[2[.\]]|\[\]|\[TEXT\]|RFC822(?!\.SIZE)/);
    expect(fetches.at(-1)).toBe(
      `UID FETCH 2 (UID BODY.PEEK[HEADER]<0.${String(FETCH_LIMITS.headers)}> BODY.PEEK[1.1]<0.${String(FETCH_LIMITS.plain)}> BODY.PEEK[1.2]<0.${String(FETCH_LIMITS.html)}>)`,
    );

    // What the backend makes of it.
    expect(normalise(envelopeOf(h, 0))).toEqual({
      outcome: 'message',
      message: {
        platform: 'email',
        account: ADDRESS,
        id: 'report-1@mail.example.com',
        sender: { id: 'joerg@example.com', name: 'Jörg Müller' },
        chat: { type: 'direct', id: 'joerg@example.com' },
        kind: 'message',
        subject: 'The report',
        text: 'The report is attached. Grüße, Jörg',
        receivedAt: 1765300200,
      },
    });
  });

  it('only reads: the inbox is examined, content is peeked at, nothing is changed', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);
    server.addMessage(plainMail('One'));
    server.addMessage(WITH_ATTACHMENT);
    await until(() => h.items.length === 2);
    await source.handleCommand(unlinkCommand());
    await until(() => server.connections === 0);

    expect(server.writes).toEqual([]);
    const names = new Set(server.commands.map((command) => /^(UID )?\S+/.exec(command)?.[0]));
    expect([...names].sort()).toEqual(
      [
        'DONE',
        'EXAMINE',
        'IDLE',
        'LIST',
        'LOGIN',
        'LOGOUT',
        'LSUB',
        'UID FETCH',
        'UID SEARCH',
      ].sort(),
    );
    expect(server.commands).toContain('EXAMINE INBOX');
    for (const command of server.commands.filter((entry) => entry.includes('BODY'))) {
      expect(command.replace(/BODYSTRUCTURE/g, '')).not.toMatch(/BODY(?!\.PEEK\[)/);
    }
  });

  it('forwards several new messages oldest first, each once', async () => {
    const server = await imapServer({ uidNext: 40 });
    const h = await harness();
    await linked(h, server);
    server.addMessage(plainMail('First'), { silent: true });
    server.addMessage(plainMail('Second'), { silent: true });
    server.addMessage(plainMail('Third'));
    await until(() => h.items.length === 3);
    // The bookmark moves only after the relay has queued a message, so it is
    // written after the item arrives; the client may be idling again before then.
    const bookmarks = new BookmarkStore(h.sessionDir);
    await until(async () => (await bookmarks.read(ADDRESS))?.lastUid === 42);
    await until(() => server.idling === 1);

    expect(subjectsOf(h)).toEqual(['First', 'Second', 'Third']);
    expect(h.items.map((item) => item.id)).toEqual(['7-40', '7-41', '7-42']);
    expect(await bookmarks.read(ADDRESS)).toEqual({ uidValidity: '7', lastUid: 42 });
  });

  it('forwards the labels of a Gmail account as IMAP exposes them', async () => {
    const server = await imapServer({ gmail: true });
    const h = await harness();
    await linked(h, server);
    const labels = ['\\Important', '\\Starred', 'Receipts', 'Family/School trips'];
    server.addMessage(plainMail('Labelled'), { labels });
    server.addMessage(plainMail('Unlabelled'));
    await until(() => h.items.length === 2);

    expect(rawOf(h.items[0]).gmail).toEqual({
      labels,
      msgId: '1700000000000000001',
      threadId: '1800000000000000001',
    });
    expect(rawOf(h.items[1]).gmail?.labels).toEqual([]);
    expect(normalise(envelopeOf(h, 0))).toMatchObject({
      outcome: 'message',
      message: { labels },
    });
  });

  it('cuts very large bodies and stays inside what ingest accepts', async () => {
    const server = await imapServer();
    const h = await harness();
    await linked(h, server);
    const line = `${'Lorem ipsum dolor sit amet. '.repeat(3)}\r\n`;
    server.addMessage(
      eml(
        'From: Bulk Sender <bulk@example.org>',
        'Subject: Enormous',
        'Content-Type: multipart/alternative; boundary=b',
        '',
        '--b',
        'Content-Type: text/plain; charset=utf-8',
        '',
        line.repeat(4000),
        '--b',
        'Content-Type: text/html; charset=utf-8',
        '',
        `<p>${line.repeat(6000)}</p>`,
        '--b--',
      ),
    );
    await until(() => h.items.length === 1);

    const raw = rawOf(h.items[0]);
    const [plain, html] = raw.parts;
    expect(plain).toMatchObject({ type: 'text/plain', truncated: true });
    expect(html).toMatchObject({ type: 'text/html', truncated: true });
    expect(plain?.body.length).toBe(FETCH_LIMITS.plain);
    expect(html?.body.length).toBe(FETCH_LIMITS.html);
    expect(plain?.size).toBeGreaterThan(300_000);
    expect(envelopeBytes(envelopeOf(h, 0))).toBeLessThanOrEqual(INGEST_LIMITS.envelopeBytes);
    expect(normalise(envelopeOf(h, 0))).toMatchObject({
      outcome: 'message',
      message: { subject: 'Enormous' },
    });
  });

  it('follows the inbox of a server without IDLE by asking now and then', async () => {
    const server = await imapServer({ idle: false });
    const h = await harness();
    const source = await startSource(h, { idleRestartMs: 30 });
    await source.handleCommand(linkCommand(settingsFor(server)));
    await until(() => server.commands.includes('NOOP'));
    server.addMessage(plainMail('Polled'));
    await until(() => h.items.length === 1);
    expect(subjectsOf(h)).toEqual(['Polled']);
    expect(server.commands).not.toContain('IDLE');
  });
});

describe('the mail source: resuming', () => {
  it('reconnects with a growing pause and goes on after the last message it forwarded', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);
    server.addMessage(plainMail('Before the drop'));
    await until(() => h.items.length === 1);
    await until(() => server.idling === 1);
    const changesBefore = h.statusChanges;

    server.refuseConnections = true;
    server.dropConnections();
    await until(() => source.connections()[0]?.state === 'connecting');
    expect(h.statusChanges).toBeGreaterThan(changesBefore);
    server.addMessage(plainMail('During the drop 1'));
    server.addMessage(plainMail('During the drop 2'));
    await until(() => pausesOf(h).length >= 5);
    expect(pausesOf(h).slice(0, 5)).toEqual([5, 10, 20, 40, 40]);
    // A short drop is not a failure the owner has to hear about.
    expect(source.connections()[0]?.state).toBe('connecting');

    server.refuseConnections = false;
    await until(() => h.items.length === 3);
    await until(() => source.connections()[0]?.state === 'connected');
    expect(subjectsOf(h)).toEqual(['Before the drop', 'During the drop 1', 'During the drop 2']);

    // The pause starts small again after a connection that worked.
    await until(() => server.idling === 1);
    h.sleeps.length = 0;
    server.refuseConnections = true;
    server.dropConnections();
    await until(() => pausesOf(h).length >= 1);
    expect(pausesOf(h)[0]).toBe(5);
  });

  it('goes on where it was after a restart, with the accounts the backend holds', async () => {
    const server = await imapServer();
    const first = await harness();
    const source = await linked(first, server);
    server.addMessage(plainMail('Seen before the restart'));
    await until(() => first.items.length === 1);
    await source.stop();
    await until(() => server.connections === 0);

    server.addMessage(plainMail('Arrived while the relay was off'));
    const second = await harness(first.sessionDir);
    second.accounts = [settingsFor(server)];
    const restarted = await startSource(second);
    await until(() => second.items.length === 1);

    expect(subjectsOf(second)).toEqual(['Arrived while the relay was off']);
    expect(second.items[0]?.id).toBe('7-2');
    expect(restarted.connections()).toMatchObject([{ account: ADDRESS, state: 'connected' }]);
    // The password came from the backend and is nowhere on disk.
    await until(() => server.idling === 1);
    const files = await readdir(second.sessionDir);
    expect(files).toHaveLength(1);
    for (const file of files) {
      expect(await readFile(join(second.sessionDir, file), 'utf8')).not.toContain(PASSWORD);
    }
  });

  it('does not move on when the relay could not keep an item', async () => {
    const server = await imapServer();
    const h = await harness();
    await linked(h, server);
    h.failEmits = 2;
    server.addMessage(plainMail('Kept after all'));
    server.addMessage(plainMail('And the next'));
    await until(() => h.items.length === 2);
    expect(subjectsOf(h)).toEqual(['Kept after all', 'And the next']);
    expect(h.failEmits).toBe(0);
  });

  it('starts from the newest message when the server renumbered the inbox', async () => {
    const server = await imapServer();
    const first = await harness();
    const source = await linked(first, server);
    server.addMessage(plainMail('Old numbering'));
    await until(() => first.items.length === 1);
    await source.stop();

    server.uidValidity = 8;
    const second = await harness(first.sessionDir);
    second.accounts = [settingsFor(server)];
    await startSource(second);
    await until(() => server.idling === 1);
    expect(second.items).toEqual([]);
    expect(second.log.lines.join('\n')).toContain('renumbered the inbox');

    server.addMessage(plainMail('New numbering'));
    await until(() => second.items.length === 1);
    expect(second.items[0]?.id).toBe('8-2');
  });

  it('forgets the bookmarks of accounts the backend no longer holds', async () => {
    const h = await harness();
    const bookmarks = new BookmarkStore(h.sessionDir);
    await bookmarks.write('gone@example.com', { uidValidity: '3', lastUid: 9 });
    await bookmarks.write(ADDRESS, { uidValidity: '7', lastUid: 0 });
    const server = await imapServer();
    server.addMessage(plainMail('Waiting'));
    h.accounts = [
      settingsFor(server),
      { address: 'broken@example.com', host: '', port: 993, username: '', password: '' },
    ];
    const source = await startSource(h);
    await until(() => h.items.length === 1);
    // Both files are written or removed after the item arrives and after the
    // connection is up: waited for themselves, not for the client idling.
    await until(async () => (await bookmarks.read(ADDRESS))?.lastUid === 1);
    await until(async () => (await bookmarks.read('gone@example.com')) === undefined);
    await until(() => server.idling === 1);

    expect(await bookmarks.read('gone@example.com')).toBeUndefined();
    expect(await bookmarks.read(ADDRESS)).toEqual({ uidValidity: '7', lastUid: 1 });
    expect(source.connections().map((connection) => connection.account)).toEqual([ADDRESS]);
    expect(h.log.lines.join('\n')).toContain('incomplete settings');
  });
});

describe('the mail source: linking, unlinking and failures', () => {
  it('answers a link with a refused password as authFailed and keeps no connection', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await startSource(h);

    const failure = await failureOf(
      source.handleCommand(linkCommand(settingsFor(server, 'wrong password'))),
    );
    expect(failure.toCommandError()).toEqual({
      code: 'authFailed',
      message: 'The mail server refused the address or password.',
    });
    expect(source.connections()).toEqual([]);
    await until(() => server.connections === 0);
    // One attempt: a wrong password is not tried again and again.
    expect(server.loginAttempts).toBe(1);
    expect(h.log.lines.join('\n')).not.toContain('wrong password');
  });

  it('answers a link to a server that is not there as unreachable', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const address = closed.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    await new Promise<void>((resolve) => {
      closed.close(() => {
        resolve();
      });
    });

    const h = await harness();
    const source = await startSource(h);
    const failure = await failureOf(
      source.handleCommand(
        linkCommand({
          address: ADDRESS,
          host: '127.0.0.1',
          port,
          username: ADDRESS,
          password: PASSWORD,
        }),
      ),
    );
    expect(failure.code).toBe('unreachable');
    expect(failure.message).toContain('The mail server 127.0.0.1 could not be reached');
    expect(source.connections()).toEqual([]);
  });

  it('refuses a link command with incomplete settings', async () => {
    const h = await harness();
    const source = await startSource(h);
    const failure = await failureOf(
      source.handleCommand(
        linkCommand({ address: ADDRESS, host: '', port: 993, username: ADDRESS, password: 'x' }),
      ),
    );
    expect(failure.code).toBe('failed');
    expect(source.connections()).toEqual([]);
  });

  it('reports a password that is refused later as failed, and recovers when linked again', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);

    // The owner changed the password at the provider.
    server.password = 'the new made-up password';
    server.dropConnections();
    await until(() => source.connections()[0]?.state === 'failed');
    expect(source.connections()).toEqual([
      {
        source: 'email',
        account: ADDRESS,
        state: 'failed',
        since: h.time,
        error: { code: 'authFailed', message: 'The mail server refused the address or password.' },
      },
    ]);
    // Refused twice (once more in case the server was only busy), then it stops.
    const attempts = server.loginAttempts;
    expect(attempts).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(server.loginAttempts).toBe(attempts);

    server.addMessage(plainMail('Arrived while the password was wrong'));
    await source.handleCommand(linkCommand(settingsFor(server, 'the new made-up password')));
    await until(() => h.items.length === 1);
    expect(source.connections()).toMatchObject([{ account: ADDRESS, state: 'connected' }]);
    expect(subjectsOf(h)).toEqual(['Arrived while the password was wrong']);
  });

  it('keeps trying when the server says it is only unavailable for now', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);
    server.loginRefusal = '[UNAVAILABLE] Temporary problem, try again later';
    server.dropConnections();
    await until(() => server.loginAttempts >= 4);
    expect(source.connections()[0]?.state).toBe('connecting');
    server.loginRefusal = undefined;
    await until(() => source.connections()[0]?.state === 'connected');
  });

  it('reports a server that stays away as unreachable, and connects when it is back', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);
    server.refuseConnections = true;
    server.dropConnections();
    await until(() => source.connections()[0]?.state === 'connecting');

    h.time += 31 * 60;
    await until(() => source.connections()[0]?.state === 'failed');
    expect(source.connections()[0]).toMatchObject({
      state: 'failed',
      since: h.time,
      error: { code: 'unreachable' },
    });

    server.refuseConnections = false;
    await until(() => source.connections()[0]?.state === 'connected');
    expect(source.connections()[0]).not.toHaveProperty('error');
  });

  it('unlinks: the connection closes and the account is forgotten', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);
    server.addMessage(plainMail('Before unlinking'));
    await until(() => h.items.length === 1);

    expect(await source.handleCommand(unlinkCommand('Owner@Example.com'))).toEqual({});
    expect(source.connections()).toEqual([]);
    await until(() => server.connections === 0);
    expect(await readdir(h.sessionDir)).toEqual([]);

    server.addMessage(plainMail('After unlinking'));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.items).toHaveLength(1);

    const failure = await failureOf(source.handleCommand(unlinkCommand()));
    expect(failure.code).toBe('notLinked');
  });

  it('takes the address in any case and reports it in lower case', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await startSource(h);
    await source.handleCommand(
      linkCommand({ ...settingsFor(server), address: 'Owner@Example.COM' }),
    );
    server.addMessage(plainMail('Case'));
    await until(() => h.items.length === 1);
    expect(h.items[0]?.account).toBe(ADDRESS);
    expect(source.connections()[0]?.account).toBe(ADDRESS);
  });

  it('closes its connections when it stops', async () => {
    const server = await imapServer();
    const h = await harness();
    const source = await linked(h, server);
    await source.stop();
    await until(() => server.connections === 0);
    expect(server.commands.at(-1)).toBe('LOGOUT');
    expect(source.connections()).toEqual([]);
  });
});
