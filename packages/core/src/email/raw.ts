/**
 * The email raw payload: what the relay's mail source puts in an envelope's
 * `raw` (design 5.1: "an email's headers and text parts"). It is what the
 * mail server delivered, untouched; nothing in it is decoded or interpreted.
 * `docs/api.md` describes it in words.
 */
import type { UnixSeconds } from '../message.js';
import type { ByteString } from './bytes.js';
import { parseMime, selectTextParts, type MimeNode } from './mime.js';

/** One text part of a mail, as fetched. */
export interface EmailRawPart {
  /** The IMAP part number: `1`, `1.2`. */
  part: string;
  /** `text/plain` or `text/html`. */
  type: string;
  /** The parameters of the part's `Content-Type`: `charset`, `format`. */
  parameters?: Record<string, string>;
  /** The part's `Content-Transfer-Encoding`: `base64`, `quoted-printable`, … */
  encoding?: string;
  /** The size of the whole part on the server, in bytes. */
  size?: number;
  /** The part's bytes, still transfer-encoded. */
  body: ByteString;
  /** Set when `body` is only the beginning of the part. */
  truncated?: boolean;
}

export interface EmailRaw {
  /** Where the relay found it. Always `INBOX`. */
  mailbox?: string;
  /** The mailbox's IMAP `UIDVALIDITY`, a number as a string. */
  uidValidity?: string;
  /** The message's IMAP UID in that mailbox. */
  uid?: number;
  /** When the mail server received the message (IMAP `INTERNALDATE`). */
  internalDate?: UnixSeconds;
  /** The size of the whole message on the server, attachments included. */
  size?: number;
  /** The message's header block (RFC 5322), as bytes. */
  headers: ByteString;
  /** Set when `headers` is only the beginning of the header block. */
  headersTruncated?: boolean;
  /** The text parts: at most one `text/plain` and one `text/html`. */
  parts: EmailRawPart[];
  /** Gmail accounts only: what Gmail's IMAP extension reports. */
  gmail?: {
    /** `X-GM-LABELS`, as IMAP gives them: `\Important`, `Receipts`. */
    labels: string[];
    /** `X-GM-MSGID`. */
    msgId?: string;
    /** `X-GM-THRID`. */
    threadId?: string;
  };
}

function rawPart(node: MimeNode & { part: string }): EmailRawPart {
  const part: EmailRawPart = { part: node.part, type: node.type, body: node.body };
  if (Object.keys(node.parameters).length > 0) part.parameters = node.parameters;
  if (node.encoding !== undefined) part.encoding = node.encoding;
  part.size = node.size;
  return part;
}

/**
 * Builds the raw payload from a whole message (RFC 5322 with MIME), picking
 * the same parts the relay fetches. For tests and for sample mails saved as
 * files. `source` is a byte string: a message with characters outside ASCII
 * goes through `utf8ByteString` (or the bytes of its file) first.
 */
export function emailRawFromRfc822(
  source: ByteString,
  extra: Partial<Omit<EmailRaw, 'headers' | 'parts'>> = {},
): EmailRaw {
  const root = parseMime(source);
  const { plain, html } = selectTextParts(root);
  const parts: EmailRawPart[] = [];
  if (plain !== undefined) parts.push(rawPart(plain));
  if (html !== undefined) parts.push(rawPart(html));
  return { ...extra, headers: root.headers, parts };
}
