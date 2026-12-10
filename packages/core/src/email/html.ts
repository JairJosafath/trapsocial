/**
 * HTML mail as plain text: tags stripped, entities decoded, the invisible
 * parts (style sheets, scripts, the head) left out, and line breaks where a
 * reader would see them. One pass over the input, so a large or broken
 * document cannot make it slow.
 */

/** Elements whose content is never shown. */
const HIDDEN = new Set(['head', 'style', 'script', 'title', 'template', 'noscript', 'svg']);

/** Elements that start on a new line and end with one. */
const BLOCKS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'center',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tr',
  'ul',
]);

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '',
  zwj: '',
  shy: '',
  lrm: '',
  rlm: '',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  deg: '°',
  times: '×',
  rarr: '→',
  larr: '←',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  euml: 'ë',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  auml: 'ä',
  aring: 'å',
  atilde: 'ã',
  ccedil: 'ç',
  iacute: 'í',
  igrave: 'ì',
  icirc: 'î',
  iuml: 'ï',
  ntilde: 'ñ',
  oacute: 'ó',
  ograve: 'ò',
  ocirc: 'ô',
  ouml: 'ö',
  otilde: 'õ',
  oslash: 'ø',
  uacute: 'ú',
  ugrave: 'ù',
  ucirc: 'û',
  uuml: 'ü',
  szlig: 'ß',
  Eacute: 'É',
  Aring: 'Å',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  Oslash: 'Ø',
  Ccedil: 'Ç',
  Ntilde: 'Ñ',
};

const ENTITY = /&(#[xX][0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,15});/g;

/** Decodes character references: `&amp;`, `&#233;`, `&#xE9;`. Unknown names stay. */
export function decodeEntities(text: string): string {
  return text.replace(ENTITY, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body.charAt(1).toLowerCase() === 'x';
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      if (code >= 0xd800 && code <= 0xdfff) return whole;
      return String.fromCodePoint(code);
    }
    return ENTITIES[body] ?? whole;
  });
}

/** Where the tag starting at `start` (a `<`) ends: the index after its `>`. */
function tagEnd(html: string, start: number): number {
  let quote = '';
  for (let i = start + 1; i < html.length; i += 1) {
    const char = html.charAt(i);
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return i + 1;
    }
  }
  return html.length;
}

/**
 * Space that is not a line break, and characters that show nothing: zero
 * width marks and the soft hyphen, which mailings use to pad their preview
 * line.
 */
const INLINE_SPACE = /[ \t\f\v\u00a0\u2000-\u200a\u202f\u205f\u3000]+/g;
const INVISIBLE = /\u00ad|\u034f|[\u200b-\u200f]|\u2060|\ufeff/g;

/** Tidies text for reading: single spaces, at most one empty line in a row. */
export function tidyText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(INLINE_SPACE, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Where the text of `out` ends: the index after its last character that is not space. */
function textEnd(out: string): number {
  let end = out.length;
  while (end > 0 && (out.charAt(end - 1) === ' ' || out.charAt(end - 1) === '\n')) end -= 1;
  return end;
}

/** Line breaks in HTML source are spaces to a browser. */
function sourceText(segment: string): string {
  return segment.replace(/\s+/g, ' ');
}

/** The text a reader of this HTML would see. */
export function htmlToText(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    if (open < 0) {
      out += sourceText(html.slice(i));
      break;
    }
    out += sourceText(html.slice(i, open));

    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4);
      i = close < 0 ? html.length : close + 3;
      continue;
    }
    const name = /^<\/?([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(open, open + 40))?.[1];
    if (name === undefined) {
      if (/^<[!?]/.test(html.slice(open, open + 2))) {
        // A doctype, a processing instruction or a conditional comment.
        i = tagEnd(html, open);
      } else {
        // A `<` that is not a tag, as in "a < b".
        out += '<';
        i = open + 1;
      }
      continue;
    }

    const tag = name.toLowerCase();
    const closing = html.charAt(open + 1) === '/';
    i = tagEnd(html, open);
    if (!closing && HIDDEN.has(tag)) {
      const end = new RegExp(`</${tag}`, 'gi');
      end.lastIndex = i;
      const close = end.exec(html);
      i = close === null ? html.length : tagEnd(html, close.index);
    } else if (tag === 'br') {
      out += '\n';
    } else if (tag === 'td' || tag === 'th') {
      out += ' ';
    } else if (tag === 'p' || /^h[1-6]$/.test(tag)) {
      out = `${out.slice(0, textEnd(out))}\n\n`;
    } else if (BLOCKS.has(tag)) {
      // One line break however many blocks start or end here.
      if (!out.slice(textEnd(out)).includes('\n')) out += '\n';
    }
  }
  return tidyText(decodeEntities(out));
}
