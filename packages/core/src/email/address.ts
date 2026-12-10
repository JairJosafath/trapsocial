/**
 * Address headers such as `From` (RFC 5322 3.4), read the way mail really
 * looks rather than the way the grammar says: display names with commas in
 * quotes, comments in parentheses, encoded words, groups, and addresses
 * without angle brackets.
 */
import { decodeEncodedWords } from './headers.js';

export interface EmailAddress {
  /** The display name, decoded; empty when the header gives none. */
  name: string;
  /** The address in lower case; empty when the header gives none. */
  address: string;
}

interface Pieces {
  phrase: string;
  comment: string;
  angle: string | undefined;
}

function tidy(text: string): string {
  return decodeEncodedWords(text).replace(/\s+/g, ' ').trim();
}

function finish(pieces: Pieces): EmailAddress | undefined {
  let phrase = pieces.phrase.trim();
  let address: string;
  if (pieces.angle !== undefined) {
    // An obsolete route (`<@relay.example:user@example.com>`) ends at the colon.
    address = pieces.angle.replace(/^.*:/, '');
  } else {
    // No angle brackets: the address is the word with an `@` in it.
    const words = phrase.split(/\s+/);
    const index = words.findLastIndex((word) => /^[^@\s]+@[^@\s]+$/.test(word));
    address = index < 0 ? '' : (words[index] ?? '');
    if (index >= 0) words.splice(index, 1);
    phrase = words.join(' ');
  }
  address = address.replace(/\s+/g, '').toLowerCase();
  const name = tidy(phrase) || tidy(pieces.comment);
  if (address === '' && name === '') return undefined;
  return { name, address };
}

/**
 * Every address in an address header, in order. Group names
 * (`Friends: a@example.com, b@example.com;`) are dropped, their members kept.
 */
export function parseAddressList(header: string | undefined): EmailAddress[] {
  const text = header ?? '';
  const result: EmailAddress[] = [];
  let pieces: Pieces = { phrase: '', comment: '', angle: undefined };
  const end = (): void => {
    const address = finish(pieces);
    if (address !== undefined) result.push(address);
    pieces = { phrase: '', comment: '', angle: undefined };
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (char === '"') {
      // A quoted string: everything up to the closing quote, `\` escapes.
      i += 1;
      for (; i < text.length && text.charAt(i) !== '"'; i += 1) {
        if (text.charAt(i) === '\\' && i + 1 < text.length) i += 1;
        pieces.phrase += text.charAt(i);
      }
    } else if (char === '(') {
      // A comment; comments nest.
      let depth = 1;
      let comment = '';
      for (i += 1; i < text.length && depth > 0; i += 1) {
        const inner = text.charAt(i);
        if (inner === '\\' && i + 1 < text.length) {
          i += 1;
          comment += text.charAt(i);
        } else if (inner === '(') {
          depth += 1;
          comment += inner;
        } else if (inner === ')') {
          depth -= 1;
          if (depth > 0) comment += inner;
        } else {
          comment += inner;
        }
      }
      i -= 1;
      pieces.comment ||= comment;
      pieces.phrase += ' ';
    } else if (char === '<') {
      const close = text.indexOf('>', i + 1);
      const stop = close < 0 ? text.length : close;
      pieces.angle ??= text.slice(i + 1, stop);
      i = stop;
    } else if (char === ',' || char === ';') {
      end();
    } else if (char === ':' && pieces.angle === undefined) {
      // What came before was a group's name.
      pieces = { phrase: '', comment: '', angle: undefined };
    } else {
      pieces.phrase += char;
    }
  }
  end();
  return result;
}
