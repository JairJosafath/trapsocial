/** Times and names as the owner reads them. All times are Unix seconds. */
import { PLATFORM_LABELS, notificationFor, type Message, type RelaySource } from '@socialtrap/core';

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** A list's time column: `14:02` today, `Yesterday`, `Mon` this week, else `3 Dec`. */
export function listTime(at: number, now: number, locale?: string): string {
  const date = new Date(at * 1000);
  const today = new Date(now * 1000);
  if (sameDay(date, today)) {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, yesterday)) return 'Yesterday';
  if (now - at < 6 * 86400) return date.toLocaleDateString(locale, { weekday: 'short' });
  return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

/** A full date and time for the message screen. */
export function fullTime(at: number, locale?: string): string {
  return new Date(at * 1000).toLocaleString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function count(n: number, unit: string): string {
  return `${String(n)} ${unit}${n === 1 ? '' : 's'} ago`;
}

/** `just now`, `3 minutes ago`, `2 hours ago`, `5 days ago`. */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, now - at);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return count(Math.floor(seconds / 60), 'minute');
  if (seconds < 86400) return count(Math.floor(seconds / 3600), 'hour');
  return count(Math.floor(seconds / 86400), 'day');
}

/** `Mom · WhatsApp`, in a group `Mom in Family · WhatsApp`: the same words as the notification. */
export function senderLine(
  message: Pick<Message, 'platform' | 'sender' | 'chat' | 'kind' | 'subject' | 'text'>,
): string {
  return notificationFor(message).title;
}

/** What a list shows under the sender: the subject and the start of the text. */
export function previewLine(message: Pick<Message, 'kind' | 'subject' | 'text'>): string {
  if (message.kind === 'call') return 'Missed call';
  const subject = message.subject?.trim();
  const text = message.text.replace(/\s+/g, ' ').trim();
  if (subject && text) return `${subject}: ${text}`;
  return subject ?? text;
}

export function openLabel(platform: Message['platform']): string {
  return platform === 'email' ? 'Open in mail' : `Open in ${PLATFORM_LABELS[platform]}`;
}

const SOURCE_LABELS: Record<RelaySource, string> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  matrix: 'Bridge',
};

export function sourceLabel(source: RelaySource): string {
  return SOURCE_LABELS[source];
}
