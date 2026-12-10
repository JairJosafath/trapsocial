/**
 * What the WhatsApp source asks of a WhatsApp connection. `baileys.ts` builds
 * it on the open-source client Baileys; tests give a fake one.
 *
 * The interface holds no way to send anything: no messages, no read
 * receipts, no presence, no typing. What the source cannot reach, it cannot
 * call. The one thing that talks to WhatsApp on purpose is `logout`, which
 * removes this relay's own linked device when the owner unlinks it.
 */

/** A change of the connection, as Baileys reports it in `connection.update`. */
export interface ConnectionUpdate {
  connection?: 'connecting' | 'open' | 'close';
  /** With `close`: the status code of the error that closed it (Baileys' `DisconnectReason`). */
  statusCode?: number;
  /** With `close`: what closed it, for the log. Holds no message content. */
  reason?: string;
  /**
   * A new pairing QR exists. The source never shows it; it only means that
   * WhatsApp is ready for a device to be registered, so a pairing code can
   * be asked for.
   */
  qr?: boolean;
}

/** `messages.upsert`: `notify` is new, `append` arrived while the relay was away. */
export interface MessageBatch {
  messages: readonly unknown[];
  type: string;
}

export interface WhatsAppGroup {
  id: string;
  name: string;
}

export interface WhatsAppSocket {
  onConnection(listener: (update: ConnectionUpdate) => void): void;
  onMessages(listener: (batch: MessageBatch) => void): void;
  /** Baileys' `call` event: every update of every call. */
  onCalls(listener: (calls: readonly unknown[]) => void): void;
  /** Whether the owner has entered the pairing code: the session is a linked device. */
  isRegistered(): boolean;
  /** The number of the linked account, digits only; undefined before pairing. */
  accountDigits(): string | undefined;
  /** Asks WhatsApp for a pairing code for the number (digits only). */
  requestPairingCode(digits: string): Promise<string>;
  /** The groups the owner is in. */
  listGroups(): Promise<WhatsAppGroup[]>;
  /**
   * The phone number address (`<digits>@s.whatsapp.net`) of a hidden-id
   * address (`<id>@lid`), from what Baileys has stored on the Pi. Asks
   * nothing of WhatsApp.
   */
  phoneNumberOf(lid: string): Promise<string | undefined>;
  /** Removes this linked device from the owner's account. */
  logout(): Promise<void>;
  /** Closes the connection; resolves when the session on disk is written. */
  close(): Promise<void>;
}

export interface WhatsAppConnector {
  /** Opens a connection with the session kept in `authDir` (made when missing). */
  open(authDir: string): Promise<WhatsAppSocket>;
}
