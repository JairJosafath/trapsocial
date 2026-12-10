/**
 * Web Push on this phone, behind one small interface so the app does not care
 * whether it talks to the browser or, in demo mode, to a stand-in.
 */
import type { PushSubscriptionRequest } from '@socialtrap/core';
import type { KeyValueStore } from './onboarding.js';

export type Permission = 'default' | 'granted' | 'denied';

export interface PushDriver {
  /** Whether this browser can do Web Push at all (on iOS: only from the home screen). */
  supported: () => boolean;
  permission: () => Permission;
  requestPermission: () => Promise<Permission>;
  /** This phone's subscription, if the browser still has one. */
  current: () => Promise<PushSubscriptionRequest | null>;
  subscribe: (publicKey: string) => Promise<PushSubscriptionRequest>;
  unsubscribe: () => Promise<void>;
}

/** The VAPID key as `pushManager.subscribe` wants it. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

/** A browser subscription as the contract's `PushSubscriptionRequest`. */
export function toRequest(subscription: PushSubscriptionJSON): PushSubscriptionRequest {
  const { endpoint, keys } = subscription;
  if (!endpoint || !keys?.p256dh || !keys.auth) {
    throw new Error('the browser gave an incomplete push subscription');
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

function browserPermission(): Permission {
  return typeof Notification === 'undefined' ? 'denied' : Notification.permission;
}

async function askBrowser(): Promise<Permission> {
  if (typeof Notification === 'undefined') return 'denied';
  return Notification.requestPermission();
}

export function browserPushDriver(): PushDriver {
  const supported = () =>
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof PushManager !== 'undefined' &&
    typeof Notification !== 'undefined';
  return {
    supported,
    permission: browserPermission,
    requestPermission: askBrowser,
    current: async () => {
      if (!supported()) return null;
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      return subscription ? toRequest(subscription.toJSON()) : null;
    },
    subscribe: async (publicKey) => {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToBytes(publicKey),
      });
      return toRequest(subscription.toJSON());
    },
    unsubscribe: async () => {
      if (!supported()) return;
      const registration = await navigator.serviceWorker.ready;
      await (await registration.pushManager.getSubscription())?.unsubscribe();
    },
  };
}

const DEMO_KEY = 'socialtrap.demo.push';
const DEMO_SUBSCRIPTION: PushSubscriptionRequest = {
  endpoint: 'https://push.invalid/demo-subscription',
  keys: { p256dh: 'demo', auth: 'demo' },
};

/**
 * Demo mode has no push service. The permission question is the browser's
 * real one; the subscription is a stand-in the mock backend accepts, and the
 * mock's pushes are handed to the service worker by the page (see main.ts).
 */
export function demoPushDriver(store: KeyValueStore): PushDriver {
  return {
    supported: () => typeof Notification !== 'undefined',
    permission: browserPermission,
    requestPermission: askBrowser,
    current: () => Promise.resolve(store.getItem(DEMO_KEY) === '1' ? DEMO_SUBSCRIPTION : null),
    subscribe: () => {
      store.setItem(DEMO_KEY, '1');
      return Promise.resolve(DEMO_SUBSCRIPTION);
    },
    unsubscribe: () => {
      store.removeItem(DEMO_KEY);
      return Promise.resolve();
    },
  };
}
