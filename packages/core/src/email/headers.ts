/**
 * Mail header blocks (RFC 5322 2.2), structured header values such as
 * `Content-Type` (RFC 2045 5.1) and encoded words (RFC 2047).
 */
import {
  bytesOf,
  decodeBase64,
  decodeCharset,
  decodeQuotedPrintable,
  type ByteString,
} from './bytes.js';

export interface HeaderField {
  /** The field name in lower case. */
  name: string;
  /** The field body, unfolded, as text; encoded words are still encoded. */
  value: string;
}

/** The fields of one header block, in order. */
export class Headers {
  readonly fields: readonly HeaderField[];

  constructor(fields: readonly HeaderField[]) {
    this.fields = fields;
  }

  /** The first field of this name, or undefined. */
  get(name: string): string | undefined {
    const wanted = name.toLowerCase();
    return this.fields.find((field) => field.name === wanted)?.value;
  }

  /** Every field of this name, in order. */
  all(name: string): string[] {
    const wanted = name.toLowerCase();
    return this.fields.filter((field) => field.name === wanted).map((field) => field.value);
  }
}

/**
 * Header bytes as text. Headers are ASCII by the book; in practice some
 * carry raw UTF-8 (RFC 6532) or a legacy 8-bit character set.
 */
function headerText(block: ByteString): string {
  let eightBit = false;
  for (let i = 0; i < block.length; i += 1) {
    const code = block.charCodeAt(i);
    // A character above 255 means this is text already, not a byte string.
    if (code > 0xff) return block;
    if (code > 0x7f) eightBit = true;
  }
  return eightBit ? decodeCharset(bytesOf(block), undefined) : block;
}

/**
 * Parses a header block: the lines up to the first empty line. Folded lines
 * (continuations starting with a space or tab) are joined. Lines that are
 * not a field are skipped.
 */
export function parseHeaders(block: ByteString): Headers {
  const fields: HeaderField[] = [];
  let current: HeaderField | undefined;
  for (const line of headerText(block).split(/\r?\n/)) {
    if (line === '') break;
    if (/^[ \t]/.test(line)) {
      if (current !== undefined) current.value += line;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) {
      current = undefined;
      continue;
    }
    current = { name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1) };
    fields.push(current);
  }
  for (const field of fields) field.value = field.value.trim();
  return new Headers(fields);
}

/** A header value of the form `value; name=value; name="value"`. */
export interface StructuredValue {
  /** The part before the first `;`, in lower case. */
  value: string;
  /** The parameters, names in lower case. */
  parameters: Record<string, string>;
}

/**
 * Parses `Content-Type`, `Content-Disposition` and the like. Understands
 * quoted values and the continuations and character sets of RFC 2231
 * (`name*0=`, `name*=utf-8''…`).
 */
export function parseStructuredValue(header: string | undefined): StructuredValue {
  const text = header ?? '';
  const pieces: string[] = [];
  let piece = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quoted && char === '\\' && i + 1 < text.length) {
      piece += char + text.charAt(i + 1);
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
      piece += char;
    } else if (char === ';' && !quoted) {
      pieces.push(piece);
      piece = '';
    } else {
      piece += char;
    }
  }
  pieces.push(piece);

  const value = (pieces.shift() ?? '').trim().toLowerCase();
  const plain = new Map<string, string>();
  const extended = new Map<string, { index: number; encoded: boolean; text: string }[]>();
  for (const raw of pieces) {
    const equals = raw.indexOf('=');
    if (equals <= 0) continue;
    const key = raw.slice(0, equals).trim().toLowerCase();
    let content = raw.slice(equals + 1).trim();
    if (content.startsWith('"')) {
      content = content.slice(1, content.endsWith('"') && content.length > 1 ? -1 : undefined);
      content = content.replace(/\\(.)/g, '$1');
    }
    const match = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(key);
    if (match?.[1] === undefined) continue;
    if (match[2] === undefined && match[3] === undefined) {
      if (!plain.has(key)) plain.set(key, content);
      continue;
    }
    const list = extended.get(match[1]) ?? [];
    list.push({ index: Number(match[2] ?? 0), encoded: match[3] !== undefined, text: content });
    extended.set(match[1], list);
  }

  const parameters: Record<string, string> = {};
  for (const [key, content] of plain) parameters[key] = content;
  for (const [key, list] of extended) {
    list.sort((a, b) => a.index - b.index);
    let charset: string | undefined;
    let bytes = '';
    for (const [position, section] of list.entries()) {
      let content = section.text;
      if (section.encoded) {
        if (position === 0) {
          const marks = /^([^']*)'[^']*'(.*)$/.exec(content);
          if (marks !== null) {
            charset = marks[1];
            content = marks[2] ?? '';
          }
        }
        content = content.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        );
      }
      bytes += content;
    }
    parameters[key] = charset === undefined ? bytes : decodeCharset(bytesOf(bytes), charset);
  }
  return { value, parameters };
}

const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

/**
 * Decodes the encoded words of RFC 2047 in a header value:
 * `=?utf-8?B?…?=` and `=?iso-8859-1?Q?…?=`. White space between two encoded
 * words is dropped (RFC 2047 6.2), and neighbouring words in one character
 * set are decoded together, because mailers split multi-byte characters
 * across words although they should not.
 */
export function decodeEncodedWords(value: string): string {
  let out = '';
  let last = 0;
  let pending: { charset: string; bytes: number[] } | undefined;
  const flush = (): void => {
    if (pending === undefined) return;
    out += decodeCharset(Uint8Array.from(pending.bytes), pending.charset);
    pending = undefined;
  };
  for (const match of value.matchAll(ENCODED_WORD)) {
    const between = value.slice(last, match.index);
    if (pending === undefined || between.trim() !== '') {
      flush();
      out += between;
    }
    // A language tag may follow the character set: `utf-8*en` (RFC 2231 5).
    const charset = (match[1] ?? '').replace(/\*.*$/, '').toLowerCase();
    const text = match[3] ?? '';
    const bytes =
      (match[2] ?? '').toLowerCase() === 'b'
        ? decodeBase64(text)
        : decodeQuotedPrintable(text.replaceAll('_', ' '));
    if (pending !== undefined && pending.charset !== charset) flush();
    pending ??= { charset, bytes: [] };
    pending.bytes.push(...bytes);
    last = match.index + match[0].length;
  }
  flush();
  return out + value.slice(last);
}
