/**
 * An IMAP server in this process, for the mail source's tests. It speaks
 * the part of IMAP4rev1 (RFC 3501) a client needs to follow one inbox:
 * LOGIN, EXAMINE/SELECT, UID SEARCH, UID FETCH with `BODYSTRUCTURE` and
 * `BODY.PEEK[…]<…>`, IDLE (RFC 2177), NOOP and LOGOUT, plus Gmail's
 * `X-GM-EXT-1` items when asked to play Gmail.
 *
 * It holds whole made-up messages and answers from their real MIME
 * structure. It writes down every command it is given, so a test can prove
 * what the client did and did not ask for. Commands that would change a
 * mailbox are answered and counted in `writes`, never carried out silently.
 *
 * It listens on 127.0.0.1 without TLS. Nothing here is used outside tests.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { parseMime, type ByteString, type MimeNode } from '@socialtrap/core';

export interface FakeImapOptions {
  user: string;
  password: string;
  /** Advertise `X-GM-EXT-1` and answer `X-GM-LABELS`, `X-GM-MSGID`, `X-GM-THRID`. */
  gmail?: boolean;
  /** Advertise IDLE. Default true. */
  idle?: boolean;
  uidValidity?: number;
  /** The UID the first message gets. Default 1. */
  uidNext?: number;
}

export interface FakeMessage {
  uid: number;
  source: Buffer;
  structure: MimeNode;
  internalDate: Date;
  labels: string[];
}

/** Commands that change something on the server. A read-only client sends none. */
const WRITING = new Set([
  'APPEND',
  'COPY',
  'CREATE',
  'DELETE',
  'EXPUNGE',
  'MOVE',
  'RENAME',
  'SELECT',
  'SETACL',
  'SETMETADATA',
  'STORE',
  'SUBSCRIBE',
  'UNSUBSCRIBE',
]);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function quote(text: string): string {
  return `"${text.replace(/([\\"])/g, '\\$1')}"`;
}

function parameterList(parameters: Record<string, string> | undefined): string {
  const entries = Object.entries(parameters ?? {});
  if (entries.length === 0) return 'NIL';
  return `(${entries.map(([key, value]) => `${quote(key.toUpperCase())} ${quote(value)}`).join(' ')})`;
}

/** `BODYSTRUCTURE` of a node (RFC 3501 7.4.2), with the extension fields. */
function bodyStructure(node: MimeNode): string {
  const [type = 'text', subtype = 'plain'] = node.type.split('/');
  const disposition =
    node.disposition === undefined
      ? 'NIL'
      : `(${quote(node.disposition.toUpperCase())} ${parameterList(node.dispositionParameters)})`;
  if (node.childNodes !== undefined) {
    const children = node.childNodes.map(bodyStructure).join('');
    return `(${children} ${quote(subtype.toUpperCase())} ${parameterList(node.parameters)} ${disposition} NIL NIL)`;
  }
  const fields = [
    quote(type.toUpperCase()),
    quote(subtype.toUpperCase()),
    parameterList(node.parameters),
    'NIL',
    'NIL',
    quote((node.encoding ?? '7bit').toUpperCase()),
    String(node.size),
  ];
  if (type === 'text') fields.push(String(node.body.split('\n').length));
  fields.push('NIL', disposition, 'NIL', 'NIL');
  return `(${fields.join(' ')})`;
}

function findPart(node: MimeNode, part: string): MimeNode | undefined {
  if (node.part === part) return node;
  for (const child of node.childNodes ?? []) {
    const found = findPart(child, part);
    if (found !== undefined) return found;
  }
  return undefined;
}

function latin1(text: ByteString): Buffer {
  return Buffer.from(text, 'latin1');
}

/** The bytes of one section of a message (RFC 3501 6.4.5). */
function section(message: FakeMessage, name: string): Buffer | undefined {
  const root = message.structure;
  if (name === '') return message.source;
  if (name === 'HEADER') return latin1(root.headers);
  if (name === 'TEXT') return latin1(root.body);
  const mime = /^([\d.]+)\.MIME$/.exec(name);
  if (mime?.[1] !== undefined) {
    const node = findPart(root, mime[1]);
    return node === undefined ? undefined : latin1(node.headers);
  }
  if (/^[\d.]+$/.test(name)) {
    const node = findPart(root, name);
    return node === undefined ? undefined : latin1(node.body);
  }
  return undefined;
}

/** The items of a FETCH: split at spaces outside brackets and parentheses. */
function fetchItems(text: string): string[] {
  let body = text.trim();
  if (body.startsWith('(') && body.endsWith(')')) body = body.slice(1, -1);
  const items: string[] = [];
  let depth = 0;
  let item = '';
  for (const char of body) {
    if (char === '[' || char === '(') depth += 1;
    if (char === ']' || char === ')') depth -= 1;
    if (char === ' ' && depth === 0) {
      if (item !== '') items.push(item);
      item = '';
    } else {
      item += char;
    }
  }
  if (item !== '') items.push(item);
  return items;
}

class Session {
  readonly #server: FakeImapServer;
  readonly #socket: Socket;
  #buffer: Buffer = Buffer.alloc(0);
  /** A command line still waiting for the rest of its literals. */
  #partial = '';
  #literalBytes = 0;
  #authenticated = false;
  #selected = false;
  #idleTag: string | undefined;
  /** How many messages this session has been told exist. */
  #known = 0;

  constructor(server: FakeImapServer, socket: Socket) {
    this.#server = server;
    this.#socket = socket;
    socket.on('data', (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      this.#read();
    });
    socket.on('error', () => undefined);
    this.#send(`* OK [CAPABILITY ${server.capabilities()}] made-up IMAP server ready`);
  }

  get idling(): boolean {
    return this.#idleTag !== undefined;
  }

  get selected(): boolean {
    return this.#selected;
  }

  destroy(): void {
    this.#socket.destroy();
  }

  #send(line: string): void {
    if (!this.#socket.destroyed) this.#socket.write(`${line}\r\n`);
  }

  #sendRaw(chunks: (string | Buffer)[]): void {
    if (this.#socket.destroyed) return;
    this.#socket.write(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
  }

  /** Tells the client about new messages, as a real server does while idling. */
  announce(): void {
    if (!this.#selected) return;
    const count = this.#server.messages.length;
    if (count === this.#known) return;
    this.#known = count;
    this.#send(`* ${String(count)} EXISTS`);
  }

  #read(): void {
    for (;;) {
      if (this.#literalBytes > 0) {
        if (this.#buffer.length < this.#literalBytes) return;
        const literal = this.#buffer.subarray(0, this.#literalBytes).toString('latin1');
        this.#buffer = this.#buffer.subarray(this.#literalBytes);
        this.#literalBytes = 0;
        this.#partial += quote(literal);
        continue;
      }
      const end = this.#buffer.indexOf('\r\n');
      if (end < 0) return;
      const line = this.#partial + this.#buffer.subarray(0, end).toString('latin1');
      this.#buffer = this.#buffer.subarray(end + 2);
      const literal = /\{(\d+)(\+?)\}$/.exec(line);
      if (literal?.[1] !== undefined) {
        this.#partial = line.slice(0, literal.index);
        this.#literalBytes = Number(literal[1]);
        if (literal[2] === '') this.#send('+ go ahead');
        continue;
      }
      this.#partial = '';
      this.#command(line);
    }
  }

  #command(line: string): void {
    if (this.#idleTag !== undefined) {
      if (line.toUpperCase() === 'DONE') {
        this.#server.commands.push('DONE');
        const tag = this.#idleTag;
        this.#idleTag = undefined;
        this.#send(`${tag} OK IDLE terminated`);
      }
      return;
    }
    const match = /^(\S+) (UID )?(\S+)(?: (.*))?$/i.exec(line);
    if (match?.[1] === undefined || match[3] === undefined) {
      this.#send('* BAD cannot read that');
      return;
    }
    const tag = match[1];
    const uid = match[2] !== undefined;
    const name = match[3].toUpperCase();
    const args = match[4] ?? '';
    // Never keep a password, not even a made-up one.
    this.#server.commands.push(
      name === 'LOGIN' ? 'LOGIN …' : `${uid ? 'UID ' : ''}${name}${args === '' ? '' : ` ${args}`}`,
    );
    if (WRITING.has(name)) this.#server.writes.push(name);

    const ok = (text = `${name} completed`): void => {
      this.announce();
      this.#send(`${tag} OK ${text}`);
    };

    switch (name) {
      case 'CAPABILITY':
        this.#send(`* CAPABILITY ${this.#server.capabilities()}`);
        ok();
        return;
      case 'NOOP':
        ok();
        return;
      case 'ID':
        this.#send('* ID ("name" "made-up")');
        ok();
        return;
      case 'LOGOUT':
        this.#send('* BYE logging out');
        this.#send(`${tag} OK LOGOUT completed`);
        this.#socket.end();
        return;
      case 'LOGIN': {
        const [user, password] = [...args.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((part) =>
          (part[1] ?? part[2] ?? '').replace(/\\(.)/g, '$1'),
        );
        this.#server.loginAttempts += 1;
        if (this.#server.loginRefusal !== undefined) {
          this.#send(`${tag} NO ${this.#server.loginRefusal}`);
        } else if (user === this.#server.user && password === this.#server.password) {
          this.#authenticated = true;
          this.#send(`${tag} OK [CAPABILITY ${this.#server.capabilities()}] logged in`);
        } else {
          this.#send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
        }
        return;
      }
      default:
    }

    if (!this.#authenticated) {
      this.#send(`${tag} BAD ${name} is not possible before login`);
      return;
    }

    switch (name) {
      case 'EXAMINE':
      case 'SELECT': {
        if (!/^"?INBOX"?$/i.test(args.trim())) {
          this.#send(`${tag} NO [NONEXISTENT] no such mailbox`);
          return;
        }
        const server = this.#server;
        this.#selected = true;
        this.#known = server.messages.length;
        this.#send(`* ${String(this.#known)} EXISTS`);
        this.#send('* 0 RECENT');
        this.#send('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)');
        this.#send(`* OK [UIDVALIDITY ${String(server.uidValidity)}] UIDs valid`);
        this.#send(`* OK [UIDNEXT ${String(server.uidNext)}] predicted next UID`);
        this.#send(
          `${tag} OK [${name === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] ${name} completed`,
        );
        return;
      }
      case 'LIST':
      case 'LSUB':
        if (/"?(INBOX|\*|%)"?$/i.test(args.trim())) {
          this.#send(`* ${name} (\\HasNoChildren) "/" "INBOX"`);
        }
        ok();
        return;
      case 'CLOSE':
      case 'UNSELECT':
        this.#selected = false;
        this.#send(`${tag} OK ${name} completed`);
        return;
      case 'IDLE':
        if (!this.#selected || !this.#server.idle) {
          this.#send(`${tag} BAD IDLE is not possible`);
          return;
        }
        this.#idleTag = tag;
        this.#send('+ idling');
        this.announce();
        return;
      case 'SEARCH': {
        if (!this.#selected) break;
        const set = /^UID (\S+)$/i.exec(args.trim())?.[1];
        const found = this.#server.messages.filter(
          (message, index) =>
            /^ALL$/i.test(args.trim()) ||
            (set !== undefined && this.#inSet(set, message.uid, index + 1, true)),
        );
        const numbers = found.map((message) =>
          uid ? message.uid : this.#server.messages.indexOf(message) + 1,
        );
        this.#send(`* SEARCH${numbers.map((number) => ` ${String(number)}`).join('')}`);
        ok();
        return;
      }
      case 'FETCH': {
        if (!this.#selected) break;
        const space = args.indexOf(' ');
        const set = args.slice(0, space);
        const items = fetchItems(args.slice(space + 1));
        if (uid && !items.some((item) => item.toUpperCase() === 'UID')) items.unshift('UID');
        for (const [index, message] of this.#server.messages.entries()) {
          if (!this.#inSet(set, message.uid, index + 1, uid)) continue;
          const answer = this.#fetch(message, items);
          if (answer === undefined) {
            this.#send(`${tag} BAD cannot fetch that`);
            return;
          }
          this.#sendRaw([`* ${String(index + 1)} FETCH (`, ...answer, ')\r\n']);
        }
        ok();
        return;
      }
      default:
    }
    this.#send(`${tag} BAD ${name} is not something this server does`);
  }

  /** Whether a message is in a sequence set (RFC 3501 9, `sequence-set`). */
  #inSet(set: string, uid: number, seq: number, byUid: boolean): boolean {
    const messages = this.#server.messages;
    const last = byUid ? (messages.at(-1)?.uid ?? 0) : messages.length;
    const value = byUid ? uid : seq;
    return set.split(',').some((range) => {
      const [from = '', to = from] = range.split(':');
      const a = from === '*' ? last : Number(from);
      const b = to === '*' ? last : Number(to);
      return value >= Math.min(a, b) && value <= Math.max(a, b);
    });
  }

  #fetch(message: FakeMessage, items: string[]): (string | Buffer)[] | undefined {
    const out: (string | Buffer)[] = [];
    const add = (...chunks: (string | Buffer)[]): void => {
      if (out.length > 0) out.push(' ');
      out.push(...chunks);
    };
    for (const item of items) {
      const upper = item.toUpperCase();
      const body = /^BODY(\.PEEK)?\[([^\]]*)\](?:<(\d+)(?:\.(\d+))?>)?$/i.exec(item);
      if (body !== null) {
        const name = (body[2] ?? '').toUpperCase();
        let bytes = section(message, name);
        if (bytes === undefined) return undefined;
        if (body[1] === undefined) this.#server.writes.push('FETCH BODY[] (sets \\Seen)');
        let origin = '';
        if (body[3] !== undefined) {
          const start = Number(body[3]);
          const end = body[4] === undefined ? bytes.length : start + Number(body[4]);
          bytes = bytes.subarray(start, end);
          origin = `<${String(start)}>`;
        }
        add(`BODY[${name}]${origin} {${String(bytes.length)}}\r\n`, bytes);
      } else if (upper === 'UID') {
        add(`UID ${String(message.uid)}`);
      } else if (upper === 'FLAGS') {
        add('FLAGS ()');
      } else if (upper === 'RFC822.SIZE') {
        add(`RFC822.SIZE ${String(message.source.length)}`);
      } else if (upper === 'INTERNALDATE') {
        const date = message.internalDate;
        const two = (value: number): string => String(value).padStart(2, '0');
        add(
          `INTERNALDATE "${two(date.getUTCDate())}-${MONTHS[date.getUTCMonth()] ?? 'Jan'}-${String(date.getUTCFullYear())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} +0000"`,
        );
      } else if (upper === 'BODYSTRUCTURE') {
        add(`BODYSTRUCTURE ${bodyStructure(message.structure)}`);
      } else if (upper === 'X-GM-LABELS' && this.#server.gmail) {
        // Gmail sends system labels as atoms and the others as strings.
        const labels = message.labels.map((label) =>
          /^\\?[A-Za-z0-9]+$/.test(label) ? label : quote(label),
        );
        add(`X-GM-LABELS (${labels.join(' ')})`);
      } else if (upper === 'X-GM-MSGID' && this.#server.gmail) {
        add(`X-GM-MSGID ${String(1700000000000000000n + BigInt(message.uid))}`);
      } else if (upper === 'X-GM-THRID' && this.#server.gmail) {
        add(`X-GM-THRID ${String(1800000000000000000n + BigInt(message.uid))}`);
      } else if (upper === 'RFC822' || upper === 'RFC822.TEXT' || upper === 'BODY') {
        this.#server.writes.push(`FETCH ${upper}`);
        return undefined;
      } else {
        return undefined;
      }
    }
    return out;
  }
}

export class FakeImapServer {
  readonly host = '127.0.0.1';
  readonly user: string;
  password: string;
  readonly gmail: boolean;
  readonly idle: boolean;
  uidValidity: number;
  uidNext: number;
  messages: FakeMessage[] = [];
  /** Every command received, without its tag; a login is noted without its arguments. */
  readonly commands: string[] = [];
  /** What a client asked for that would change the mailbox. Stays empty for a read-only client. */
  readonly writes: string[] = [];
  loginAttempts = 0;
  /** When set, every login is refused with this text after `NO`. */
  loginRefusal: string | undefined;
  /** When true, new connections are closed before the greeting. */
  refuseConnections = false;
  readonly #server: Server;
  readonly #sessions = new Set<Session>();
  /** Connections accepted so far. */
  accepted = 0;

  private constructor(options: FakeImapOptions, server: Server) {
    this.user = options.user;
    this.password = options.password;
    this.gmail = options.gmail ?? false;
    this.idle = options.idle ?? true;
    this.uidValidity = options.uidValidity ?? 7;
    this.uidNext = options.uidNext ?? 1;
    this.#server = server;
  }

  static async start(options: FakeImapOptions): Promise<FakeImapServer> {
    const net = createServer();
    const server = new FakeImapServer(options, net);
    net.on('connection', (socket) => {
      if (server.refuseConnections) {
        socket.destroy();
        return;
      }
      server.accepted += 1;
      const session = new Session(server, socket);
      server.#sessions.add(session);
      socket.on('close', () => server.#sessions.delete(session));
    });
    await new Promise<void>((resolve) => net.listen(0, '127.0.0.1', resolve));
    return server;
  }

  get port(): number {
    const address = this.#server.address();
    if (address === null || typeof address === 'string') throw new Error('not listening');
    return address.port;
  }

  capabilities(): string {
    return [
      'IMAP4rev1',
      ...(this.idle ? ['IDLE'] : []),
      ...(this.gmail ? ['X-GM-EXT-1'] : []),
    ].join(' ');
  }

  /** Open connections. */
  get connections(): number {
    return this.#sessions.size;
  }

  /** Connections that are in IDLE right now. */
  get idling(): number {
    return [...this.#sessions].filter((session) => session.idling).length;
  }

  /**
   * Delivers a message to the inbox and returns its UID. Clients in IDLE
   * hear of it at once, others with the answer to their next command.
   */
  addMessage(
    source: ByteString,
    options: { labels?: string[]; internalDate?: Date; silent?: boolean } = {},
  ): number {
    const uid = this.uidNext;
    this.uidNext += 1;
    this.messages.push({
      uid,
      source: latin1(source),
      structure: parseMime(source),
      internalDate: options.internalDate ?? new Date('2025-12-09T17:06:40Z'),
      labels: options.labels ?? [],
    });
    if (options.silent !== true) {
      for (const session of this.#sessions) if (session.idling) session.announce();
    }
    return uid;
  }

  /** Cuts every connection, as a network drop does. */
  dropConnections(): void {
    for (const session of this.#sessions) session.destroy();
  }

  async stop(): Promise<void> {
    this.dropConnections();
    await new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
  }
}
