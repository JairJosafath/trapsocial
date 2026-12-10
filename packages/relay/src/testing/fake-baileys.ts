/**
 * A made-up Baileys socket for tests: the members the relay may use, plus
 * every member that would send something through the owner's account, each
 * of which records that it was called. It is wrapped in a Proxy that records
 * every member that is read, so a test can prove which ones the relay
 * touched. Every number and text here is made up.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '../log.js';
import { adaptSocket, type BaileysSocketPart } from '../sources/whatsapp/baileys.js';
import type { WhatsAppConnector, WhatsAppSocket } from '../sources/whatsapp/socket.js';

/** Members of a Baileys socket that send something to WhatsApp chats or show presence. */
export const SENDING_MEMBERS = [
  'sendMessage',
  'relayMessage',
  'readMessages',
  'sendReceipt',
  'sendReceipts',
  'sendPresenceUpdate',
  'presenceSubscribe',
  'chatModify',
  'rejectCall',
  'sendMessageAck',
  'updateProfileStatus',
  'groupLeave',
  'star',
] as const;

type Listener = (arg: never) => void;

export interface FakeCreds {
  registered?: boolean;
  me?: { id: string; name?: string };
}

export class FakeBaileys {
  readonly listeners = new Map<string, Listener[]>();
  /** Members that were read, through the Proxy. */
  readonly touched = new Set<string>();
  /** Sending members that were called. */
  readonly sent: string[] = [];
  readonly pairingRequests: string[] = [];
  readonly lids = new Map<string, string>();
  groups: Record<string, { id: string; subject: string }> = {};
  ended = false;
  loggedOut = false;
  readonly socket: BaileysSocketPart;

  constructor(readonly creds: FakeCreds) {
    const members: Record<string, unknown> = {
      ev: {
        on: (event: string, listener: Listener) => {
          this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
        },
      },
      authState: { creds: this.creds, keys: {} },
      requestPairingCode: (digits: string) => {
        this.pairingRequests.push(digits);
        this.creds.me = { id: `${digits}@s.whatsapp.net`, name: '~' };
        this.emit('creds.update', {});
        return Promise.resolve('ABCD1234');
      },
      groupFetchAllParticipating: () => Promise.resolve(this.groups),
      signalRepository: {
        lidMapping: {
          getPNForLID: (lid: string) => Promise.resolve(this.lids.get(lid) ?? null),
        },
      },
      logout: () => {
        this.loggedOut = true;
        this.close(401);
        return Promise.resolve();
      },
      end: () => {
        this.close(undefined);
        return Promise.resolve();
      },
    };
    for (const name of SENDING_MEMBERS) {
      members[name] = () => {
        this.sent.push(name);
        return Promise.resolve();
      };
    }
    this.socket = new Proxy(members, {
      get: (target, property) => {
        if (typeof property === 'string') this.touched.add(property);
        return target[property as string];
      },
    }) as unknown as BaileysSocketPart;
  }

  emit(event: string, arg: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (a: unknown) => void)(arg);
  }

  /** The connection closes, as Baileys reports it. */
  close(statusCode: number | undefined): void {
    if (this.ended) return;
    this.ended = true;
    const error =
      statusCode === undefined
        ? undefined
        : Object.assign(new Error('Connection Failure'), { output: { statusCode } });
    this.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error, date: new Date() },
    });
  }
}

/**
 * A connector whose sockets are `FakeBaileys` behind the real adapter. The
 * session "on disk" is `creds.json`, written like Baileys would.
 */
export class FakeBaileysConnector implements WhatsAppConnector {
  readonly sockets: FakeBaileys[] = [];
  readonly dirs: string[] = [];
  /** When set, opening fails this many times. */
  failOpens = 0;
  creds: FakeCreds = {};

  constructor(private readonly log: Logger) {}

  get last(): FakeBaileys {
    const last = this.sockets.at(-1);
    if (last === undefined) throw new Error('no socket was opened');
    return last;
  }

  async open(authDir: string): Promise<WhatsAppSocket> {
    this.dirs.push(authDir);
    if (this.failOpens > 0) {
      this.failOpens -= 1;
      throw new Error('made-up failure');
    }
    // Like Baileys' `useMultiFileAuthState`: the session is what is on disk.
    this.creds = await readCreds(authDir);
    const creds = this.creds;
    const fake = new FakeBaileys(creds);
    this.sockets.push(fake);
    return adaptSocket(fake.socket, () => writeCreds(authDir, creds), this.log);
  }

  /** The owner entered the code: WhatsApp registers the device and asks for a restart. */
  async completePairing(authDir: string, digits: string): Promise<void> {
    this.creds.registered = true;
    this.creds.me = { id: `${digits}:7@s.whatsapp.net`, name: 'Owner' };
    await writeCreds(authDir, this.creds);
    this.last.close(515);
  }
}

async function readCreds(authDir: string): Promise<FakeCreds> {
  try {
    return JSON.parse(await readFile(join(authDir, 'creds.json'), 'utf8')) as FakeCreds;
  } catch {
    // Like Baileys' `initAuthCreds`: a new session is not registered.
    return { registered: false };
  }
}

export async function writeCreds(authDir: string, creds: FakeCreds): Promise<void> {
  await mkdir(authDir, { recursive: true });
  await writeFile(join(authDir, 'creds.json'), JSON.stringify(creds));
}
