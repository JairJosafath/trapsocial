/**
 * What a notification for a message says (design 5.7), and the payload the
 * backend pushes to the web app's service worker.
 */
import { PLATFORM_LABELS, type NormalisedMessage } from './message.js';

/** The longest notification body; longer text is cut and ends in `…`. */
export const NOTIFICATION_BODY_LENGTH = 160;

/**
 * The JSON the backend sends through Web Push; the web app's service worker
 * shows it.
 *
 * - `message`: a message that passed. `messageKey` is the message to open.
 * - `alert`: the relay or a connection needs the owner (design 5.6).
 * - `test`: the test push of onboarding.
 */
export interface PushPayload {
  kind: 'message' | 'alert' | 'test';
  title: string;
  body: string;
  /** With `kind: 'message'`: the key of the message a tap opens. */
  messageKey?: string;
  /** Passed messages not yet seen: the number for the icon badge. */
  unseenPassed: number;
}

function clip(text: string, length: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= length ? flat : `${flat.slice(0, length - 1).trimEnd()}…`;
}

/**
 * The title and body of the notification for a message: sender and platform,
 * then the start of the text. For example `Mom · WhatsApp`, in a group
 * `Mom in Family · WhatsApp`.
 */
export function notificationFor(
  message: Pick<NormalisedMessage, 'platform' | 'sender' | 'chat' | 'kind' | 'subject' | 'text'>,
): { title: string; body: string } {
  const sender = message.sender.name || message.sender.id;
  const where =
    message.chat.type === 'group' && message.chat.name ? ` in ${message.chat.name}` : '';
  const title = `${sender}${where} · ${PLATFORM_LABELS[message.platform]}`;

  if (message.kind === 'call') return { title, body: 'Missed call' };

  const subject = message.subject?.trim();
  const text = subject ? `${subject}: ${message.text}` : message.text;
  return { title, body: clip(text, NOTIFICATION_BODY_LENGTH) };
}
