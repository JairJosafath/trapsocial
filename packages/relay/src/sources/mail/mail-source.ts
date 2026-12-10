/**
 * The mail source (design 5.2): any number of mail accounts at any
 * provider, over IMAP. It holds one connection per account (`account.ts`)
 * and carries out the `mail.link` and `mail.unlink` commands.
 *
 * Passwords are never written to the Pi's disk (design 5.10): the accounts
 * come from the backend when the source starts (`GET /relay/accounts`) and
 * with each link command, and live in memory only. What is kept on disk is
 * each account's bookmark.
 */
import type {
  CommandType,
  ConnectionReport,
  MailAccountSettings,
  RelayCommand,
} from '@socialtrap/core';
import { describeError } from '../../log.js';
import { CommandFailure, type ResultOf, type Source, type SourceContext } from '../../source.js';
import { DEFAULT_TUNING, MailAccount, type MailTuning } from './account.js';
import { BookmarkStore } from './bookmarks.js';

export interface MailSourceOptions {
  /** Overrides of `DEFAULT_TUNING`, for tests. */
  tuning?: Partial<MailTuning>;
  /** How long a link command waits for the mail server before it gives up. */
  linkTimeoutMs?: number;
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** What arrives in a command or from the backend is checked before it is used. */
function isMailAccount(value: unknown): value is MailAccountSettings {
  if (typeof value !== 'object' || value === null) return false;
  const settings = value as Record<string, unknown>;
  const port = settings['port'];
  return (
    isText(settings['address']) &&
    isText(settings['host']) &&
    isText(settings['username']) &&
    typeof settings['password'] === 'string' &&
    settings['password'] !== '' &&
    typeof port === 'number' &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

function addressOf(value: string): string {
  return value.trim().toLowerCase();
}

export class MailSource implements Source {
  readonly name = 'mail';
  readonly commands: readonly CommandType[] = ['mail.link', 'mail.unlink'];
  readonly #tuning: MailTuning;
  readonly #linkTimeoutMs: number;
  readonly #accounts = new Map<string, MailAccount>();
  /** Accounts unlinked before the backend's list arrived: the list may still name them. */
  readonly #unlinked = new Set<string>();
  #context: SourceContext | undefined;
  #bookmarks: BookmarkStore | undefined;
  #stopping: AbortController | undefined;
  #loading: Promise<void> | undefined;

  constructor(options: MailSourceOptions = {}) {
    this.#tuning = { ...DEFAULT_TUNING, ...options.tuning };
    this.#linkTimeoutMs = options.linkTimeoutMs ?? 60 * 1000;
  }

  start(context: SourceContext): Promise<void> {
    this.#context = context;
    this.#bookmarks = new BookmarkStore(context.sessionDir);
    this.#stopping = new AbortController();
    // Waits until the relay is paired and the backend answers; meanwhile
    // link commands already work.
    this.#loading = this.#load(context, this.#stopping.signal);
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    this.#stopping?.abort();
    await this.#loading;
    const accounts = [...this.#accounts.values()];
    this.#accounts.clear();
    await Promise.all(accounts.map((account) => account.stop()));
    this.#context = undefined;
  }

  connections(): ConnectionReport[] {
    return [...this.#accounts.values()].map((account) => account.report());
  }

  async handleCommand(command: RelayCommand): Promise<ResultOf<CommandType>> {
    switch (command.type) {
      case 'mail.link':
        await this.#link(command.payload);
        return {};
      case 'mail.unlink':
        await this.#unlink(command.payload);
        return {};
      default:
        throw new CommandFailure('unsupported', 'The mail source does not know this command.');
    }
  }

  /** Connects to every account the backend holds. */
  async #load(context: SourceContext, signal: AbortSignal): Promise<void> {
    let listed: unknown[];
    try {
      const response = await context.fetchAccounts(signal);
      const mail: unknown = response.mail;
      listed = Array.isArray(mail) ? mail : [];
    } catch (error) {
      if (!signal.aborted) {
        context.log.error(`mail: the account list could not be fetched: ${describeError(error)}`);
      }
      return;
    }
    if (signal.aborted) return;

    for (const settings of listed) {
      if (!isMailAccount(settings)) {
        context.log.warn('mail: the backend listed an account with incomplete settings; skipped');
        continue;
      }
      const address = addressOf(settings.address);
      // A link or unlink command that came in meanwhile is newer than the list.
      if (this.#accounts.has(address) || this.#unlinked.has(address)) continue;
      const account = this.#create(context, settings, false);
      this.#accounts.set(address, account);
      account.start();
    }
    this.#unlinked.clear();
    context.log.info(`mail: ${String(this.#accounts.size)} linked accounts`);
    context.statusChanged();
    try {
      // Bookmarks of accounts that were unlinked while the relay was off.
      await this.#bookmarks?.keepOnly(new Set(this.#accounts.keys()));
    } catch (error) {
      context.log.warn(`mail: old bookmarks could not be removed: ${describeError(error)}`);
    }
  }

  #create(context: SourceContext, settings: MailAccountSettings, linking: boolean): MailAccount {
    const bookmarks = this.#bookmarks;
    if (bookmarks === undefined) throw new Error('the mail source is not started');
    return new MailAccount({
      settings,
      linking,
      emit: (item) => context.emit(item),
      statusChanged: () => {
        context.statusChanged();
      },
      bookmarks,
      clock: context.clock,
      log: context.log,
      tuning: this.#tuning,
    });
  }

  /**
   * Logs in to the account and answers when that has worked or failed
   * (docs/api.md, `mail.link`), then keeps listening. Linking an address
   * that is linked already replaces its settings, which is how the owner
   * gives a new password; its bookmark stays, so no mail is skipped.
   */
  async #link(payload: unknown): Promise<void> {
    const context = this.#context;
    if (context === undefined)
      throw new CommandFailure('failed', 'The mail source is not running.');
    if (!isMailAccount(payload)) {
      throw new CommandFailure('failed', 'The mail account settings are incomplete.');
    }
    const address = addressOf(payload.address);
    await this.#accounts.get(address)?.stop();
    this.#unlinked.delete(address);

    const account = this.#create(context, payload, true);
    this.#accounts.set(address, account);
    account.start();
    context.statusChanged();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new CommandFailure(
            'unreachable',
            `The mail server ${payload.host} did not answer in time.`,
          ),
        );
      }, this.#linkTimeoutMs);
    });
    try {
      await Promise.race([account.firstAttempt, timeout]);
    } catch (error) {
      // The backend forgets an account whose link command failed; so does the relay.
      await account.stop();
      if (this.#accounts.get(address) === account) this.#accounts.delete(address);
      context.statusChanged();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stops listening and forgets the account and its bookmark. */
  async #unlink(payload: unknown): Promise<void> {
    const context = this.#context;
    if (context === undefined)
      throw new CommandFailure('failed', 'The mail source is not running.');
    const given = (payload as { address?: unknown } | null)?.address;
    if (!isText(given)) throw new CommandFailure('failed', 'The command names no mail account.');
    const address = addressOf(given);
    this.#unlinked.add(address);
    const account = this.#accounts.get(address);
    this.#accounts.delete(address);
    await account?.stop();
    await this.#bookmarks?.remove(address);
    if (account === undefined) {
      throw new CommandFailure('notLinked', `The mail account ${address} is not linked.`);
    }
    context.log.info(`mail ${address}: unlinked`);
    context.statusChanged();
  }
}
