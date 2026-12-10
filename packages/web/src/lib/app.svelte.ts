/**
 * The state the screens share: the session, the last status, the unseen
 * count, notifications for this phone. One instance is made in main.ts and
 * handed to the components.
 */
import type { CommandRequest, CommandView, StatusResponse } from '@socialtrap/core';
import { ApiError, createApi, type Api, type FetchLike } from './api.js';
import type { KeyValueStore } from './onboarding.js';
import type { PushDriver } from './push.js';

const TOKEN_KEY = 'socialtrap.token';
const PUSH_KEY = 'socialtrap.push';

export interface AppOptions {
  baseUrl: string;
  fetch: FetchLike;
  store: KeyValueStore;
  push: PushDriver;
  /** Running against the mock backend. */
  demo: boolean;
  /** Called with the unseen count whenever it changes: the icon badge. */
  onBadge?: (count: number) => void;
  /** Milliseconds between polls. The contract says 2 s for commands, a few for status. */
  poll?: { command: number; status: number };
}

export type NotificationsState =
  /** This browser cannot do Web Push (on an iPhone: not opened from the home screen). */
  | 'unsupported'
  | 'off'
  /** The owner refused the permission; only the phone's settings can change that. */
  | 'blocked'
  | 'on'
  /** Turned on, but the browser lost the subscription and it could not be renewed. */
  | 'lapsed';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class App {
  readonly api: Api;
  readonly push: PushDriver;
  readonly demo: boolean;
  readonly store: KeyValueStore;
  readonly poll: { command: number; status: number };

  token = $state<string | null>(null);
  status = $state<StatusResponse | null>(null);
  /** The last status request failed: what is shown may be old. */
  statusFailed = $state(false);
  unseenPassed = $state(0);
  notifications = $state<NotificationsState>('off');

  #onBadge: (count: number) => void;
  #watchers = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: AppOptions) {
    this.store = options.store;
    this.push = options.push;
    this.demo = options.demo;
    this.poll = options.poll ?? { command: 2000, status: 3000 };
    this.#onBadge = options.onBadge ?? (() => undefined);
    this.token = this.store.getItem(TOKEN_KEY);
    this.api = createApi({
      baseUrl: options.baseUrl,
      fetch: options.fetch,
      getToken: () => this.token,
      onUnauthorized: () => {
        this.#dropToken();
      },
    });
    this.notifications = this.#notificationsNow();
  }

  get signedIn(): boolean {
    return this.token !== null;
  }

  #dropToken(): void {
    this.token = null;
    this.status = null;
    this.store.removeItem(TOKEN_KEY);
  }

  async signIn(password: string): Promise<void> {
    const { token } = await this.api.signIn(password);
    this.token = token;
    this.store.setItem(TOKEN_KEY, token);
  }

  async signOut(): Promise<void> {
    try {
      await this.api.signOut();
    } catch {
      // Signing out of this phone works without the server too.
    }
    this.#dropToken();
  }

  setUnseen(count: number): void {
    this.unseenPassed = count;
    this.#onBadge(count);
  }

  async refreshStatus(): Promise<StatusResponse | null> {
    if (!this.signedIn) return null;
    try {
      const status = await this.api.status();
      this.status = status;
      this.statusFailed = false;
      this.setUnseen(status.unseenPassed);
      return status;
    } catch {
      this.statusFailed = true;
      return null;
    }
  }

  /**
   * Keeps the status fresh while a status or linking screen shows. Returns
   * the function that stops it; polling ends with the last watcher.
   */
  watchStatus(): () => void {
    this.#watchers += 1;
    if (this.#watchers === 1) {
      const tick = async () => {
        await this.refreshStatus();
        if (this.#watchers > 0) this.#timer = setTimeout(() => void tick(), this.poll.status);
      };
      void tick();
    }
    return () => {
      this.#watchers -= 1;
      if (this.#watchers === 0) clearTimeout(this.#timer);
    };
  }

  /** Asks the relay for something and waits for its answer (docs/api.md, "Linking"). */
  async runCommand<T extends CommandRequest>(
    request: T,
  ): Promise<Extract<CommandView, { type: T['type'] }>> {
    let command = await this.api.createCommand(request);
    while (command.status === 'pending') {
      await sleep(this.poll.command);
      command = await this.api.getCommand(command.id);
    }
    return command as Extract<CommandView, { type: T['type'] }>;
  }

  // -- Notifications for this phone ----------------------------------------

  #wanted(): boolean {
    return this.store.getItem(PUSH_KEY) === 'on';
  }

  #notificationsNow(): NotificationsState {
    if (!this.push.supported()) return 'unsupported';
    if (this.push.permission() === 'denied') return 'blocked';
    return this.#wanted() ? 'on' : 'off';
  }

  /** Asks the permission, subscribes and tells the backend. */
  async enableNotifications(): Promise<NotificationsState> {
    if (!this.push.supported()) return (this.notifications = 'unsupported');
    const permission = await this.push.requestPermission();
    if (permission !== 'granted') {
      return (this.notifications = permission === 'denied' ? 'blocked' : 'off');
    }
    const subscription = await this.push.subscribe(await this.api.getPushKey());
    await this.api.subscribePush(subscription);
    this.store.setItem(PUSH_KEY, 'on');
    return (this.notifications = 'on');
  }

  async disableNotifications(): Promise<void> {
    this.store.removeItem(PUSH_KEY);
    const subscription = await this.push.current().catch(() => null);
    if (subscription) {
      await this.api.unsubscribePush(subscription.endpoint).catch(() => undefined);
    }
    await this.push.unsubscribe().catch(() => undefined);
    this.notifications = this.#notificationsNow();
  }

  /** The test notification of onboarding. */
  async sendTestNotification(): Promise<void> {
    const subscription = await this.push.current();
    if (!subscription) throw new ApiError('notFound', 404, 'this phone has no subscription');
    await this.api.testPush(subscription.endpoint);
  }

  /**
   * Every time the app opens with notifications turned on: send the
   * subscription again, which repairs one the backend lost, and renew one the
   * browser lost. If that fails the owner is warned (design 5.6).
   */
  async checkNotifications(): Promise<NotificationsState> {
    this.notifications = this.#notificationsNow();
    if (this.notifications !== 'on' || !this.signedIn) return this.notifications;
    try {
      let subscription = await this.push.current();
      subscription ??= await this.push.subscribe(await this.api.getPushKey());
      await this.api.subscribePush(subscription);
    } catch (error) {
      // No connection is not a lapsed subscription; say nothing until it is known.
      if (!(error instanceof ApiError)) this.notifications = 'lapsed';
    }
    return this.notifications;
  }
}
