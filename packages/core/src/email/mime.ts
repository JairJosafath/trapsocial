/**
 * The MIME structure of a mail (RFC 2045, RFC 2046): which parts it has,
 * and which of them are the text a person reads.
 *
 * The relay asks the mail server for this structure (IMAP `BODYSTRUCTURE`)
 * and fetches only the parts `selectTextParts` picks, so attachments never
 * leave the server. `parseMime` builds the same structure from a whole
 * message, for tests and for sample mails saved as files.
 */
import type { ByteString } from './bytes.js';
import { parseHeaders, parseStructuredValue } from './headers.js';

/**
 * One node of a message's structure, as an IMAP server describes it. The
 * optional fields allow `undefined` so that an IMAP library's own structure
 * objects fit as they are.
 */
export interface StructureNode {
  /**
   * The IMAP part number (`1`, `1.2`), with which the part is fetched. A
   * multipart at the top has none.
   */
  part?: string | undefined;
  /** The media type in lower case: `text/plain`, `multipart/alternative`. */
  type: string;
  /** The parameters of `Content-Type`, such as `charset`. */
  parameters?: Record<string, string> | undefined;
  /** The `Content-Transfer-Encoding`. */
  encoding?: string | undefined;
  /** The size of the part's body in bytes, still transfer-encoded. */
  size?: number | undefined;
  /** `inline` or `attachment`, from `Content-Disposition`. */
  disposition?: string | undefined;
  childNodes?: StructureNode[] | undefined;
}

/** A node of a parsed message: its structure plus its bytes. */
export interface MimeNode extends StructureNode {
  /** This part's own header block, with the empty line that ends it. */
  headers: ByteString;
  /** This part's body, still transfer-encoded. */
  body: ByteString;
  size: number;
  parameters: Record<string, string>;
  dispositionParameters?: Record<string, string>;
  childNodes?: MimeNode[];
}

function splitHeaders(source: ByteString): { headers: ByteString; body: ByteString } {
  if (source.startsWith('\r\n')) return { headers: '\r\n', body: source.slice(2) };
  if (source.startsWith('\n')) return { headers: '\n', body: source.slice(1) };
  const match = /\r?\n\r?\n/.exec(source);
  if (match === null) return { headers: source, body: '' };
  const end = match.index + match[0].length;
  return { headers: source.slice(0, end), body: source.slice(end) };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The bodies between the boundary lines of a multipart body (RFC 2046 5.1.1). */
function splitMultipart(body: ByteString, boundary: string): ByteString[] {
  const delimiter = new RegExp(
    `(^|\\r?\\n)--${escapeRegExp(boundary)}(--)?[ \\t]*(?=\\r?\\n|$)`,
    'g',
  );
  const parts: ByteString[] = [];
  let start: number | undefined;
  for (const match of body.matchAll(delimiter)) {
    if (start !== undefined) parts.push(body.slice(start, match.index));
    if (match[2] !== undefined) return parts;
    // The part begins after the line break that ends the boundary line.
    const after = match.index + match[0].length;
    start = after + (body.startsWith('\r\n', after) ? 2 : body.startsWith('\n', after) ? 1 : 0);
  }
  // No closing boundary (a message that was cut): the rest is the last part.
  if (start !== undefined) parts.push(body.slice(start));
  return parts;
}

function parseNode(source: ByteString, part: string | undefined, top: boolean): MimeNode {
  const { headers: headerBlock, body } = splitHeaders(source);
  const headers = parseHeaders(headerBlock);
  const contentType = parseStructuredValue(headers.get('content-type'));
  const type = contentType.value.includes('/') ? contentType.value : 'text/plain';
  const node: MimeNode = {
    type,
    parameters: contentType.parameters,
    headers: headerBlock,
    body,
    size: body.length,
  };
  const encoding = headers.get('content-transfer-encoding')?.trim().toLowerCase();
  if (encoding !== undefined && encoding !== '') node.encoding = encoding;
  const dispositionHeader = headers.get('content-disposition');
  if (dispositionHeader !== undefined) {
    const disposition = parseStructuredValue(dispositionHeader);
    node.disposition = disposition.value;
    node.dispositionParameters = disposition.parameters;
  }

  const boundary = contentType.parameters['boundary'];
  if (type.startsWith('multipart/') && boundary !== undefined && boundary !== '') {
    if (part !== undefined) node.part = part;
    node.childNodes = splitMultipart(body, boundary).map((child, index) =>
      parseNode(
        child,
        part === undefined ? String(index + 1) : `${part}.${String(index + 1)}`,
        false,
      ),
    );
  } else {
    // A message that is one part is part 1 (RFC 3501 6.4.5).
    node.part = top ? '1' : part;
  }
  return node;
}

/**
 * Parses a whole message (RFC 5322 with MIME) into its structure, numbering
 * the parts as IMAP does. Messages inside messages (`message/rfc822`) are
 * not opened.
 */
export function parseMime(source: ByteString): MimeNode {
  return parseNode(source, undefined, true);
}

/** Every node of a structure, parents before children, in document order. */
export function* walkStructure<T extends StructureNode>(root: T): Generator<T> {
  yield root;
  for (const child of root.childNodes ?? []) yield* walkStructure(child as T);
}

export interface TextParts<T extends StructureNode> {
  plain?: T & { part: string };
  html?: T & { part: string };
}

/**
 * Picks the parts a person reads: the first `text/plain` and the first
 * `text/html` that are not attachments. Everything else (images, files,
 * calendar invitations, forwarded messages) is left alone.
 */
export function selectTextParts<T extends StructureNode>(root: T): TextParts<T> {
  const result: TextParts<T> = {};
  for (const node of walkStructure(root)) {
    if (node.childNodes !== undefined && node.childNodes.length > 0) continue;
    if (node.disposition?.toLowerCase() === 'attachment') continue;
    const type = node.type.toLowerCase();
    // A message that is one part may come without a number: it is part 1.
    const part = node.part ?? (node === root ? '1' : undefined);
    if (part === undefined) continue;
    if (type === 'text/plain') result.plain ??= { ...node, part };
    else if (type === 'text/html') result.html ??= { ...node, part };
  }
  return result;
}
