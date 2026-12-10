/** Helpers for the tests: a store, a clock, a push driver and an app on the mock backend. */
import type { PushSubscriptionRequest } from '@socialtrap/core';
import { App } from './app.svelte.js';
import {
  MOCK_PASSWORD,
  createMockBackend,
  type MockBackend,
  type MockPreset,
} from './mock/backend.js';
import type { KeyValueStore } from './onboarding.js';
import type { Permission, PushDriver } from './push.js';

export function memoryStore(initial: Record<string, string> = {}): KeyValueStore {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

/** A clock that moves one second every time it is read: each request takes a second. */
export function tickingClock(start = 1_765_300_000): () => number {
  let at = start;
  return () => {
    at += 1;
    return at;
  };
}

export const TEST_SUBSCRIPTION: PushSubscriptionRequest = {
  endpoint: 'https://push.invalid/test',
  keys: { p256dh: 'p', auth: 'a' },
};

export interface FakePush extends PushDriver {
  /** What the owner will answer to the permission question. */
  answer: Permission;
  state: Permission;
  subscription: PushSubscriptionRequest | null;
  available: boolean;
  failSubscribe: boolean;
}

export function fakePush(overrides: Partial<FakePush> = {}): FakePush {
  const push: FakePush = {
    answer: 'granted',
    state: 'default',
    subscription: null,
    available: true,
    failSubscribe: false,
    supported: () => push.available,
    permission: () => push.state,
    requestPermission: () => {
      push.state = push.answer;
      return Promise.resolve(push.state);
    },
    current: () => Promise.resolve(push.subscription),
    subscribe: () => {
      if (push.failSubscribe) return Promise.reject(new Error('the push service refused'));
      push.subscription = TEST_SUBSCRIPTION;
      return Promise.resolve(TEST_SUBSCRIPTION);
    },
    unsubscribe: () => {
      push.subscription = null;
      return Promise.resolve();
    },
    ...overrides,
  };
  return push;
}

export interface TestApp {
  app: App;
  mock: MockBackend;
  push: FakePush;
  store: KeyValueStore;
  badges: number[];
}

/** An app on a mock backend, with polling fast enough for a test. */
export async function testApp(
  options: { preset?: MockPreset; signedIn?: boolean; push?: Partial<FakePush> } = {},
): Promise<TestApp> {
  const mock = createMockBackend({ now: tickingClock(), preset: options.preset ?? 'linked' });
  const store = memoryStore();
  const push = fakePush(options.push);
  const badges: number[] = [];
  const app = new App({
    baseUrl: 'https://api.invalid',
    fetch: mock.fetch,
    store,
    push,
    demo: true,
    onBadge: (count) => badges.push(count),
    poll: { command: 1, status: 5 },
  });
  if (options.signedIn !== false) await app.signIn(MOCK_PASSWORD);
  return { app, mock, push, store, badges };
}
