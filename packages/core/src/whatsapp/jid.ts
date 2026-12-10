/**
 * WhatsApp addresses ("JIDs") as Baileys writes them:
 * `<user>[_<agent>][:<device>]@<server>`.
 */

export interface Jid {
  /** The part before the server, without agent and device. */
  user: string;
  server: string;
}

/** Servers whose user part is a phone number. */
const PHONE_SERVERS: ReadonlySet<string> = new Set(['s.whatsapp.net', 'c.us', 'hosted']);
/** Servers whose user part is a hidden id ("LID"): it stands for a person, and is no number. */
const HIDDEN_SERVERS: ReadonlySet<string> = new Set(['lid', 'hosted.lid']);

export function parseJid(value: unknown): Jid | undefined {
  if (typeof value !== 'string') return undefined;
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return undefined;
  const user = (value.slice(0, at).split(':')[0] ?? '').split('_')[0] ?? '';
  if (user === '') return undefined;
  return { user, server: value.slice(at + 1).toLowerCase() };
}

export function isGroupJid(jid: Jid): boolean {
  return jid.server === 'g.us';
}

export function isHiddenJid(jid: Jid): boolean {
  return HIDDEN_SERVERS.has(jid.server);
}

/** The phone number of an address in international form, `+15550123456`. */
export function phoneOfJid(jid: Jid | undefined): string | undefined {
  if (jid === undefined || !PHONE_SERVERS.has(jid.server)) return undefined;
  return /^\d{4,20}$/.test(jid.user) ? `+${jid.user}` : undefined;
}

/**
 * The id of a person for the message record: the phone number of the first
 * address that carries one; otherwise the first address as it is, without
 * device (a hidden id stays `<id>@lid`).
 */
export function personId(...candidates: unknown[]): string | undefined {
  const jids = candidates.map(parseJid).filter((jid) => jid !== undefined);
  for (const jid of jids) {
    const phone = phoneOfJid(jid);
    if (phone !== undefined) return phone;
  }
  const first = jids[0];
  return first === undefined ? undefined : `${first.user}@${first.server}`;
}
