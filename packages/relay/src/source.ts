/**
 * The source interface: what the relay asks of everything it holds a
 * connection for. Mail (step 6) and WhatsApp (step 7) are sources; the test
 * source in `sources/test-source.ts` is the smallest example.
 *
 * A source holds its connections, hands over what arrives with `emit`, says
 * how its connections are doing, and carries out the commands of the types it
 * names. It does not parse, filter or decide anything (design 5.1), and it
 * only ever reads: nothing is sent through the owner's accounts.
 */
import type {
  CommandError,
  CommandErrorCode,
  CommandType,
  CommandTypes,
  ConnectionReport,
  RelayAccountsResponse,
  RelayCommand,
  RelaySource,
  UnixSeconds,
} from '@socialtrap/core';
import type { Clock } from './clock.js';
import type { Logger } from './log.js';

/** One thing a source received, as it hands it to the relay. */
export interface RawItem {
  source: RelaySource;
  /** The linked account it arrived on: the envelope's `account`. */
  account: string;
  /**
   * The source's own identifier of this item (a WhatsApp message id, an IMAP
   * UIDVALIDITY and UID), the same every time the item is delivered. The
   * envelope id becomes `<source>:<account>:<id>`, so ingest recognises an
   * item it already has. Leave it out when the source has none: the item then
   * gets a random id once, when it is written to the queue.
   */
  id?: string;
  /** When the source received it; now, when left out. */
  receivedAt?: UnixSeconds;
  /**
   * What the source delivered, untouched; any JSON value. As JSON the whole
   * envelope must stay within `INGEST_LIMITS.envelopeBytes`: the source trims
   * before it emits (for mail: the HTML part first, then the text part).
   */
  raw: unknown;
}

/** What the relay gives a source when it starts it. */
export interface SourceContext {
  /**
   * Hands an item to the relay. Resolves when the item is safely on disk in
   * the queue; only then may the source tell its server that it has the item
   * (acknowledge it, move its bookmark). It rejects only when the disk cannot
   * be written.
   */
  emit(item: RawItem): Promise<void>;
  /**
   * Tells the relay that `connections()` now answers differently, so it
   * sends a heartbeat at once instead of at the next turn.
   */
  statusChanged(): void;
  /**
   * The mail accounts the backend holds (`GET /relay/accounts`). Waits until
   * the relay is paired and the backend answers. Passwords in the answer are
   * kept in memory only, never written to the Pi's disk.
   */
  fetchAccounts(signal?: AbortSignal): Promise<RelayAccountsResponse>;
  /**
   * A directory of this source's own on the data volume, for what must
   * survive a restart (the WhatsApp session, a mailbox bookmark). It exists.
   */
  readonly sessionDir: string;
  readonly log: Logger;
  readonly clock: Clock;
}

/** A command of one of the given types, as it arrives in a heartbeat. */
export type CommandOf<T extends CommandType> = Extract<RelayCommand, { type: T }>;

/** What a command of type `T` answers when it worked. */
export type ResultOf<T extends CommandType> = CommandTypes[T]['result'];

export interface Source {
  /** Short and unique: names the source in the log and its session directory. */
  readonly name: string;
  /** The command types this source carries out. No two sources share a type. */
  readonly commands: readonly CommandType[];
  /**
   * Starts the source: it sets up its connections and keeps them up by
   * itself from here on. It returns quickly; connecting goes on in the
   * background and shows in `connections()`.
   */
  start(context: SourceContext): Promise<void>;
  /** Closes every connection. After this the source emits nothing. */
  stop(): Promise<void>;
  /**
   * Every connection the source holds or is trying to set up, for the
   * heartbeat. A connection that is gone (unlinked) is no longer listed.
   * `failed` only when retrying by itself will not help. The relay fills in
   * `lastItemAt` from what the source emitted when the source leaves it out.
   */
  connections(): ConnectionReport[];
  /**
   * Carries out a command of one of the types in `commands` and returns its
   * result. To say that it could not, it throws a `CommandFailure`; anything
   * else thrown is reported as `failed`. Each command is given once.
   */
  handleCommand(command: RelayCommand): Promise<ResultOf<CommandType>>;
}

/** Thrown by `handleCommand` to answer a command with an error the owner sees. */
export class CommandFailure extends Error {
  readonly code: CommandErrorCode;

  constructor(code: CommandErrorCode, message: string) {
    super(message);
    this.name = 'CommandFailure';
    this.code = code;
  }

  toCommandError(): CommandError {
    return { code: this.code, message: this.message };
  }
}
