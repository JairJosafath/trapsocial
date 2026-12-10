/**
 * The HTTP contract between relay, backend and web app, as types. The prose,
 * with every endpoint's behaviour, is `docs/api.md`; the two are kept in step.
 *
 * All bodies are JSON. All times are seconds since the Unix epoch.
 */
import type { Envelope, RelaySource } from './envelope.js';
import type { Message, Platform, UnixSeconds } from './message.js';
import type { Group, Person, PersonInput, Rule, RuleInput } from './settings.js';

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/**
 * Every endpoint, as method and path below the API's base URL. `:name` is a
 * path parameter, percent-encoded by the caller.
 */
export const ROUTES = {
  // Sign-in for the single owner. No token needed.
  signIn: 'POST /auth/sign-in',
  // The app. Needs the session token.
  signOut: 'POST /auth/sign-out',
  status: 'GET /app/status',
  listMessages: 'GET /app/messages',
  getMessage: 'GET /app/messages/:key',
  markSeen: 'POST /app/messages/seen',
  listPeople: 'GET /app/people',
  createPerson: 'POST /app/people',
  updatePerson: 'PUT /app/people/:id',
  deletePerson: 'DELETE /app/people/:id',
  listGroups: 'GET /app/groups',
  updateGroup: 'PUT /app/groups/:platform/:id',
  listRules: 'GET /app/rules',
  createRule: 'POST /app/rules',
  updateRule: 'PUT /app/rules/:id',
  deleteRule: 'DELETE /app/rules/:id',
  reorderRules: 'PUT /app/rules/order',
  testRule: 'POST /app/rules/test',
  createCommand: 'POST /app/commands',
  getCommand: 'GET /app/commands/:id',
  createRelayPairing: 'POST /app/relay/pairing',
  getPushKey: 'GET /app/push/key',
  subscribePush: 'PUT /app/push/subscription',
  unsubscribePush: 'POST /app/push/unsubscribe',
  testPush: 'POST /app/push/test',
  // The relay. `pairRelay` needs a pairing code; the rest the relay secret.
  pairRelay: 'POST /relay/pair',
  ingest: 'POST /relay/envelopes',
  heartbeat: 'POST /relay/heartbeat',
  commandResult: 'POST /relay/commands/:id/result',
  relayAccounts: 'GET /relay/accounts',
} as const;

export type RouteName = keyof typeof ROUTES;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const API_ERROR_CODES = [
  'invalid', // 400: the request is not what this contract describes
  'unauthorized', // 401: no token, or one that is unknown or expired
  'notFound', // 404
  'conflict', // 409: the request does not fit the current state
  'tooLarge', // 413
  'rateLimited', // 429
  'internal', // 500
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** The body of every response whose status is not 2xx. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** For a person to read; not shown to the owner as it is. */
    message: string;
    /** With `invalid`: what is wrong, one entry per problem. */
    problems?: string[];
  };
}

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

export interface SignInRequest {
  password: string;
}

export interface SignInResponse {
  /** Sent as `Authorization: Bearer <token>` on every app request. */
  token: string;
  expiresAt: UnixSeconds;
}

// ---------------------------------------------------------------------------
// Relay: pairing
// ---------------------------------------------------------------------------

/** `POST /app/relay/pairing` */
export interface RelayPairingResponse {
  /** Typed in on the Pi. Works once, until `expiresAt`. */
  code: string;
  expiresAt: UnixSeconds;
}

/** `POST /relay/pair` */
export interface PairRelayRequest {
  code: string;
}

export interface PairRelayResponse {
  /** Sent as `Authorization: Bearer <secret>` on every relay request. */
  secret: string;
}

// ---------------------------------------------------------------------------
// Relay: ingest
// ---------------------------------------------------------------------------

export const INGEST_LIMITS = {
  /** Envelopes in one request. */
  envelopes: 25,
  /** Bytes of one envelope as UTF-8 JSON. */
  envelopeBytes: 256 * 1024,
} as const;

/** `POST /relay/envelopes` */
export interface IngestRequest {
  /** In the order they were received; processed in this order. */
  envelopes: Envelope[];
}

/**
 * - `accepted`: stored. The relay forgets the envelope.
 * - `duplicate`: this id was stored before. The relay forgets the envelope.
 * - `rejected`: this envelope will never be accepted (not valid, too large).
 *   The relay sets it aside and does not send it again.
 */
export type IngestStatus = 'accepted' | 'duplicate' | 'rejected';

export interface IngestResult {
  /** The envelope's id; when it has none, its position in the request. */
  id: string;
  status: IngestStatus;
  /** With `rejected`: why. */
  problem?: string;
}

export interface IngestResponse {
  /** One per envelope, in the order of the request. */
  results: IngestResult[];
}

// ---------------------------------------------------------------------------
// Relay: connections and heartbeat
// ---------------------------------------------------------------------------

/**
 * - `connecting`: being set up or reconnecting by itself.
 * - `connected`: working.
 * - `failed`: stopped until the owner does something; `error` says what.
 */
export const CONNECTION_STATES = ['connecting', 'connected', 'failed'] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

/**
 * - `authFailed`: the mail server refused the address or password.
 * - `loggedOut`: WhatsApp unlinked the device; it has to be linked again.
 * - `unreachable`: the server cannot be reached and retrying has not helped.
 * - `failed`: anything else; `message` says what.
 */
export const CONNECTION_ERROR_CODES = ['authFailed', 'loggedOut', 'unreachable', 'failed'] as const;
export type ConnectionErrorCode = (typeof CONNECTION_ERROR_CODES)[number];

/** One connection the relay holds, as it reports it. */
export interface ConnectionReport {
  source: RelaySource;
  /** The envelope `account` of what this connection delivers. */
  account: string;
  state: ConnectionState;
  /** Since when it is in this state. */
  since: UnixSeconds;
  /** When it last delivered an item. */
  lastItemAt?: UnixSeconds;
  /** With `failed`. */
  error?: { code: ConnectionErrorCode; message: string };
}

/** `POST /relay/heartbeat`. Also the relay's poll for commands. */
export interface HeartbeatRequest {
  /** The relay's version, for the status screen. */
  version: string;
  /** When the relay process started. */
  startedAt: UnixSeconds;
  /** Envelopes waiting on disk to be sent. */
  queued: number;
  /** Every connection the relay holds or is trying to set up. */
  connections: ConnectionReport[];
}

export interface HeartbeatResponse {
  /** Commands without a result yet, oldest first. May repeat earlier ones. */
  commands: RelayCommand[];
  /** When to send the next heartbeat. The relay obeys, within 1 to 300. */
  nextInSeconds: number;
}

// ---------------------------------------------------------------------------
// Commands: what the app asks the relay to do
// ---------------------------------------------------------------------------

/** How the relay reaches a mailbox. Always IMAP over TLS. */
export interface MailAccountSettings {
  /** The email address; the envelope `account` of its mail. */
  address: string;
  host: string;
  port: number;
  /** The IMAP login name; the address when the provider wants nothing else. */
  username: string;
  /** The app password. */
  password: string;
}

/** A command by type: what it carries and what its result holds. */
export interface CommandTypes {
  /** Log in to a mailbox and start listening. */
  'mail.link': { payload: MailAccountSettings; result: Record<string, never> };
  /** Stop listening to a mailbox and forget it. */
  'mail.unlink': { payload: { address: string }; result: Record<string, never> };
  /**
   * Start linking WhatsApp and return the pairing code the owner types into
   * WhatsApp. The result arrives when the code exists, not when the owner has
   * entered it: after that, watch the `whatsapp` connection in the status.
   */
  'whatsapp.pair': {
    /** The owner's number in international form: `+15550123456`. */
    payload: { phoneNumber: string };
    result: { pairingCode: string };
  };
  /** Log the linked WhatsApp device out and delete its session. */
  'whatsapp.unlink': { payload: Record<string, never>; result: Record<string, never> };
  /** List the WhatsApp groups the owner is in. */
  'whatsapp.listGroups': {
    payload: Record<string, never>;
    result: { groups: { id: string; name: string }[] };
  };
}

export const COMMAND_TYPES = [
  'mail.link',
  'mail.unlink',
  'whatsapp.pair',
  'whatsapp.unlink',
  'whatsapp.listGroups',
] as const satisfies readonly (keyof CommandTypes)[];
export type CommandType = keyof CommandTypes;

/** `POST /app/commands`: the app asks for a command. */
export type CommandRequest = {
  [T in CommandType]: { type: T; payload: CommandTypes[T]['payload'] };
}[CommandType];

/** A command as the relay receives it. */
export type RelayCommand = CommandRequest & { id: string; createdAt: UnixSeconds };

/**
 * - `authFailed`: the mail server refused the address or password.
 * - `unreachable`: the mail server or WhatsApp cannot be reached.
 * - `notLinked`: there is nothing to unlink or to list groups of.
 * - `unsupported`: this relay does not know the command type.
 * - `failed`: anything else; `message` says what.
 */
export const COMMAND_ERROR_CODES = [
  'authFailed',
  'unreachable',
  'notLinked',
  'unsupported',
  'failed',
] as const;
export type CommandErrorCode = (typeof COMMAND_ERROR_CODES)[number];

export interface CommandError {
  code: CommandErrorCode;
  message: string;
}

/** `POST /relay/commands/:id/result`: `result` is the command type's result. */
export type CommandResultRequest =
  { ok: true; result: CommandTypes[CommandType]['result'] } | { ok: false; error: CommandError };

/**
 * - `pending`: waiting for the relay.
 * - `done`: the relay did it; `result` is set.
 * - `failed`: the relay could not; `error` is set.
 * - `expired`: the relay sent no result in time.
 */
export const COMMAND_STATUSES = ['pending', 'done', 'failed', 'expired'] as const;
export type CommandStatus = (typeof COMMAND_STATUSES)[number];

/** A command as the app sees it. The payload is never returned. */
export type CommandView = {
  [T in CommandType]: {
    id: string;
    type: T;
    status: CommandStatus;
    createdAt: UnixSeconds;
    /** After this, a command still pending is `expired`. */
    expiresAt: UnixSeconds;
    result?: CommandTypes[T]['result'];
    error?: CommandError;
  };
}[CommandType];

export interface CommandResponse {
  command: CommandView;
}

/** `GET /relay/accounts`: what the relay should be connected to. */
export interface RelayAccountsResponse {
  mail: MailAccountSettings[];
}

// ---------------------------------------------------------------------------
// App: status
// ---------------------------------------------------------------------------

export interface RelayStatus {
  /** Whether a relay has ever been paired. */
  paired: boolean;
  /** Whether a heartbeat arrived recently. */
  online: boolean;
  lastHeartbeatAt?: UnixSeconds;
  version?: string;
  startedAt?: UnixSeconds;
  queued?: number;
}

/** `GET /app/status` */
export interface StatusResponse {
  /** The backend's clock, to compare the other times with. */
  now: UnixSeconds;
  relay: RelayStatus;
  /** From the last heartbeat, plus linked accounts not reported yet. */
  connections: ConnectionReport[];
  /** Passed messages not yet seen: the icon badge. */
  unseenPassed: number;
  /** How many push subscriptions the backend holds. */
  pushSubscriptions: number;
}

// ---------------------------------------------------------------------------
// App: messages
// ---------------------------------------------------------------------------

/** A stored message with the key the app uses to name it. */
export interface StoredMessage extends Message {
  /** Given by the backend. Opaque, and safe in a URL path once encoded. */
  key: string;
}

/** The longest `text` of a message in a list. */
export const LIST_TEXT_LENGTH = 300;

/**
 * A message in a list: `text` holds at most `LIST_TEXT_LENGTH` characters.
 * `GET /app/messages/:key` returns the whole text.
 */
export interface MessageListItem extends StoredMessage {
  textTruncated: boolean;
}

/** `passed`: verdict passes. `other`: everything else. */
export const MESSAGE_LISTS = ['passed', 'other'] as const;
export type MessageList = (typeof MESSAGE_LISTS)[number];

export const MESSAGE_PAGE = { default: 50, max: 100 } as const;

/** The query of `GET /app/messages`. */
export interface ListMessagesQuery {
  list: MessageList;
  /** 1 to `MESSAGE_PAGE.max`; `MESSAGE_PAGE.default` when left out. */
  limit?: number;
  /** `nextCursor` of the previous page. */
  cursor?: string;
}

export interface ListMessagesResponse {
  /** Newest first. */
  messages: MessageListItem[];
  /** Present when there are older messages. */
  nextCursor?: string;
  unseenPassed: number;
}

export interface MessageResponse {
  message: StoredMessage;
}

/** `POST /app/messages/seen` */
export type MarkSeenRequest =
  /** These messages. Unknown keys are ignored. */
  | { keys: string[] }
  /** Every passed message. */
  | { allPassed: true };

export interface MarkSeenResponse {
  unseenPassed: number;
}

// ---------------------------------------------------------------------------
// App: people, groups, rules
// ---------------------------------------------------------------------------

export interface PeopleResponse {
  people: Person[];
}

/** The body of `POST /app/people` and `PUT /app/people/:id`. */
export type PersonRequest = PersonInput;

export interface PersonResponse {
  person: Person;
}

export interface GroupsResponse {
  groups: Group[];
}

/** `PUT /app/groups/:platform/:id` */
export interface UpdateGroupRequest {
  allowed: boolean;
}

export interface GroupResponse {
  group: Group;
}

/** The path parameters of `PUT /app/groups/:platform/:id`. */
export interface GroupRef {
  platform: Platform;
  id: string;
}

export interface RulesResponse {
  /** In the owner's order. */
  rules: Rule[];
}

/** The body of `POST /app/rules` and `PUT /app/rules/:id`. */
export type RuleRequest = RuleInput;

export interface RuleResponse {
  rule: Rule;
}

/** `PUT /app/rules/order` */
export interface ReorderRulesRequest {
  /** The id of every rule, each once, in the new order. */
  ids: string[];
}

export const RULE_TEST = { defaultDays: 7, maxDays: 30, maxMatches: 100 } as const;

/** `POST /app/rules/test` */
export interface TestRuleRequest {
  /** The rule as it is being edited; it need not be stored. */
  rule: RuleInput;
  /** How far back to look: 1 to `RULE_TEST.maxDays`. */
  days?: number;
}

export interface TestRuleResponse {
  /** How many stored messages were looked at. */
  scanned: number;
  /** How many of them the rule's conditions hold for. */
  matched: number;
  /** The newest `RULE_TEST.maxMatches` of those, newest first. */
  messages: MessageListItem[];
}

// ---------------------------------------------------------------------------
// App: push
// ---------------------------------------------------------------------------

/** `GET /app/push/key` */
export interface PushKeyResponse {
  /** The VAPID public key, base64url: `applicationServerKey` for subscribe. */
  publicKey: string;
}

/** `PUT /app/push/subscription`: a browser `PushSubscription` as JSON. */
export interface PushSubscriptionRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** `POST /app/push/unsubscribe` and `POST /app/push/test` */
export interface PushEndpointRequest {
  endpoint: string;
}
