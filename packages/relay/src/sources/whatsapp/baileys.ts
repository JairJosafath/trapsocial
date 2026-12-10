/**
 * The WhatsApp connection built on Baileys, the open-source WhatsApp Web
 * client (design 5.1). This is the only file that touches Baileys.
 *
 * The relay is a linked device that only listens:
 *
 * - `markOnlineOnConnect: false`. Baileys then tells WhatsApp the device is
 *   `unavailable` when it connects, so the owner's account does not show as
 *   online, and the delivery receipts it must send for every message it
 *   receives are of the `inactive` kind, which do not show as read.
 * - No read receipts, no presence, no typing, no messages: the socket below is
 *   wrapped so that only the members in `USED_MEMBERS` are ever touched, and
 *   none of them sends anything to a chat. A test proves it.
 * - No full history: only what arrives from now on (and the backlog of while
 *   the relay was away) is delivered.
 */
import type { AuthenticationState, UserFacingSocketConfig, WASocket } from 'baileys';
import { describeError, type Logger } from '../../log.js';
import type {
  ConnectionUpdate,
  MessageBatch,
  WhatsAppConnector,
  WhatsAppGroup,
  WhatsAppSocket,
} from './socket.js';

/** The members of a Baileys socket that the relay uses: none of them sends to a chat. */
export const USED_MEMBERS = [
  'ev',
  'authState',
  'requestPairingCode',
  'groupFetchAllParticipating',
  'signalRepository',
  'logout',
  'end',
] as const;

export type BaileysSocketPart = Pick<WASocket, (typeof USED_MEMBERS)[number]>;

type BaileysLogger = NonNullable<UserFacingSocketConfig['logger']>;

/** What the linked device calls itself in the owner's list of linked devices. */
export const BROWSER_NAME = 'Chrome';

/** The socket settings. Kept apart so a test can check them. */
export function socketConfig(
  auth: AuthenticationState,
  logger: BaileysLogger,
  browser: [string, string, string],
): UserFacingSocketConfig {
  return {
    auth,
    logger,
    browser,
    // Never show the owner as online; delivery receipts stay `inactive`.
    markOnlineOnConnect: false,
    // Only new messages; the history the phone holds is not asked for.
    // (`shouldSyncHistoryMessage` stays at its default: Baileys needs the
    // first sync for its hidden-id-to-number table.)
    syncFullHistory: false,
    // Nothing is sent, so there are no own events to see.
    emitOwnEvents: false,
    // Messages are never sent, so there is nothing to resend from a store.
    getMessage: () => Promise.resolve(undefined),
  };
}

/** Baileys logs a lot, with numbers and content in its objects: only the text of errors is kept. */
export function quietLogger(log: Logger): BaileysLogger {
  const nothing = (): void => undefined;
  const logger: BaileysLogger = {
    level: 'error',
    child: () => logger,
    trace: nothing,
    debug: nothing,
    info: nothing,
    warn: nothing,
    error: (object: unknown, message?: string) => {
      const text = message ?? (typeof object === 'string' ? object : undefined);
      log.warn(`whatsapp: Baileys reports an error${text === undefined ? '' : `: ${text}`}`);
    },
  };
  return logger;
}

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const output = (error as { output?: { statusCode?: unknown } }).output;
  return typeof output?.statusCode === 'number' ? output.statusCode : undefined;
}

/** `15550123456` from `15550123456:12@s.whatsapp.net`. */
export function digitsOfJid(jid: unknown): string | undefined {
  if (typeof jid !== 'string') return undefined;
  const user = jid.split('@')[0]?.split(':')[0]?.split('_')[0] ?? '';
  return /^\d+$/.test(user) ? user : undefined;
}

/**
 * Wraps a Baileys socket. `saveCreds` writes the session whenever Baileys
 * changes it; `close` waits for the last write.
 */
export function adaptSocket(
  sock: BaileysSocketPart,
  saveCreds: () => Promise<void>,
  log: Logger,
): WhatsAppSocket {
  let saving: Promise<void> = Promise.resolve();
  sock.ev.on('creds.update', () => {
    saving = saving.then(saveCreds).catch((error: unknown) => {
      log.error(`whatsapp: the session could not be written: ${describeError(error)}`);
    });
  });

  return {
    onConnection(listener: (update: ConnectionUpdate) => void): void {
      sock.ev.on('connection.update', (update) => {
        const change: ConnectionUpdate = {};
        if (update.connection !== undefined) change.connection = update.connection;
        if (update.connection === 'close') {
          const error = update.lastDisconnect?.error;
          const statusCode = statusCodeOf(error);
          if (statusCode !== undefined) change.statusCode = statusCode;
          if (error instanceof Error) change.reason = error.message;
        }
        if (typeof update.qr === 'string' && update.qr !== '') change.qr = true;
        listener(change);
      });
    },
    onMessages(listener: (batch: MessageBatch) => void): void {
      sock.ev.on('messages.upsert', ({ messages, type }) => {
        listener({ messages, type });
      });
    },
    onCalls(listener: (calls: readonly unknown[]) => void): void {
      sock.ev.on('call', (calls) => {
        listener(calls);
      });
    },
    isRegistered: () => sock.authState.creds.registered,
    accountDigits: () => digitsOfJid(sock.authState.creds.me?.id),
    requestPairingCode: (digits) => sock.requestPairingCode(digits),
    async listGroups(): Promise<WhatsAppGroup[]> {
      const groups = await sock.groupFetchAllParticipating();
      return Object.values(groups).map((group) => ({ id: group.id, name: group.subject }));
    },
    async phoneNumberOf(lid: string): Promise<string | undefined> {
      try {
        return (await sock.signalRepository.lidMapping.getPNForLID(lid)) ?? undefined;
      } catch {
        return undefined;
      }
    },
    logout: () => sock.logout(),
    async close(): Promise<void> {
      await sock.end(undefined);
      await saving;
    },
  };
}

/** Opens connections with Baileys; Baileys is loaded the first time. */
export function baileysConnector(log: Logger): WhatsAppConnector {
  return {
    async open(authDir: string): Promise<WhatsAppSocket> {
      const baileys = await import('baileys');
      // Baileys marks the file-per-key session store deprecated in favour of
      // its SQLite one, which needs the native module `better-sqlite3` built
      // for the Pi. The file store is still supported and safe for one
      // process, and the relay is one process.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      const { state, saveCreds } = await baileys.useMultiFileAuthState(authDir);
      const logger = quietLogger(log);
      const auth: AuthenticationState = {
        creds: state.creds,
        keys: baileys.makeCacheableSignalKeyStore(state.keys, logger),
      };
      const sock = baileys.makeWASocket(
        socketConfig(auth, logger, baileys.Browsers.ubuntu(BROWSER_NAME)),
      );
      return adaptSocket(sock, saveCreds, log);
    },
  };
}
