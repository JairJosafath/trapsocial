/**
 * The WhatsApp normaliser: an envelope from the relay's WhatsApp source
 * becomes the common message record (design 5.4). The raw payload is a
 * Baileys message object or a Baileys call object (`raw.ts`).
 *
 * - One-to-one or group follows from `key.remoteJid`.
 * - The sender is a phone number, `+15550123456`. A sender that arrives as a
 *   hidden id (`…@lid`) carries its number in the key's `…Alt` field; when no
 *   number is known the hidden id itself is the sender's id.
 * - The text comes from the plain, extended and caption fields; media is a
 *   placeholder such as `[photo]` plus its caption.
 * - A call that comes in is `kind: "call"`.
 */
import type { NormalisedMessage, UnixSeconds } from '../message.js';
import type { Normaliser, NormaliseResult } from '../normalise.js';
import { isGroupJid, parseJid, personId } from './jid.js';
import type { WhatsAppRawCall, WhatsAppRawKey, WhatsAppRawMessage } from './raw.js';

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function field(value: unknown, name: string): unknown {
  return isRecord(value) ? value[name] : undefined;
}

/**
 * Content types that only wrap another message (Baileys'
 * `normalizeMessageContent`): disappearing, view-once, document with caption.
 */
const WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
  'associatedChildMessage',
  'lottieStickerMessage',
  'groupMentionedMessage',
  'botInvokeMessage',
] as const;

/** Content that travels along with a message and says nothing by itself. */
const COMPANIONS: ReadonlySet<string> = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
  'fastRatchetKeySenderKeyDistributionMessage',
]);

/**
 * Content that is no message to store: edits, deletions and other protocol
 * items, reactions, poll votes, pins, the album header whose photos follow
 * one by one, and the note Baileys makes of a group call (the call itself
 * arrives as a call object).
 */
const NOT_MESSAGES: ReadonlySet<string> = new Set([
  'protocolMessage',
  'reactionMessage',
  'encReactionMessage',
  'pollUpdateMessage',
  'keepInChatMessage',
  'pinInChatMessage',
  'encEventResponseMessage',
  'encCommentMessage',
  'commentMessage',
  'secretEncryptedMessage',
  'albumMessage',
  'call',
  'messageHistoryBundle',
  'messageHistoryNotice',
  'stickerSyncRmrMessage',
  'placeholderMessage',
]);

function unwrap(content: Fields): Fields {
  let current = content;
  for (let depth = 0; depth < 5; depth++) {
    let inner: unknown;
    for (const wrapper of WRAPPERS) {
      inner = field(current[wrapper], 'message');
      if (isRecord(inner)) break;
    }
    if (!isRecord(inner)) break;
    current = inner;
  }
  return current;
}

/** `[photo]`, or `[photo] the caption`. */
function placeholder(label: string, ...details: unknown[]): string {
  const detail = details.map(text).find((value) => value !== '');
  return detail === undefined ? `[${label}]` : `[${label}] ${detail}`;
}

/** One content type: its text, or undefined when it holds nothing to show. */
type Reader = (content: unknown) => string | undefined;

const media =
  (label: string): Reader =>
  (content) =>
    placeholder(label, field(content, 'caption'));

const poll: Reader = (content) => placeholder('poll', field(content, 'name'));
const payment: Reader = () => '[payment]';
const said = (value: unknown): string | undefined => text(value) || undefined;

/** The content types that are messages, in the order they are looked for. */
const READERS: readonly (readonly [string, Reader])[] = [
  ['conversation', said],
  ['extendedTextMessage', (content) => said(field(content, 'text'))],
  ['imageMessage', media('photo')],
  [
    'videoMessage',
    (content) =>
      placeholder(
        field(content, 'gifPlayback') === true ? 'GIF' : 'video',
        field(content, 'caption'),
      ),
  ],
  ['ptvMessage', media('video message')],
  ['audioMessage', (content) => (field(content, 'ptt') === true ? '[voice message]' : '[audio]')],
  [
    'documentMessage',
    (content) =>
      placeholder(
        'document',
        field(content, 'caption'),
        field(content, 'fileName'),
        field(content, 'title'),
      ),
  ],
  ['stickerMessage', () => '[sticker]'],
  ['stickerPackMessage', () => '[sticker pack]'],
  ['contactMessage', (content) => placeholder('contact', field(content, 'displayName'))],
  ['contactsArrayMessage', (content) => placeholder('contacts', field(content, 'displayName'))],
  [
    'locationMessage',
    (content) =>
      placeholder(
        'location',
        field(content, 'name'),
        field(content, 'address'),
        field(content, 'comment'),
      ),
  ],
  ['liveLocationMessage', media('live location')],
  ['pollCreationMessage', poll],
  ['pollCreationMessageV2', poll],
  ['pollCreationMessageV3', poll],
  ['pollCreationMessageV5', poll],
  ['eventMessage', (content) => placeholder('event', field(content, 'name'))],
  [
    'groupInviteMessage',
    (content) =>
      placeholder('group invite', field(content, 'caption'), field(content, 'groupName')),
  ],
  ['newsletterAdminInviteMessage', media('channel invite')],
  ['buttonsMessage', (content) => said(field(content, 'contentText'))],
  [
    'listMessage',
    (content) => said(field(content, 'description')) ?? said(field(content, 'title')),
  ],
  [
    'templateMessage',
    (content) =>
      said(field(field(content, 'hydratedTemplate'), 'hydratedContentText')) ??
      said(field(field(content, 'hydratedFourRowTemplate'), 'hydratedContentText')),
  ],
  ['interactiveMessage', (content) => said(field(field(content, 'body'), 'text'))],
  ['buttonsResponseMessage', (content) => said(field(content, 'selectedDisplayText'))],
  ['templateButtonReplyMessage', (content) => said(field(content, 'selectedDisplayText'))],
  ['listResponseMessage', (content) => said(field(content, 'title'))],
  [
    'productMessage',
    (content) => placeholder('product', field(field(content, 'product'), 'title')),
  ],
  ['orderMessage', (content) => placeholder('order', field(content, 'orderTitle'))],
  ['requestPaymentMessage', payment],
  ['sendPaymentMessage', payment],
  ['paymentInviteMessage', payment],
];

/** What stands for content this normaliser has no name for. */
export const UNKNOWN_CONTENT = '[message]';
export const VIEW_ONCE = '[view-once message]';

/** The text of a message's content; undefined when it is nothing to store. */
function textOf(content: Fields, viewOnce: boolean): string | undefined {
  for (const [type, read] of READERS) {
    const value = content[type];
    if (value === undefined || value === null) continue;
    const found = read(value);
    if (found !== undefined) return found;
  }
  const others = Object.keys(content).filter(
    (type) => content[type] !== undefined && content[type] !== null && !COMPANIONS.has(type),
  );
  if (others.some((type) => NOT_MESSAGES.has(type))) return undefined;
  // A view-once photo is not delivered to linked devices: its content is empty.
  if (viewOnce) return VIEW_ONCE;
  // Something a person sent that has no name here yet: better a placeholder
  // than a message that goes missing.
  return others.length > 0 ? UNKNOWN_CONTENT : undefined;
}

/** Seconds from a number, a numeric string or a protobuf `Long` written as JSON. */
function seconds(value: unknown): UnixSeconds | undefined {
  let number: number | undefined;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^\d+$/.test(value)) number = Number(value);
  else if (isRecord(value) && typeof value['low'] === 'number') {
    const high = typeof value['high'] === 'number' ? value['high'] : 0;
    number = high * 2 ** 32 + (value['low'] >>> 0);
  }
  return number !== undefined && Number.isFinite(number) && number > 0
    ? Math.floor(number)
    : undefined;
}

function sameNumber(id: string, account: string): boolean {
  const digits = account.replace(/\D/g, '');
  return id.startsWith('+') && digits !== '' && id.slice(1) === digits;
}

function openLink(senderId: string): string | undefined {
  return senderId.startsWith('+') ? `https://wa.me/${senderId.slice(1)}` : undefined;
}

function normaliseMessage(
  raw: WhatsAppRawMessage & Fields,
  account: string,
  receivedAt: UnixSeconds,
): NormaliseResult {
  const key: WhatsAppRawKey & Fields = isRecord(raw.key) ? raw.key : {};
  const chat = parseJid(key.remoteJid);
  if (chat === undefined) return { outcome: 'invalid', problem: 'key.remoteJid is missing' };
  const id = text(key.id);
  if (id === '') return { outcome: 'invalid', problem: 'key.id is missing' };

  if (key.fromMe === true) return { outcome: 'skipped', reason: 'fromOwner' };
  // Status updates ("stories") and channels are no chats.
  if (chat.server === 'newsletter' || (chat.server === 'broadcast' && chat.user === 'status')) {
    return { outcome: 'skipped', reason: 'notAMessage' };
  }

  const group = isGroupJid(chat);
  // In a group or a broadcast list the sender is the participant.
  const viaParticipant = group || chat.server === 'broadcast';
  const senderId = viaParticipant
    ? personId(key.participantAlt, key.participant)
    : personId(key.remoteJidAlt, key.remoteJid);
  if (senderId === undefined) {
    return { outcome: 'invalid', problem: 'key.participant is missing' };
  }
  if (sameNumber(senderId, account)) return { outcome: 'skipped', reason: 'fromOwner' };

  const content = isRecord(raw.message) ? unwrap(raw.message) : {};
  const body = textOf(content, key.isViewOnce === true);
  // No content at all is a stub: a missed-call note, a group change, a
  // message that could not be decrypted yet.
  if (body === undefined) return { outcome: 'skipped', reason: 'notAMessage' };

  const message: NormalisedMessage = {
    platform: 'whatsapp',
    account,
    id,
    sender: { id: senderId, name: text(raw.pushName) || text(raw.verifiedBizName) || senderId },
    chat: group
      ? { type: 'group', id: `${chat.user}@${chat.server}` }
      : { type: 'direct', id: senderId },
    kind: 'message',
    text: body,
    receivedAt: seconds(raw.messageTimestamp) ?? receivedAt,
  };
  const link = group ? undefined : openLink(senderId);
  if (link !== undefined) message.openLink = link;
  return { outcome: 'message', message };
}

function normaliseCall(
  raw: WhatsAppRawCall & Fields,
  account: string,
  receivedAt: UnixSeconds,
): NormaliseResult {
  const id = text(raw.id);
  if (id === '') return { outcome: 'invalid', problem: 'the call has no id' };
  // One call is many updates; the one that says it comes in is `offer`.
  if (raw.status !== 'offer') return { outcome: 'skipped', reason: 'notAMessage' };

  const senderId = personId(raw.callerPn, raw.from, raw.isGroup === true ? undefined : raw.chatId);
  if (senderId === undefined) return { outcome: 'invalid', problem: 'the call has no caller' };
  if (sameNumber(senderId, account)) return { outcome: 'skipped', reason: 'fromOwner' };

  const groupJid = parseJid(raw.groupJid) ?? parseJid(raw.chatId);
  const group = raw.isGroup === true && groupJid !== undefined && isGroupJid(groupJid);
  const date = typeof raw.date === 'string' ? Date.parse(raw.date) / 1000 : undefined;

  const message: NormalisedMessage = {
    platform: 'whatsapp',
    account,
    id,
    sender: { id: senderId, name: senderId },
    chat: group
      ? { type: 'group', id: `${groupJid.user}@${groupJid.server}` }
      : { type: 'direct', id: senderId },
    kind: 'call',
    text: raw.isVideo === true ? '[video call]' : '[voice call]',
    receivedAt: seconds(date) ?? seconds(raw.date) ?? receivedAt,
  };
  const link = group ? undefined : openLink(senderId);
  if (link !== undefined) message.openLink = link;
  return { outcome: 'message', message };
}

/** The normaliser for envelopes of source `whatsapp`. */
export const normaliseWhatsApp: Normaliser = (envelope) => {
  const raw = envelope.raw;
  if (!isRecord(raw)) return { outcome: 'invalid', problem: 'raw is not an object' };
  if (isRecord(raw['key'])) return normaliseMessage(raw, envelope.account, envelope.receivedAt);
  if (typeof raw['status'] === 'string' && ('from' in raw || 'chatId' in raw)) {
    return normaliseCall(raw, envelope.account, envelope.receivedAt);
  }
  return { outcome: 'invalid', problem: 'raw is neither a message nor a call' };
};
