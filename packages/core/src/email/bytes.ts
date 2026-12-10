/**
 * Bytes of a mail as they travel in the email raw payload, and how they are
 * turned into text.
 *
 * A mail is bytes, not text: one message can hold parts in different
 * character sets, and JSON cannot carry bytes. So every piece of a mail in
 * the raw payload is a "byte string": a JavaScript string with one character
 * per byte (code points 0 to 255). Most mail is 7-bit ASCII and reads as it
 * is. The functions here turn byte strings back into bytes and decode them
 * (RFC 2045 transfer encodings, then the character set).
 */

/** A string with one character per byte, each between 0 and 255. */
export type ByteString = string;

/** The bytes of a byte string. Characters above 255 lose their high bits. */
export function bytesOf(value: ByteString): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
  return bytes;
}

/** The byte string of some bytes. */
export function byteString(bytes: Uint8Array): ByteString {
  let out = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

/** The byte string of a text encoded as UTF-8. */
export function utf8ByteString(text: string): ByteString {
  return byteString(new TextEncoder().encode(text));
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_VALUES = new Map<string, number>();
for (let index = 0; index < BASE64.length; index += 1)
  BASE64_VALUES.set(BASE64.charAt(index), index);

/**
 * Decodes base64 (RFC 2045 6.8). Everything that is not in the alphabet is
 * skipped, as the RFC asks, and input that stops in the middle of a group (a
 * body that was cut) gives the bytes that are complete.
 */
export function decodeBase64(value: string): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of value) {
    if (char === '=') break;
    const digit = BASE64_VALUES.get(char);
    if (digit === undefined) continue;
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

const HEX = /^[0-9A-Fa-f]{2}$/;

/**
 * Decodes quoted-printable (RFC 2045 6.7): `=XX` is a byte, `=` at the end
 * of a line joins it with the next, spaces before a line end are dropped.
 * What is not valid is kept as it is.
 */
export function decodeQuotedPrintable(value: ByteString): Uint8Array {
  const out: number[] = [];
  const text = value.replace(/[ \t]+(\r?\n|$)/g, '$1');
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (char !== '=') {
      out.push(text.charCodeAt(i) & 0xff);
      continue;
    }
    const pair = text.slice(i + 1, i + 3);
    if (HEX.test(pair)) {
      out.push(Number.parseInt(pair, 16));
      i += 2;
    } else if (pair.startsWith('\r\n')) {
      i += 2;
    } else if (pair.startsWith('\n')) {
      i += 1;
    } else if (i + 1 >= text.length) {
      // A soft line break, or an escape that was cut off: nothing to add.
    } else {
      out.push(0x3d);
    }
  }
  return Uint8Array.from(out);
}

/** Removes a Content-Transfer-Encoding. Unknown encodings are taken as they are. */
export function decodeTransferEncoding(body: ByteString, encoding: string | undefined): Uint8Array {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'base64':
      return decodeBase64(body);
    case 'quoted-printable':
      return decodeQuotedPrintable(body);
    default:
      return bytesOf(body);
  }
}

function decoderFor(charset: string, fatal: boolean): InstanceType<typeof TextDecoder> | undefined {
  try {
    return new TextDecoder(charset, { fatal });
  } catch {
    // Not a character set this runtime knows.
    return undefined;
  }
}

/**
 * Turns bytes into text. The named character set is used when the runtime
 * knows it. Without a usable name the bytes are read as UTF-8 when they are
 * valid UTF-8 and as Windows-1252 otherwise, which is what mail without a
 * declared character set almost always is.
 */
export function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
  const name = (charset ?? '').trim().toLowerCase();
  // `us-ascii` mail with bytes above 127 is mislabelled; guess instead.
  if (name !== '' && name !== 'us-ascii' && name !== 'ascii') {
    const decoder = decoderFor(name, false);
    if (decoder !== undefined) return decoder.decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
