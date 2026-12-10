/**
 * The email normaliser: an envelope from the relay's mail source becomes the
 * common message record (design 5.4). `From` is split into name and
 * address; the text comes from the `text/plain` part, or from the HTML part
 * with tags stripped.
 *
 * `readEmail` does the reading and is what the notification-email parsers
 * of step 8 build on; `normaliseEmail` is the normaliser registered for the
 * `email` source.
 */
import type { NormalisedMessage } from '../message.js';
import type { Normaliser } from '../normalise.js';
import { parseAddressList, type EmailAddress } from './address.js';
import { decodeCharset, decodeTransferEncoding } from './bytes.js';
import { decodeEncodedWords, parseHeaders, type Headers } from './headers.js';
import { htmlToText, tidyText } from './html.js';
import type { EmailRaw, EmailRawPart } from './raw.js';

/** Appended to a text whose part was cut by the relay. */
export const TRUNCATION_MARK = '[…]';

/** What a decoder puts where bytes are not a character: U+FFFD. */
const REPLACEMENT_CHARACTER = 0xfffd;

/** A message id longer than this is not used as the message's id. */
const MESSAGE_ID_LENGTH = 200;

export interface ReadEmail {
  headers: Headers;
  /** The first address of `From`, or of `Sender` when `From` has none. */
  from: EmailAddress | undefined;
  /** The subject, decoded, on one line; empty when there is none. */
  subject: string;
  /** `Message-ID` without its angle brackets. */
  messageId: string | undefined;
  /** The `text/plain` part as text; undefined when the mail has none. */
  plain: string | undefined;
  /** The `text/html` part as HTML source; undefined when the mail has none. */
  html: string | undefined;
  /** What a person reads: the plain part, or else the HTML without tags. */
  text: string;
  /** Whether the relay cut the part `text` was made from. */
  truncated: boolean;
}

export type ReadEmailResult = { ok: true; email: ReadEmail } | { ok: false; problem: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRawPart(value: unknown): value is EmailRawPart {
  return isRecord(value) && typeof value['type'] === 'string' && typeof value['body'] === 'string';
}

/**
 * Joins the lines of `format=flowed` text (RFC 3676): a line ending in a
 * space goes on in the next line of the same quote depth.
 */
function unflow(text: string, delSp: boolean): string {
  const out: string[] = [];
  let open: { depth: number; text: string } | undefined;
  const close = (): void => {
    if (open === undefined) return;
    out.push((open.depth > 0 ? `${'>'.repeat(open.depth)} ` : '') + open.text);
    open = undefined;
  };
  for (const whole of text.split(/\r?\n/)) {
    const depth = /^>*/.exec(whole)?.[0].length ?? 0;
    let line = whole.slice(depth);
    if (line.startsWith(' ')) line = line.slice(1);
    const flowed = line.endsWith(' ') && line !== '-- ';
    const content = flowed && delSp ? line.slice(0, -1) : line;
    if (open?.depth !== depth) close();
    open = { depth, text: (open?.text ?? '') + content };
    if (!flowed) close();
  }
  close();
  return out.join('\n');
}

function decodePart(part: EmailRawPart): string {
  const parameters = isRecord(part.parameters) ? part.parameters : {};
  const charset = typeof parameters['charset'] === 'string' ? parameters['charset'] : undefined;
  const encoding = typeof part.encoding === 'string' ? part.encoding : undefined;
  let text = decodeCharset(decodeTransferEncoding(part.body, encoding), charset);
  // A cut can end in the middle of a character.
  if (part.truncated === true) {
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === REPLACEMENT_CHARACTER) end -= 1;
    text = text.slice(0, end);
  }
  if (part.type.toLowerCase() === 'text/plain' && parameters['format'] === 'flowed') {
    text = unflow(text, parameters['delsp'] === 'yes');
  }
  return text;
}

/** Reads an email raw payload. Reports what it cannot read instead of throwing. */
export function readEmail(raw: unknown): ReadEmailResult {
  if (!isRecord(raw)) return { ok: false, problem: 'raw is not an object' };
  if (typeof raw['headers'] !== 'string') return { ok: false, problem: 'raw.headers is missing' };
  if (!Array.isArray(raw['parts'])) return { ok: false, problem: 'raw.parts is missing' };
  const parts: unknown[] = raw['parts'];
  if (!parts.every(isRawPart)) {
    return { ok: false, problem: 'raw.parts holds something that is not a part' };
  }

  const headers = parseHeaders(raw['headers']);
  const from = [
    ...parseAddressList(headers.get('from')),
    ...parseAddressList(headers.get('sender')),
  ];
  const messageId = /<([^<>\s]+)>/.exec(headers.get('message-id') ?? '')?.[1];

  const plainPart = parts.find((part) => part.type.toLowerCase() === 'text/plain');
  const htmlPart = parts.find((part) => part.type.toLowerCase() === 'text/html');
  const plain = plainPart === undefined ? undefined : decodePart(plainPart);
  const html = htmlPart === undefined ? undefined : decodePart(htmlPart);

  let text = plain === undefined ? '' : tidyText(plain);
  let source = plainPart;
  if (text === '' && html !== undefined) {
    text = htmlToText(html);
    source = htmlPart;
  }
  const truncated = source?.truncated === true;
  if (truncated) text = text === '' ? TRUNCATION_MARK : `${text} ${TRUNCATION_MARK}`;

  return {
    ok: true,
    email: {
      headers,
      from: from.find((address) => address.address !== '') ?? from[0],
      subject: decodeEncodedWords(headers.get('subject') ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
      messageId,
      plain,
      html,
      text,
      truncated,
    },
  };
}

/** The normaliser for envelopes of source `email`. */
export const normaliseEmail: Normaliser = (envelope) => {
  const read = readEmail(envelope.raw);
  if (!read.ok) return { outcome: 'invalid', problem: read.problem };
  const { email } = read;
  const raw = envelope.raw as Partial<EmailRaw>;

  // Without an address the display name stands in (see `Sender` in message.ts).
  const address = email.from?.address ?? '';
  const name = email.from?.name ?? '';
  const senderId = address || name || 'unknown';
  if (address !== '' && address === envelope.account.trim().toLowerCase()) {
    return { outcome: 'skipped', reason: 'fromOwner' };
  }

  // `Message-ID` is the mail's own id. A mail without a usable one is
  // identified by where it sits in the mailbox, and failing that by its
  // envelope.
  let id = envelope.id;
  if (email.messageId !== undefined && email.messageId.length <= MESSAGE_ID_LENGTH) {
    id = email.messageId;
  } else if (typeof raw.uidValidity === 'string' && typeof raw.uid === 'number') {
    id = `${raw.uidValidity}-${String(raw.uid)}`;
  }

  const message: NormalisedMessage = {
    platform: 'email',
    account: envelope.account,
    id,
    sender: { id: senderId, name: name || address || 'Unknown sender' },
    chat: { type: 'direct', id: senderId },
    kind: 'message',
    text: email.text,
    receivedAt:
      typeof raw.internalDate === 'number' && Number.isFinite(raw.internalDate)
        ? raw.internalDate
        : envelope.receivedAt,
  };
  if (email.subject !== '') message.subject = email.subject;
  const labels: unknown = raw.gmail?.labels;
  if (Array.isArray(labels)) {
    message.labels = labels.filter((label): label is string => typeof label === 'string');
  }
  return { outcome: 'message', message };
};
