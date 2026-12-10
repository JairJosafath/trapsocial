/**
 * What the service worker decides, kept apart from the worker itself so it
 * can be tested: what a push shows (design 5.7) and what a tap opens.
 */
import type { PushPayload } from '@socialtrap/core';

const FALLBACK: PushPayload = {
  kind: 'alert',
  title: 'SocialTrap',
  body: 'Open the app to see what is new.',
  unseenPassed: 0,
};

/**
 * The payload of a push. iOS takes the permission away from a web app whose
 * pushes show nothing, so a push that cannot be read still gets a notification.
 */
export function parsePush(data: unknown): PushPayload {
  if (typeof data !== 'object' || data === null) return FALLBACK;
  const { kind, title, body, messageKey, unseenPassed } = data as Record<string, unknown>;
  if (kind !== 'message' && kind !== 'alert' && kind !== 'test') return FALLBACK;
  if (typeof title !== 'string' || typeof body !== 'string') return FALLBACK;
  return {
    kind,
    title,
    body,
    ...(typeof messageKey === 'string' ? { messageKey } : {}),
    unseenPassed:
      typeof unseenPassed === 'number' && Number.isInteger(unseenPassed) && unseenPassed >= 0
        ? unseenPassed
        : 0,
  };
}

/**
 * Where a tap on the notification goes: the message, the status screen, or
 * the app. The hashes are spelled out here rather than taken from routes.ts so
 * that the built worker is one file without imports, which every iOS version
 * that has Web Push can load; a test keeps the two in step.
 */
export function targetHash(payload: PushPayload): string {
  if (payload.kind === 'message' && payload.messageKey !== undefined) {
    return `#/message/${encodeURIComponent(payload.messageKey)}`;
  }
  if (payload.kind === 'alert') return '#/settings/connections';
  return '#/passed';
}

export interface NotificationData {
  hash: string;
}

export function notificationFor(payload: PushPayload): {
  title: string;
  // `data` is `any` in the DOM types; here it is what a tap needs.
  options: Omit<NotificationOptions, 'data'> & { data: NotificationData };
} {
  return {
    title: payload.title,
    options: {
      body: payload.body,
      // One notification per message; a repeated push replaces instead of stacking.
      tag: payload.kind === 'message' ? `message:${payload.messageKey ?? ''}` : payload.kind,
      icon: 'icons/icon-192.png',
      badge: 'icons/badge-96.png',
      data: { hash: targetHash(payload) },
    },
  };
}

/** Messages between the page and the service worker. */
export type WorkerMessage =
  /** Page → worker, demo mode only: show this as if it had been pushed. */
  | { type: 'demo-push'; payload: PushPayload }
  /** Worker → page: a notification was tapped; go there. */
  | { type: 'open'; hash: string };
