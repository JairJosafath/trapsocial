/**
 * The common message record (design 5.4): what every source's raw payload is
 * normalised to, and what the filter engine, the backend and the app share.
 */

/** Seconds since the Unix epoch, as in the relay envelope of design 5.1. */
export type UnixSeconds = number;

export const PLATFORMS = ['whatsapp', 'email', 'instagram', 'linkedin', 'facebook'] as const;

/** The platform a message was written on. */
export type Platform = (typeof PLATFORMS)[number];

/** How each platform is named to the owner, for example in a notification. */
export const PLATFORM_LABELS: Readonly<Record<Platform, string>> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
};

export const CHAT_TYPES = ['direct', 'group'] as const;
export type ChatType = (typeof CHAT_TYPES)[number];

export const MESSAGE_KINDS = ['message', 'call'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export interface Sender {
  /**
   * The platform's identifier of the sender: a phone number in international
   * form (`+15550123456`) on WhatsApp, an address on email, an account name on
   * Instagram. Where a platform gives no stable identifier (notification
   * emails from LinkedIn and Facebook) it is the display name.
   */
  id: string;
  /** The display name; the id when the platform gives no name. */
  name: string;
}

export interface Chat {
  type: ChatType;
  /** The platform's chat id; for a direct chat, the sender's id. */
  id: string;
  name?: string;
}

/** The filter engine's decision about one message. */
export interface Verdict {
  /** Whether the message notifies and is listed under "Passed". */
  pass: boolean;
  /** Why, in words the app shows as they are: `person: Mom`, `no match`. */
  reason: string;
}

/**
 * What a normaliser produces: the message before the backend has filtered and
 * stored it. The filter engine takes this.
 */
export interface NormalisedMessage {
  platform: Platform;
  /** Which linked account it arrived on, as in the envelope. */
  account: string;
  /** The platform's own message id; unique within platform and account. */
  id: string;
  sender: Sender;
  chat: Chat;
  kind: MessageKind;
  /** Email only. */
  subject?: string;
  /** Text only. Media is a placeholder such as `[photo]` plus its caption. */
  text: string;
  /** Gmail accounts only. */
  labels?: string[];
  receivedAt: UnixSeconds;
  /** Opens the chat in the original app. */
  openLink?: string;
}

/** The message as the backend stores it (design 5.4). */
export interface Message extends NormalisedMessage {
  verdict: Verdict;
  seen: boolean;
}
