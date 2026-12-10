/**
 * One mail account: one IMAP connection that sits in IDLE on the inbox
 * (design 5.2) and hands every new message to the relay.
 *
 * Read-only by construction. The inbox is opened with EXAMINE, which the
 * server itself keeps read-only (RFC 3501 6.3.2); content is fetched with
 * `BODY.PEEK`, which does not set `\Seen`; and no command that stores,
 * moves, copies, deletes or sends is ever issued. Attachments are never
 * fetched: only the header block and the parts `selectTextParts` picks, each
 * up to `FETCH_LIMITS`.
 *
 * It keeps itself connected: after a drop it reconnects with a growing
 * pause and goes on after the last message it forwarded (the bookmark).
 */
import {
  selectTextParts,
  type ConnectionErrorCode,
  type ConnectionReport,
  type ConnectionState,
  type EmailRaw,
  type EmailRawPart,
  type MailAccountSettings,
  type UnixSeconds,
} from '@socialtrap/core';
import { ImapFlow, type FetchMessageObject, type MessageStructureObject } from 'imapflow';
import { sleepOrWake, Wake, type Clock } from '../../clock.js';
import { describeError, type Logger } from '../../log.js';
import { CommandFailure, type RawItem } from '../../source.js';
import type { BookmarkStore } from './bookmarks.js';
import { FETCH_LIMITS, fitRaw } from './fit.js';

/** The knobs of a connection. Tests turn them down; nothing else changes them. */
export interface MailTuning {
  /**
   * TLS from the first byte (docs/api.md: "always IMAP over TLS"). Only the
   * tests, which talk to a server in their own process, switch it off.
   */
  secure: boolean;
  /** The pause before reconnecting: `firstMs`, doubling up to `maxMs`. */
  backoff: { firstMs: number; maxMs: number };
  /**
   * A connection that has been down this long is reported as `failed` with
   * `unreachable`, so the owner hears of it. Reconnecting goes on regardless.
   */
  unreachableAfterSeconds: number;
  /** A refused login of an account that worked before is tried once more after this. */
  authRetryMs: number;
  /** The inbox is looked at this often even when the server reported nothing. */
  resyncMs: number;
  /** How long after the last command the connection goes into IDLE. */
  idleAfterMs: number;
  /** IDLE is ended and started again this often, so a dead connection is noticed. */
  idleRestartMs: number;
  /** How long connecting (name lookup, TCP, TLS) may take. */
  connectTimeoutMs: number;
}

export const DEFAULT_TUNING: MailTuning = {
  secure: true,
  backoff: { firstMs: 1000, maxMs: 5 * 60 * 1000 },
  unreachableAfterSeconds: 30 * 60,
  authRetryMs: 60 * 1000,
  resyncMs: 10 * 60 * 1000,
  idleAfterMs: 2000,
  // Below the 5 minutes without traffic after which the connection is given up.
  idleRestartMs: 4 * 60 * 1000,
  connectTimeoutMs: 20 * 1000,
};

export const MAILBOX = 'INBOX';

/**
 * Response codes with which a server says "not now" rather than "wrong
 * password" when it refuses a login (RFC 5530).
 */
const TEMPORARY_REFUSALS = new Set(['UNAVAILABLE', 'SERVERBUG', 'INUSE', 'LIMIT', 'CONTACTADMIN']);

export interface MailAccountOptions {
  settings: MailAccountSettings;
  /**
   * True for an account that is being linked: when its first attempt fails,
   * it does not try again and `firstAttempt` says why. An account the
   * backend already holds keeps trying instead.
   */
  linking: boolean;
  emit: (item: RawItem) => Promise<void>;
  statusChanged: () => void;
  bookmarks: BookmarkStore;
  clock: Clock;
  log: Logger;
  tuning: MailTuning;
}

/** The relay could not keep an item (its disk cannot be written). */
class NotQueued extends Error {}

function isRefusedLogin(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const details = error as { authenticationFailed?: unknown; serverResponseCode?: unknown };
  if (details.authenticationFailed !== true) return false;
  const code = details.serverResponseCode;
  return !(typeof code === 'string' && TEMPORARY_REFUSALS.has(code.toUpperCase()));
}

export class MailAccount {
  /** The address in lower case: the envelope `account` of this mailbox's mail. */
  readonly address: string;
  /** Resolves when the first login has worked; rejects with a `CommandFailure` when it has not. */
  readonly firstAttempt: Promise<void>;
  readonly #options: MailAccountOptions;
  readonly #stopping = new AbortController();
  #settleFirst: { resolve: () => void; reject: (failure: CommandFailure) => void } | undefined;
  #loop: Promise<void> | undefined;
  #client: ImapFlow | undefined;
  #state: ConnectionState = 'connecting';
  #since: UnixSeconds;
  #error: { code: ConnectionErrorCode; message: string } | undefined;
  #everConnected = false;
  #refusedOnce = false;
  #downSince: UnixSeconds;

  constructor(options: MailAccountOptions) {
    this.#options = options;
    this.address = options.settings.address.trim().toLowerCase();
    this.#since = options.clock.now();
    this.#downSince = this.#since;
    this.firstAttempt = new Promise<void>((resolve, reject) => {
      this.#settleFirst = { resolve, reject };
    });
    // Only a linking command waits for this; nobody else has to catch it.
    this.firstAttempt.catch(() => undefined);
  }

  /** Starts connecting. Returns at once. */
  start(): void {
    this.#loop ??= this.#run();
  }

  /** Closes the connection. After this nothing is emitted. */
  async stop(): Promise<void> {
    this.#stopping.abort();
    const loop = this.#loop;
    if (loop === undefined) return;
    // A command that hangs on a dead connection is not waited for.
    const patience = setTimeout(() => this.#client?.close(), 3000);
    try {
      await loop;
    } finally {
      clearTimeout(patience);
    }
  }

  report(): ConnectionReport {
    const report: ConnectionReport = {
      source: 'email',
      account: this.address,
      state: this.#state,
      since: this.#since,
    };
    if (this.#state === 'failed' && this.#error !== undefined) report.error = this.#error;
    return report;
  }

  #setState(state: ConnectionState, error?: { code: ConnectionErrorCode; message: string }): void {
    if (this.#state === state && this.#error?.code === error?.code) return;
    this.#state = state;
    this.#error = error;
    this.#since = this.#options.clock.now();
    this.#options.statusChanged();
  }

  /** Asked on purpose every time: stopping happens while this code waits. */
  #stopped(): boolean {
    return this.#stopping.signal.aborted;
  }

  async #run(): Promise<void> {
    const { clock, log, tuning } = this.#options;
    const signal = this.#stopping.signal;
    let pause = tuning.backoff.firstMs;
    while (!this.#stopped()) {
      try {
        await this.#session(() => {
          pause = tuning.backoff.firstMs;
        });
      } catch (error) {
        if (this.#stopped()) break;
        if (error instanceof NotQueued) {
          // Not the mail server's fault: the message stays where it is and
          // is fetched again after the pause.
          log.error(`mail ${this.address}: ${error.message}`);
          await clock.sleep(pause, signal);
          pause = Math.min(pause * 2, tuning.backoff.maxMs);
          continue;
        }
        const first = this.#settleFirst;
        if (isRefusedLogin(error)) {
          if (this.#everConnected && !this.#refusedOnce) {
            // It worked before: a server that is merely busy says the same.
            this.#refusedOnce = true;
            log.warn(`mail ${this.address}: the login was refused; trying once more`);
            this.#setState('connecting');
            await clock.sleep(tuning.authRetryMs, signal);
            continue;
          }
          const message = 'The mail server refused the address or password.';
          log.error(`mail ${this.address}: ${message} Link the account again in the app.`);
          this.#setState('failed', { code: 'authFailed', message });
          this.#settleFirst = undefined;
          first?.reject(new CommandFailure('authFailed', message));
          return;
        }
        const host = this.#options.settings.host;
        const message = `The mail server ${host} could not be reached: ${describeError(error)}`;
        if (this.#options.linking && !this.#everConnected) {
          log.warn(`mail ${this.address}: ${message}`);
          this.#setState('failed', { code: 'unreachable', message });
          this.#settleFirst = undefined;
          first?.reject(new CommandFailure('unreachable', message));
          return;
        }
        if (this.#state === 'connected') {
          this.#downSince = clock.now();
          log.warn(`mail ${this.address}: the connection was lost (${describeError(error)})`);
        }
        if (clock.now() - this.#downSince >= tuning.unreachableAfterSeconds) {
          if (this.#state !== 'failed') log.error(`mail ${this.address}: ${message}`);
          this.#setState('failed', { code: 'unreachable', message });
        } else {
          this.#setState('connecting');
        }
        await clock.sleep(pause, signal);
        pause = Math.min(pause * 2, tuning.backoff.maxMs);
      }
    }
  }

  /** One connection, from login until it ends. Returns only when stopping. */
  async #session(connected: () => void): Promise<void> {
    const { settings, clock, log, tuning } = this.#options;
    const signal = this.#stopping.signal;
    const client = new ImapFlow({
      host: settings.host,
      port: settings.port,
      secure: tuning.secure,
      // Without TLS (tests only) the connection is not upgraded either.
      ...(tuning.secure ? {} : { doSTARTTLS: false }),
      auth: { user: settings.username, pass: settings.password },
      // The library's log would carry message data; the relay's log must not.
      logger: false,
      autoIdleDelay: tuning.idleAfterMs,
      maxIdleTime: tuning.idleRestartMs,
      connectionTimeout: tuning.connectTimeoutMs,
    });
    this.#client = client;

    const wake = new Wake();
    // What the connection's events report; read between the steps below.
    const link: { open: boolean; closed: boolean; failure: Error | undefined } = {
      open: false,
      closed: false,
      failure: undefined,
    };
    client.on('error', (error) => {
      link.failure ??= error;
    });
    client.on('close', () => {
      link.closed = true;
      wake.notify();
    });
    // The server says the inbox has grown: while idling, or with any answer.
    client.on('exists', () => {
      wake.notify();
    });
    const onStop = (): void => {
      if (!link.open) client.close();
      wake.notify();
    };
    signal.addEventListener('abort', onStop, { once: true });

    try {
      await client.connect();
      await client.mailboxOpen(MAILBOX, { readOnly: true });
      link.open = true;
      if (this.#stopped()) return;

      this.#everConnected = true;
      this.#refusedOnce = false;
      connected();
      log.info(`mail ${this.address}: connected, watching the inbox`);
      this.#setState('connected');
      const first = this.#settleFirst;
      this.#settleFirst = undefined;
      first?.resolve();

      for (;;) {
        await this.#sync(client);
        // Returns at once when the connection closed or mail came in meanwhile.
        await sleepOrWake(clock, wake, tuning.resyncMs, signal);
        if (this.#stopped()) return;
        if (link.closed) throw link.failure ?? new Error('the server closed the connection');
      }
    } finally {
      signal.removeEventListener('abort', onStop);
      if (client.usable) {
        try {
          await client.logout();
        } catch {
          // The connection is going away anyway.
        }
      }
      client.close();
      this.#client = undefined;
    }
  }

  /** Hands over every message after the bookmark, oldest first. */
  async #sync(client: ImapFlow): Promise<void> {
    const { bookmarks, emit, log } = this.#options;
    const mailbox = client.mailbox;
    if (mailbox === false) throw new Error('the inbox is not open');
    const uidValidity = String(mailbox.uidValidity);

    const bookmark = await bookmarks.read(this.address);
    if (bookmark?.uidValidity !== uidValidity) {
      // Newly linked: mail from now on, not the inbox's history. Or the
      // server renumbered the inbox (a new UIDVALIDITY): the old position
      // means nothing any more, so it goes on from the newest message.
      if (bookmark !== undefined) {
        log.warn(
          `mail ${this.address}: the mail server renumbered the inbox; going on from its newest message`,
        );
      }
      await bookmarks.write(this.address, { uidValidity, lastUid: await this.#newestUid(client) });
      return;
    }

    let lastUid = bookmark.lastUid;
    // `n:*` always includes the newest message, also when its UID is below n.
    const found = await client.search({ uid: `${String(lastUid + 1)}:*` }, { uid: true });
    if (!Array.isArray(found)) throw new Error('the mail server refused to list new messages');
    const uids = found.filter((uid) => uid > lastUid).sort((a, b) => a - b);
    for (const uid of uids) {
      if (this.#stopped()) return;
      const raw = await this.#fetch(client, uid, uidValidity);
      // A message that is gone again (deleted or moved meanwhile) is skipped.
      if (raw !== undefined) {
        try {
          await emit({
            source: 'email',
            account: this.address,
            id: `${uidValidity}-${String(uid)}`,
            raw,
          });
        } catch (error) {
          throw new NotQueued(`a message could not be queued (${describeError(error)})`);
        }
      }
      // Only now that the relay has it on disk does the bookmark move.
      lastUid = uid;
      await bookmarks.write(this.address, { uidValidity, lastUid });
    }
  }

  async #newestUid(client: ImapFlow): Promise<number> {
    const mailbox = client.mailbox;
    if (mailbox !== false && Number.isSafeInteger(mailbox.uidNext) && mailbox.uidNext > 0) {
      return mailbox.uidNext - 1;
    }
    // A server need not say UIDNEXT (RFC 3501 6.3.1): ask for the last message.
    if (mailbox === false || mailbox.exists === 0) return 0;
    const newest = await client.fetchOne('*', { uid: true });
    return newest === false ? 0 : newest.uid;
  }

  /** Fetches the headers and the text parts of one message. */
  async #fetch(client: ImapFlow, uid: number, uidValidity: string): Promise<EmailRaw | undefined> {
    const meta = await client.fetchOne(
      String(uid),
      {
        uid: true,
        internalDate: true,
        size: true,
        bodyStructure: true,
        // Only asked of a server with Gmail's extension.
        labels: true,
        threadId: true,
      },
      { uid: true },
    );
    if (meta === false) return undefined;

    const picked =
      meta.bodyStructure === undefined
        ? {}
        : selectTextParts<MessageStructureObject>(meta.bodyStructure);
    const wanted: { node: MessageStructureObject & { part: string }; limit: number }[] = [];
    if (picked.plain !== undefined) wanted.push({ node: picked.plain, limit: FETCH_LIMITS.plain });
    if (picked.html !== undefined) wanted.push({ node: picked.html, limit: FETCH_LIMITS.html });

    const content = await client.fetchOne(
      String(uid),
      {
        uid: true,
        bodyParts: [
          { key: 'HEADER', start: 0, maxLength: FETCH_LIMITS.headers },
          ...wanted.map(({ node, limit }) => ({ key: node.part, start: 0, maxLength: limit })),
        ],
      },
      { uid: true },
    );
    if (content === false) return undefined;

    const headers = content.headers ?? Buffer.alloc(0);
    const raw: EmailRaw = {
      mailbox: MAILBOX,
      uidValidity,
      uid,
      headers: headers.toString('latin1'),
      parts: [],
    };
    if (meta.internalDate instanceof Date) {
      raw.internalDate = Math.floor(meta.internalDate.getTime() / 1000);
    }
    if (meta.size !== undefined) raw.size = meta.size;
    if (headers.length >= FETCH_LIMITS.headers) raw.headersTruncated = true;
    for (const { node, limit } of wanted) {
      const body = content.bodyParts?.get(node.part);
      if (body === undefined) continue;
      const part: EmailRawPart = { part: node.part, type: node.type.toLowerCase(), body: '' };
      if (node.parameters !== undefined) part.parameters = node.parameters;
      if (node.encoding !== undefined) part.encoding = node.encoding;
      if (node.size !== undefined) part.size = node.size;
      part.body = body.toString('latin1');
      if (node.size === undefined ? body.length >= limit : body.length < node.size) {
        part.truncated = true;
      }
      raw.parts.push(part);
    }
    const gmail = gmailOf(client, meta);
    if (gmail !== undefined) raw.gmail = gmail;
    return fitRaw(raw);
  }
}

/** What Gmail's IMAP extension reported, for a Gmail account. */
function gmailOf(client: ImapFlow, meta: FetchMessageObject): EmailRaw['gmail'] {
  if (!client.capabilities.has('X-GM-EXT-1')) return undefined;
  const gmail: NonNullable<EmailRaw['gmail']> = { labels: [...(meta.labels ?? [])] };
  if (meta.emailId !== undefined) gmail.msgId = meta.emailId;
  if (meta.threadId !== undefined) gmail.threadId = meta.threadId;
  return gmail;
}
