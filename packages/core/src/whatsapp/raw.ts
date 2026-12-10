/**
 * The WhatsApp raw payloads: what the relay's WhatsApp source puts in an
 * envelope's `raw`. It is what Baileys delivered, as JSON: a message object
 * of its `messages.upsert` event (`WAMessage`), or a call object of its
 * `call` event (`WACallEvent`). `docs/api.md` describes both in words.
 *
 * The types here name only the fields the normaliser reads, after Baileys'
 * `WAMessage`, `WAMessageKey` and `WACallEvent` types and the `Message`
 * protobuf it is built on (Baileys 7.2). Everything is optional and
 * `unknown`-friendly on purpose: the payload comes off the network and the
 * normaliser checks what it uses.
 */

/** Baileys' `WAMessageKey`. */
export interface WhatsAppRawKey {
  /**
   * The chat: `<number>@s.whatsapp.net` for a person, `<id>@lid` for a
   * person addressed by a hidden id, `<id>@g.us` for a group,
   * `status@broadcast` for status updates, `<id>@newsletter` for a channel.
   */
  remoteJid?: string | null;
  /** The other form of `remoteJid` for a person: the number when that is a hidden id. */
  remoteJidAlt?: string | null;
  fromMe?: boolean | null;
  /** The message's id; unique within the chat. */
  id?: string | null;
  /** The sender inside a group or broadcast. */
  participant?: string | null;
  /** The other form of `participant`: the number when that is a hidden id. */
  participantAlt?: string | null;
  /** `pn` or `lid`: how the sender was addressed. */
  addressingMode?: string | null;
  isViewOnce?: boolean | null;
}

/** Baileys' `WAMessage` (the protobuf `WebMessageInfo` plus the key above). */
export interface WhatsAppRawMessage {
  key?: WhatsAppRawKey | null;
  /** The content: the protobuf `Message`. Absent on a stub. */
  message?: Record<string, unknown> | null;
  /** Seconds since the epoch. */
  messageTimestamp?: unknown;
  /** The sender's display name. */
  pushName?: string | null;
  verifiedBizName?: string | null;
  /** Set on items that are no message: a missed-call note, a group change. */
  messageStubType?: unknown;
  /** Not a chat message: a status post's audience. */
  statusKind?: string | null;
  broadcast?: boolean | null;
}

/** Baileys' `WACallEvent`. */
export interface WhatsAppRawCall {
  /** The chat the call belongs to. */
  chatId?: string | null;
  /** The caller; can be a hidden id. */
  from?: string | null;
  /** The caller's number, when `from` is a hidden id and the number is known. */
  callerPn?: string | null;
  isGroup?: boolean | null;
  groupJid?: string | null;
  /** The call's id; the same on every update of one call. */
  id?: string | null;
  /** A `Date` in Baileys; as JSON an ISO 8601 string. */
  date?: unknown;
  isVideo?: boolean | null;
  /** `offer` when the call comes in; then `ringing`, `accept`, `reject`, `timeout`, `terminate`, … */
  status?: string | null;
  /** Whether the call came in while the relay was not connected. */
  offline?: boolean | null;
}

export type WhatsAppRaw = WhatsAppRawMessage | WhatsAppRawCall;
