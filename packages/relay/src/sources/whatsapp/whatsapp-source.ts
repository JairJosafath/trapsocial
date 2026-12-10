/**
 * The WhatsApp source (design 5.1, 5.5): the relay is a linked device of the
 * owner's WhatsApp account, through Baileys (`baileys.ts`), and only listens.
 *
 * - It forwards every message that arrives (`messages.upsert`, both new ones
 *   and the backlog of while the relay was away) and every call that comes in
 *   (`call` with status `offer`). It decides nothing about them: the WhatsApp
 *   normaliser in `@socialtrap/core` does.
 * - It carries out `whatsapp.pair`, `whatsapp.unlink` and
 *   `whatsapp.listGroups`.
 * - The session (Baileys' keys) lives in `auth/` in the source's own
 *   directory on the data volume, so a restart does not need a new pairing.
 * - It reconnects by itself with a growing pause; it reports `failed` only
 *   when WhatsApp unlinked the device (`loggedOut`), when the session is in
 *   use elsewhere or refused, when a pairing code was not entered in time, or
 *   when WhatsApp has been unreachable for a long time.
 *
 * Nothing is ever sent through the owner's account: see `socket.ts`.
 */
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  parseJid,
  type CommandType,
  type ConnectionErrorCode,
  type ConnectionReport,
  type ConnectionState,
  type RelayCommand,
  type UnixSeconds,
} from '@socialtrap/core';
import { describeError } from '../../log.js';
import { CommandFailure, type ResultOf, type Source, type SourceContext } from '../../source.js';
import { baileysConnector } from './baileys.js';
import { rawCall, rawMessage } from './raw.js';
import type {
  ConnectionUpdate,
  MessageBatch,
  WhatsAppConnector,
  WhatsAppSocket,
} from './socket.js';

export interface WhatsAppTuning {
  backoff: { firstMs: number; maxMs: number };
  /** After this long without a connection the connection is `failed` (`unreachable`); retrying goes on. */
  unreachableAfterSeconds: number;
  /** How long `whatsapp.pair` waits for WhatsApp to be ready for a pairing code. */
  pairTimeoutMs: number;
  /** How long `whatsapp.unlink` waits for WhatsApp to confirm the logout. */
  logoutTimeoutMs: number;
}

export const DEFAULT_WHATSAPP_TUNING: WhatsAppTuning = {
  backoff: { firstMs: 2000, maxMs: 5 * 60 * 1000 },
  unreachableAfterSeconds: 30 * 60,
  pairTimeoutMs: 60 * 1000,
  logoutTimeoutMs: 15 * 1000,
};

export interface WhatsAppSourceOptions {
  /** The WhatsApp connection; Baileys when left out. Tests give a fake one. */
  connector?: WhatsAppConnector;
  tuning?: Partial<WhatsAppTuning>;
}

/** Baileys' `DisconnectReason` codes the source acts on. */
const CLOSED = {
  loggedOut: 401,
  forbidden: 403,
  multideviceMismatch: 411,
  connectionReplaced: 440,
  restartRequired: 515,
} as const;

const MESSAGES = {
  loggedOut: 'WhatsApp unlinked this device. Link WhatsApp again in the app.',
  pairingExpired: 'The pairing code was not entered in time. Ask the app for a new code.',
  replaced:
    'Another program opened this WhatsApp session, so the relay stopped. Link WhatsApp again in the app.',
  forbidden: 'WhatsApp refused this linked device. Link WhatsApp again in the app.',
  mismatch: 'WhatsApp no longer accepts this session. Link WhatsApp again in the app.',
} as const;

/** `15550123456` from `+1 555 0123 456`; undefined when it is no number. */
function digitsOfNumber(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith('+')) return undefined;
  const digits = trimmed.slice(1).replace(/[\s().-]/g, '');
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : undefined;
}

/** `ABCD-1234` from `ABCD1234`, as WhatsApp shows the field. */
function formatCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface Status {
  account: string;
  state: ConnectionState;
  since: UnixSeconds;
  error?: { code: ConnectionErrorCode; message: string };
}

/** A pairing that waits for WhatsApp to be ready for a code. */
interface PairingWait {
  ready: () => void;
  closed: (code: number | undefined) => void;
}

export class WhatsAppSource implements Source {
  readonly name = 'whatsapp';
  readonly commands: readonly CommandType[] = [
    'whatsapp.pair',
    'whatsapp.unlink',
    'whatsapp.listGroups',
  ];
  readonly #tuning: WhatsAppTuning;
  readonly #givenConnector: WhatsAppConnector | undefined;
  #connector: WhatsAppConnector | undefined;
  #context: SourceContext | undefined;
  #stopping = new AbortController();
  #socket: WhatsAppSocket | undefined;
  /** Counts sockets: events of a socket that is no longer the current one are ignored. */
  #generation = 0;
  #status: Status | undefined;
  #pause: number;
  #downSince: UnixSeconds = 0;
  /** The pause before the next reconnect; aborted to cancel it. */
  #retry: AbortController | undefined;
  #pairing: PairingWait | undefined;
  /** Forwarding keeps the order in which Baileys delivered. */
  #forwarding: Promise<void> = Promise.resolve();
  /** Commands run one after another, so pairing and unlinking never overlap. */
  #commandQueue: Promise<unknown> = Promise.resolve();

  constructor(options: WhatsAppSourceOptions = {}) {
    this.#tuning = { ...DEFAULT_WHATSAPP_TUNING, ...options.tuning };
    this.#givenConnector = options.connector;
    this.#pause = this.#tuning.backoff.firstMs;
  }

  /** Asked on purpose after every wait: stopping happens meanwhile. */
  #stopped(): boolean {
    return this.#stopping.signal.aborted;
  }

  get #authDir(): string {
    const context = this.#context;
    if (context === undefined) throw new Error('the WhatsApp source is not started');
    return join(context.sessionDir, 'auth');
  }

  async start(context: SourceContext): Promise<void> {
    this.#context = context;
    this.#connector = this.#givenConnector ?? baileysConnector(context.log);
    this.#stopping = new AbortController();
    const account = await this.#storedAccount();
    if (account === undefined) {
      context.log.info('whatsapp: not linked');
      return;
    }
    this.#downSince = context.clock.now();
    this.#setStatus(account, 'connecting');
    void this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopping.abort();
    await this.#closeSocket();
    await this.#forwarding;
    this.#status = undefined;
    this.#context = undefined;
  }

  connections(): ConnectionReport[] {
    const status = this.#status;
    if (status === undefined) return [];
    const report: ConnectionReport = {
      source: 'whatsapp',
      account: status.account,
      state: status.state,
      since: status.since,
    };
    if (status.error !== undefined) report.error = status.error;
    return [report];
  }

  handleCommand(command: RelayCommand): Promise<ResultOf<CommandType>> {
    const run = async (): Promise<ResultOf<CommandType>> => {
      switch (command.type) {
        case 'whatsapp.pair':
          return { pairingCode: await this.#pair(command.payload) };
        case 'whatsapp.unlink':
          await this.#unlink();
          return {};
        case 'whatsapp.listGroups':
          return { groups: await this.#listGroups() };
        default:
          throw new CommandFailure(
            'unsupported',
            'The WhatsApp source does not know this command.',
          );
      }
    };
    const result = this.#commandQueue.then(run, run);
    this.#commandQueue = result.catch(() => undefined);
    return result;
  }

  // -------------------------------------------------------------------------
  // The session on disk

  /** The linked account of a session on disk, `+15550123456`; undefined when there is none. */
  async #storedAccount(): Promise<string | undefined> {
    let creds: unknown;
    try {
      creds = JSON.parse(await readFile(join(this.#authDir, 'creds.json'), 'utf8'));
    } catch {
      return undefined;
    }
    if (!isRecord(creds) || creds['registered'] !== true) return undefined;
    const me = creds['me'];
    const id = isRecord(me) ? me['id'] : undefined;
    const user = typeof id === 'string' ? id.split('@')[0]?.split(':')[0] : undefined;
    return user !== undefined && /^\d+$/.test(user) ? `+${user}` : undefined;
  }

  async #removeSession(): Promise<void> {
    await rm(this.#authDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // The connection

  #setStatus(
    account: string,
    state: ConnectionState,
    error?: { code: ConnectionErrorCode; message: string },
  ): void {
    const context = this.#context;
    if (context === undefined) return;
    const previous = this.#status;
    if (
      previous?.account === account &&
      previous.state === state &&
      previous.error?.code === error?.code
    ) {
      return;
    }
    this.#status = { account, state, since: context.clock.now() };
    if (error !== undefined) this.#status.error = error;
    context.statusChanged();
  }

  #clearStatus(): void {
    if (this.#status === undefined) return;
    this.#status = undefined;
    this.#context?.statusChanged();
  }

  #fail(code: ConnectionErrorCode, message: string): void {
    const status = this.#status;
    if (status === undefined) return;
    this.#context?.log.error(`whatsapp ${status.account}: ${message}`);
    this.#setStatus(status.account, 'failed', { code, message });
  }

  /** Opens a socket with the session on disk and follows it. */
  async #connect(): Promise<WhatsAppSocket | undefined> {
    const context = this.#context;
    const connector = this.#connector;
    if (context === undefined || connector === undefined || this.#stopping.signal.aborted) {
      return undefined;
    }
    const generation = ++this.#generation;
    let socket: WhatsAppSocket;
    try {
      socket = await connector.open(this.#authDir);
    } catch (error) {
      context.log.error(`whatsapp: the connection could not be set up: ${describeError(error)}`);
      if (generation === this.#generation) this.#reconnectLater();
      return undefined;
    }
    if (generation !== this.#generation || this.#stopped()) {
      await socket.close();
      return undefined;
    }
    this.#socket = socket;
    const current = (): boolean => generation === this.#generation;
    socket.onConnection((update) => {
      if (current()) this.#onConnection(socket, update);
    });
    socket.onMessages((batch) => {
      if (current()) this.#onMessages(socket, batch);
    });
    socket.onCalls((calls) => {
      if (current()) this.#onCalls(socket, calls);
    });
    return socket;
  }

  /** Closes the current socket, if any, and cancels a pending reconnect. */
  async #closeSocket(): Promise<void> {
    this.#generation += 1;
    this.#retry?.abort();
    this.#retry = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    try {
      await socket?.close();
    } catch (error) {
      this.#context?.log.warn(`whatsapp: closing the connection failed: ${describeError(error)}`);
    }
  }

  #onConnection(socket: WhatsAppSocket, update: ConnectionUpdate): void {
    if (update.qr === true) this.#pairing?.ready();
    if (update.connection === 'open') {
      if (!socket.isRegistered()) return;
      const digits = socket.accountDigits();
      const account = digits === undefined ? this.#status?.account : `+${digits}`;
      if (account === undefined) return;
      this.#pause = this.#tuning.backoff.firstMs;
      this.#context?.log.info(`whatsapp ${account}: connected`);
      this.#setStatus(account, 'connected');
    } else if (update.connection === 'close') {
      void this.#onClose(socket, update);
    }
  }

  async #onClose(socket: WhatsAppSocket, update: ConnectionUpdate): Promise<void> {
    const context = this.#context;
    if (context === undefined || this.#stopping.signal.aborted) return;
    this.#generation += 1;
    this.#socket = undefined;
    const code = update.statusCode;
    const registered = socket.isRegistered();
    try {
      await socket.close();
    } catch {
      // It is closed already.
    }
    const pairing = this.#pairing;
    if (pairing !== undefined) {
      pairing.closed(code);
      return;
    }

    // WhatsApp asks for a new connection right after pairing, and now and then.
    if (code === CLOSED.restartRequired) {
      void this.#connect();
      return;
    }
    if (!registered) {
      // A pairing code was asked for and not entered in time.
      await this.#removeSession();
      this.#fail('failed', MESSAGES.pairingExpired);
      return;
    }
    switch (code) {
      case CLOSED.loggedOut:
        await this.#removeSession();
        this.#fail('loggedOut', MESSAGES.loggedOut);
        return;
      case CLOSED.connectionReplaced:
        this.#fail('failed', MESSAGES.replaced);
        return;
      case CLOSED.forbidden:
        this.#fail('failed', MESSAGES.forbidden);
        return;
      case CLOSED.multideviceMismatch:
        this.#fail('failed', MESSAGES.mismatch);
        return;
      default:
        break;
    }
    const status = this.#status;
    if (status === undefined) return;
    const reason = update.reason ?? `code ${String(code ?? 'unknown')}`;
    if (status.state === 'connected') {
      this.#downSince = context.clock.now();
      context.log.warn(`whatsapp ${status.account}: the connection was lost (${reason})`);
    }
    if (context.clock.now() - this.#downSince >= this.#tuning.unreachableAfterSeconds) {
      this.#fail(
        'unreachable',
        `WhatsApp could not be reached (${reason}); the relay keeps trying.`,
      );
    } else {
      this.#setStatus(status.account, 'connecting');
    }
    this.#reconnectLater();
  }

  #reconnectLater(): void {
    const context = this.#context;
    if (context === undefined || this.#stopping.signal.aborted) return;
    const retry = new AbortController();
    this.#retry = retry;
    const pause = this.#pause;
    this.#pause = Math.min(this.#pause * 2, this.#tuning.backoff.maxMs);
    void context.clock.sleep(pause, retry.signal).then(() => {
      if (retry.signal.aborted || this.#stopping.signal.aborted) return;
      this.#retry = undefined;
      void this.#connect();
    });
  }

  // -------------------------------------------------------------------------
  // What arrives

  #onMessages(socket: WhatsAppSocket, batch: MessageBatch): void {
    // `notify`: new. `append`: arrived while the relay was away, or sent from
    // another device of the owner (the normaliser skips those).
    if (batch.type !== 'notify' && batch.type !== 'append') return;
    for (const message of batch.messages) {
      if (!isRecord(message)) continue;
      // A stub without content (a message not decrypted yet, a group change)
      // is not forwarded: the decrypted message that follows carries the same
      // id and would be taken for a copy of the stub.
      if (!isRecord(message['message'])) continue;
      const key = message['key'];
      const id = isRecord(key) ? key['id'] : undefined;
      if (typeof id !== 'string' || id === '') continue;
      this.#forward(id, () => rawMessage(message, (lid) => socket.phoneNumberOf(lid)));
    }
  }

  #onCalls(socket: WhatsAppSocket, calls: readonly unknown[]): void {
    for (const call of calls) {
      // One call is many updates; the one that says it comes in is `offer`.
      if (!isRecord(call) || call['status'] !== 'offer') continue;
      const id = call['id'];
      if (typeof id !== 'string' || id === '') continue;
      this.#forward(`call/${id}`, () => rawCall(call, (lid) => socket.phoneNumberOf(lid)));
    }
  }

  #forward(id: string, build: () => Promise<unknown>): void {
    const context = this.#context;
    const account = this.#status?.account;
    if (context === undefined || account === undefined) return;
    this.#forwarding = this.#forwarding.then(async () => {
      try {
        const raw = await build();
        if (raw === undefined) {
          context.log.warn(`whatsapp ${account}: item ${id} is too large to send; dropped`);
          return;
        }
        await context.emit({ source: 'whatsapp', account, id, raw });
      } catch (error) {
        context.log.error(`whatsapp ${account}: item ${id} was lost: ${describeError(error)}`);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Commands

  async #pair(payload: unknown): Promise<string> {
    const context = this.#context;
    if (context === undefined)
      throw new CommandFailure('failed', 'The WhatsApp source is not running.');
    const digits = digitsOfNumber(isRecord(payload) ? payload['phoneNumber'] : undefined);
    if (digits === undefined) {
      throw new CommandFailure(
        'failed',
        'The phone number must be in international form, such as +15550123456.',
      );
    }
    // A linked session that works is not replaced by accident; one that
    // failed (unlinked, refused, in use elsewhere) is.
    const working = this.#status !== undefined && this.#status.state !== 'failed';
    if (working && (await this.#storedAccount()) !== undefined) {
      throw new CommandFailure(
        'failed',
        'WhatsApp is linked already. Unlink it first to link it again.',
      );
    }
    const account = `+${digits}`;
    await this.#closeSocket();
    await this.#removeSession();
    this.#pause = this.#tuning.backoff.firstMs;
    this.#downSince = context.clock.now();
    this.#setStatus(account, 'connecting');

    let settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
    const ready = new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    });
    this.#pairing = {
      ready: () => settle?.resolve(),
      closed: (code) => {
        settle?.reject(
          new CommandFailure(
            'unreachable',
            `WhatsApp closed the connection before a pairing code could be asked for (code ${String(code ?? 'unknown')}).`,
          ),
        );
      },
    };
    const timer = setTimeout(() => {
      settle?.reject(new CommandFailure('unreachable', 'WhatsApp did not answer in time.'));
    }, this.#tuning.pairTimeoutMs);

    try {
      const socket = await this.#connect();
      if (socket === undefined) {
        throw new CommandFailure('unreachable', 'The connection to WhatsApp could not be set up.');
      }
      await ready;
      let code: string;
      try {
        code = await socket.requestPairingCode(digits);
      } catch (error) {
        throw new CommandFailure(
          'failed',
          `WhatsApp refused to give a pairing code: ${describeError(error)}`,
        );
      }
      context.log.info(`whatsapp ${account}: pairing code issued; waiting for it to be entered`);
      return formatCode(code);
    } catch (error) {
      await this.#closeSocket();
      await this.#removeSession();
      this.#clearStatus();
      throw error;
    } finally {
      clearTimeout(timer);
      this.#pairing = undefined;
    }
  }

  async #unlink(): Promise<void> {
    const context = this.#context;
    if (context === undefined)
      throw new CommandFailure('failed', 'The WhatsApp source is not running.');
    const status = this.#status;
    const stored = await this.#storedAccount();
    if (status === undefined && stored === undefined) {
      throw new CommandFailure('notLinked', 'WhatsApp is not linked.');
    }
    const account = status?.account ?? stored ?? 'WhatsApp';
    const socket = this.#socket;
    if (socket !== undefined && status?.state === 'connected') {
      // Log out at WhatsApp, so the device leaves the owner's list. The
      // connection then closes; it is not followed any more.
      this.#generation += 1;
      try {
        await Promise.race([
          socket.logout(),
          new Promise((_, reject) =>
            setTimeout(() => {
              reject(new Error('no answer'));
            }, this.#tuning.logoutTimeoutMs),
          ),
        ]);
      } catch (error) {
        context.log.warn(
          `whatsapp ${account}: WhatsApp did not confirm the logout (${describeError(error)}); remove the device in WhatsApp's linked devices`,
        );
      }
    } else if (stored !== undefined) {
      context.log.warn(
        `whatsapp ${account}: not connected, so only the session on the Pi is deleted; remove the device in WhatsApp's linked devices`,
      );
    }
    await this.#closeSocket();
    await this.#removeSession();
    this.#clearStatus();
    context.log.info(`whatsapp ${account}: unlinked`);
  }

  async #listGroups(): Promise<{ id: string; name: string }[]> {
    const socket = this.#socket;
    const status = this.#status;
    if (status === undefined || (status.state === 'failed' && status.error?.code === 'loggedOut')) {
      throw new CommandFailure('notLinked', 'WhatsApp is not linked.');
    }
    if (socket === undefined || status.state !== 'connected') {
      throw new CommandFailure('unreachable', 'WhatsApp is not connected right now.');
    }
    let groups: { id: string; name: string }[];
    try {
      groups = await socket.listGroups();
    } catch (error) {
      throw new CommandFailure(
        'unreachable',
        `WhatsApp did not list the groups: ${describeError(error)}`,
      );
    }
    return groups
      .map((group) => {
        const jid = parseJid(group.id);
        return { id: jid === undefined ? group.id : `${jid.user}@${jid.server}`, name: group.name };
      })
      .filter((group) => group.id.endsWith('@g.us'))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
