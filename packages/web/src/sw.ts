/// <reference lib="webworker" />
/**
 * The service worker: keeps the app shell available offline, shows Web Push
 * notifications (design 5.7), sets the icon badge and opens the right screen
 * when a notification is tapped.
 */
import {
  notificationFor,
  parsePush,
  type NotificationData,
  type WorkerMessage,
} from './lib/sw-logic.js';

const sw = self as unknown as ServiceWorkerGlobalScope;

// Replaced at build time with the files of this build (see vite.config.ts).
declare const __PRECACHE__: string[];
declare const __BUILD_ID__: string;

const CACHE = `socialtrap-${__BUILD_ID__}`;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(__PRECACHE__))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => sw.clients.claim()),
  );
});

const FILES = new Set(__PRECACHE__.map((file) => new URL(file, sw.registration.scope).href));

// The app's own files come from the cache, so it opens without a connection.
// Everything else is left to the browser: above all the API, which the
// backend serves from this same address (docs/api.md, "What the backend adds").
sw.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isPage = request.mode === 'navigate' && url.origin === sw.location.origin;
  if (!isPage && !FILES.has(url.origin + url.pathname)) return;
  event.respondWith(
    // The files are the same for every caller, so a `Vary` header of the host
    // (static hosts add `Vary: Origin`) must not hide them.
    caches.match(request, { ignoreVary: true, ignoreSearch: request.mode === 'navigate' }).then(
      (cached) =>
        cached ??
        fetch(request).catch(async () => {
          const shell =
            request.mode === 'navigate'
              ? await caches.match('./', { ignoreVary: true })
              : undefined;
          return shell ?? Response.error();
        }),
    ),
  );
});

async function show(data: unknown): Promise<void> {
  const payload = parsePush(data);
  const { title, options } = notificationFor(payload);
  await sw.registration.showNotification(title, options);
  if ('setAppBadge' in sw.navigator) {
    await (
      payload.unseenPassed > 0
        ? sw.navigator.setAppBadge(payload.unseenPassed)
        : sw.navigator.clearAppBadge()
    ).catch(() => undefined);
  }
}

sw.addEventListener('push', (event) => {
  let data: unknown;
  try {
    data = event.data?.json();
  } catch {
    data = undefined;
  }
  event.waitUntil(show(data));
});

sw.addEventListener('message', (event) => {
  const message = event.data as WorkerMessage | undefined;
  if (message?.type === 'demo-push') event.waitUntil(show(message.payload));
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { hash } = (event.notification.data ?? { hash: '' }) as NotificationData;
  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
      const client = clients[0];
      if (client) {
        client.postMessage({ type: 'open', hash } satisfies WorkerMessage);
        await client.focus();
        return;
      }
      await sw.clients.openWindow(`${sw.registration.scope}${hash}`);
    }),
  );
});
