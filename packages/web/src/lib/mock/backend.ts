/**
 * A mock of the backend described in `docs/api.md`, held in memory. It serves
 * development, the tests and the end-to-end run until step 3's backend exists,
 * and it plays the relay too: commands get a result a moment after they are
 * asked, a pairing code is "typed on the Pi" a moment after it is shown.
 *
 * It answers through the same `fetch` shape the real backend is called with,
 * so the client in `../api.ts` cannot tell the difference.
 */
import {
  LIST_TEXT_LENGTH,
  MESSAGE_LISTS,
  MESSAGE_PAGE,
  PLATFORMS,
  ROUTES,
  RULE_TEST,
  evaluate,
  notificationFor,
  parsePersonInput,
  parseRuleInput,
  ruleMatches,
  type ApiErrorBody,
  type ApiErrorCode,
  type CommandError,
  type CommandRequest,
  type CommandStatus,
  type CommandType,
  type CommandTypes,
  type CommandView,
  type ConnectionReport,
  type Group,
  type MessageListItem,
  type NormalisedMessage,
  type Person,
  type Platform,
  type PushPayload,
  type RouteName,
  type Rule,
  type StatusResponse,
  type StoredMessage,
} from '@socialtrap/core';
import type { FetchLike } from '../api.js';
import {
  FAMILY_GROUP_ID,
  MAIL_SEED,
  MOM_NUMBER,
  WHATSAPP_GROUPS,
  WHATSAPP_SEED,
  type SeedMessage,
} from './seed.js';

export const MOCK_PASSWORD = 'demo';
/** A mail password the mock's "mail server" refuses, to show a failed link. */
export const MOCK_REFUSED_MAIL_PASSWORD = 'wrong';

/** Seconds the pretend relay and owner take. */
export const MOCK_DELAYS = {
  /** From asking for a command to its result. */
  command: 1,
  /** From showing a relay pairing code to the relay being paired. */
  relayPairing: 2,
  /** From a WhatsApp pairing code to the device being linked. */
  whatsappLink: 5,
  commandLifetime: 300,
  relayPairingLifetime: 600,
} as const;

/**
 * A connection that has just been linked delivers only its older messages.
 * The newer ones "arrive" the next time the inbox is read, and are filtered
 * with the people, groups and rules of that moment, as real new messages are.
 */
const HISTORY_MINUTES = 240;

interface MockCommand {
  id: string;
  type: CommandType;
  createdAt: number;
  expiresAt: number;
  doneAt: number;
  applied: boolean;
  /** What the command needs to remember of its payload. Never returned. */
  address?: string;
  phoneNumber?: string;
  refused?: boolean;
  result?: CommandTypes[CommandType]['result'];
  error?: CommandError;
}

export interface MockState {
  counter: number;
  sessions: string[];
  wrongPasswords: number[];
  relay: { pairedAt?: number; code?: string; codeExpiresAt?: number; pairAt?: number };
  mail: { address: string; since: number }[];
  whatsapp?: { phoneNumber: string; since: number; connectAt: number };
  commands: MockCommand[];
  messages: StoredMessage[];
  people: Person[];
  groups: Group[];
  rules: Rule[];
  pushEndpoints: string[];
}

export type MockPreset = 'fresh' | 'linked';

export interface MockOptions {
  /** Seconds since the Unix epoch. */
  now?: () => number;
  /** `fresh`: nothing paired or linked. `linked`: set up, with messages. */
  preset?: MockPreset;
  /** Keeps the state across reloads. */
  storage?: { load: () => string | null; save: (json: string) => void };
}

export interface MockBackend {
  fetch: FetchLike;
  /** Called for every push the backend would send to a subscribed phone. */
  onPush: (listener: (payload: PushPayload) => void) => void;
  readonly state: MockState;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly problems?: string[],
  ) {
    super(message);
  }
}

const STATUS: Record<ApiErrorCode, number> = {
  invalid: 400,
  unauthorized: 401,
  notFound: 404,
  conflict: 409,
  tooLarge: 413,
  rateLimited: 429,
  internal: 500,
};

function fail(code: ApiErrorCode, message: string, problems?: string[]): never {
  throw new HttpError(STATUS[code], code, message, problems);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface CompiledRoute {
  name: RouteName;
  method: string;
  pattern: RegExp;
  names: string[];
  /** Literal paths are tried first, so `/app/rules/order` is not taken for an id. */
  literal: boolean;
}

const COMPILED: CompiledRoute[] = (Object.entries(ROUTES) as [RouteName, string][])
  .map(([name, route]) => {
    const [method = 'GET', template = '/'] = route.split(' ');
    const names: string[] = [];
    const source = template.replace(/:([A-Za-z]+)/g, (_, param: string) => {
      names.push(param);
      return '([^/]+)';
    });
    return {
      name,
      method,
      pattern: new RegExp(`^${source}$`),
      names,
      literal: names.length === 0,
    };
  })
  .sort((a, b) => Number(b.literal) - Number(a.literal));

function emptyState(): MockState {
  return {
    counter: 0,
    sessions: [],
    wrongPasswords: [],
    relay: {},
    mail: [],
    commands: [],
    messages: [],
    people: [],
    groups: [],
    rules: [],
    pushEndpoints: [],
  };
}

export function createMockBackend(options: MockOptions = {}): MockBackend {
  const readClock = options.now ?? (() => Math.floor(Date.now() / 1000));
  // The clock is read once per request, so one request sees one moment.
  let moment = readClock();
  const now = () => moment;
  const listeners: ((payload: PushPayload) => void)[] = [];

  let state = emptyState();
  const saved = options.storage?.load();
  if (saved) {
    try {
      state = { ...emptyState(), ...(JSON.parse(saved) as Partial<MockState>) };
    } catch {
      state = emptyState();
    }
  } else if (options.preset === 'linked') {
    seedLinked();
  }

  function nextId(prefix: string): string {
    state.counter += 1;
    return `${prefix}-${String(state.counter)}`;
  }

  function unseenPassed(): number {
    return state.messages.filter((message) => message.verdict.pass && !message.seen).length;
  }

  function push(payload: PushPayload): void {
    if (state.pushEndpoints.length === 0) return;
    for (const listener of listeners) listener(payload);
  }

  /**
   * What ingest does: filter with the settings of this moment, store, notify.
   * With `historyOnly`, only what a freshly linked connection finds waiting.
   */
  function ingest(
    seeds: readonly SeedMessage[],
    account: string,
    at: number,
    historyOnly = false,
  ): void {
    const due = seeds.filter((seed) => !historyOnly || seed.agoMinutes >= HISTORY_MINUTES);
    for (const seed of [...due].sort((a, b) => b.agoMinutes - a.agoMinutes)) {
      const { agoMinutes, ...rest } = seed;
      const message: NormalisedMessage = {
        ...rest,
        account,
        receivedAt: at - agoMinutes * 60,
      };
      const key = `${message.platform}~${account}~${message.id}`;
      if (state.messages.some((stored) => stored.key === key)) continue;

      if (message.chat.type === 'group') {
        const known = state.groups.some(
          (group) => group.platform === message.platform && group.id === message.chat.id,
        );
        if (!known) {
          state.groups.push({
            platform: message.platform,
            id: message.chat.id,
            name: message.chat.name ?? message.chat.id,
            allowed: false,
          });
        }
      }

      const verdict = evaluate(message, state);
      state.messages.push({ ...message, key, verdict, seen: false });
      if (verdict.pass) {
        push({
          kind: 'message',
          ...notificationFor(message),
          messageKey: key,
          unseenPassed: unseenPassed(),
        });
      }
    }
    state.messages.sort((a, b) => b.receivedAt - a.receivedAt);
  }

  /** New messages come in on every linked connection. */
  function arrive(): void {
    const at = now();
    if (state.whatsapp && state.whatsapp.connectAt <= at) {
      ingest(WHATSAPP_SEED, state.whatsapp.phoneNumber, at);
    }
    for (const account of state.mail) ingest(MAIL_SEED, account.address, at);
  }

  function seedLinked(): void {
    const at = now();
    const account = 'owner@mail.example';
    state.relay = { pairedAt: at - 3600 };
    state.mail = [{ address: account, since: at - 3000 }];
    state.whatsapp = { phoneNumber: '+15550100100', since: at - 2900, connectAt: at - 2900 };
    state.people = [
      {
        id: nextId('p'),
        name: 'Mom',
        identities: [{ platform: 'whatsapp', kind: 'id', value: MOM_NUMBER }],
      },
    ];
    state.groups = WHATSAPP_GROUPS.map((group) => ({
      platform: 'whatsapp',
      id: group.id,
      name: group.name,
      allowed: group.id === FAMILY_GROUP_ID,
    }));
    state.rules = [
      {
        id: nextId('r'),
        name: 'Payment reminders',
        enabled: true,
        match: 'all',
        conditions: [
          { field: 'platform', op: 'is', value: 'email' },
          { field: 'text', op: 'containsAny', value: ['payment due', 'overdue', 'invoice'] },
        ],
      },
    ];
    ingest(WHATSAPP_SEED, '+15550100100', at);
    ingest(MAIL_SEED, account, at);
  }

  /** Lets the pretend relay catch up with the clock before a request is answered. */
  function advance(): void {
    const at = now();

    if (state.relay.pairAt !== undefined && state.relay.pairAt <= at) {
      state.relay = { pairedAt: state.relay.pairAt };
    }

    for (const command of state.commands) {
      if (command.applied || command.doneAt > at) continue;
      command.applied = true;
      applyCommand(command);
    }

    const whatsapp = state.whatsapp;
    if (whatsapp && whatsapp.connectAt <= at && whatsapp.since < whatsapp.connectAt) {
      whatsapp.since = whatsapp.connectAt;
      ingest(WHATSAPP_SEED, whatsapp.phoneNumber, whatsapp.connectAt, true);
    }
  }

  function applyCommand(command: MockCommand): void {
    switch (command.type) {
      case 'mail.link': {
        const address = command.address ?? '';
        if (command.refused) {
          command.error = {
            code: 'authFailed',
            message: 'The mail server refused the address or password.',
          };
          return;
        }
        if (!state.mail.some((account) => account.address === address)) {
          state.mail.push({ address, since: command.doneAt });
        }
        ingest(MAIL_SEED, address, command.doneAt, true);
        command.result = {};
        return;
      }
      case 'mail.unlink': {
        const before = state.mail.length;
        state.mail = state.mail.filter((account) => account.address !== command.address);
        if (state.mail.length === before) {
          command.error = { code: 'notLinked', message: 'No such mail account is linked.' };
        } else {
          command.result = {};
        }
        return;
      }
      case 'whatsapp.pair':
        state.whatsapp = {
          phoneNumber: command.phoneNumber ?? '',
          since: command.doneAt,
          connectAt: command.doneAt + MOCK_DELAYS.whatsappLink,
        };
        command.result = { pairingCode: 'K7M2-PQ9X' };
        return;
      case 'whatsapp.unlink':
        if (state.whatsapp) {
          delete state.whatsapp;
          command.result = {};
        } else {
          command.error = { code: 'notLinked', message: 'WhatsApp is not linked.' };
        }
        return;
      case 'whatsapp.listGroups':
        if (!state.whatsapp || state.whatsapp.connectAt > command.doneAt) {
          command.error = { code: 'notLinked', message: 'WhatsApp is not linked.' };
          return;
        }
        for (const group of WHATSAPP_GROUPS) {
          if (
            !state.groups.some((known) => known.platform === 'whatsapp' && known.id === group.id)
          ) {
            state.groups.push({
              platform: 'whatsapp',
              id: group.id,
              name: group.name,
              allowed: false,
            });
          }
        }
        command.result = { groups: WHATSAPP_GROUPS.map((group) => ({ ...group })) };
        return;
    }
  }

  function commandView(command: MockCommand): CommandView {
    const at = now();
    let status: CommandStatus = 'pending';
    if (command.applied) status = command.error ? 'failed' : 'done';
    else if (command.expiresAt <= at) status = 'expired';
    return {
      id: command.id,
      type: command.type,
      status,
      createdAt: command.createdAt,
      expiresAt: command.expiresAt,
      ...(command.result ? { result: command.result } : {}),
      ...(command.error ? { error: command.error } : {}),
    } as CommandView;
  }

  function connections(): ConnectionReport[] {
    const at = now();
    const list: ConnectionReport[] = [];
    const newest = (platforms: Platform[], account: string) =>
      state.messages.find(
        (message) => platforms.includes(message.platform) && message.account === account,
      )?.receivedAt;

    if (state.whatsapp) {
      const linked = state.whatsapp.connectAt <= at;
      const lastItemAt = newest(['whatsapp'], state.whatsapp.phoneNumber);
      list.push({
        source: 'whatsapp',
        account: state.whatsapp.phoneNumber,
        state: linked ? 'connected' : 'connecting',
        since: state.whatsapp.since,
        ...(lastItemAt !== undefined ? { lastItemAt } : {}),
      });
    }
    for (const account of state.mail) {
      const lastItemAt = newest(['email', 'linkedin', 'facebook', 'instagram'], account.address);
      list.push({
        source: 'email',
        account: account.address,
        state: 'connected',
        since: account.since,
        ...(lastItemAt !== undefined ? { lastItemAt } : {}),
      });
    }
    return list;
  }

  function status(): StatusResponse {
    const at = now();
    const paired = state.relay.pairedAt !== undefined;
    return {
      now: at,
      relay: paired
        ? {
            paired: true,
            online: true,
            lastHeartbeatAt: at - 4,
            version: '0.0.0-mock',
            startedAt: state.relay.pairedAt ?? at,
            queued: 0,
          }
        : { paired: false, online: false },
      connections: connections(),
      unseenPassed: unseenPassed(),
      pushSubscriptions: state.pushEndpoints.length,
    };
  }

  function listItem(message: StoredMessage): MessageListItem {
    const textTruncated = message.text.length > LIST_TEXT_LENGTH;
    return {
      ...message,
      text: textTruncated ? message.text.slice(0, LIST_TEXT_LENGTH) : message.text,
      textTruncated,
    };
  }

  function createCommand(body: unknown): CommandView {
    if (state.relay.pairedAt === undefined) fail('conflict', 'no relay is paired');
    if (!isRecord(body) || !isRecord(body.payload)) fail('invalid', 'not a command');
    const request = body as unknown as CommandRequest;
    const at = now();
    const command: MockCommand = {
      id: nextId('c'),
      type: request.type,
      createdAt: at,
      expiresAt: at + MOCK_DELAYS.commandLifetime,
      doneAt: at + MOCK_DELAYS.command,
      applied: false,
    };
    switch (request.type) {
      case 'mail.link': {
        const { address, host, port, username, password } = request.payload;
        const problems: string[] = [];
        for (const [name, value] of Object.entries({ address, host, username, password })) {
          if (typeof value !== 'string' || value.trim() === '') {
            problems.push(`${name} must be a non-empty string`);
          }
        }
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          problems.push('port must be from 1 to 65535');
        }
        if (problems.length > 0) fail('invalid', 'not a mail account', problems);
        command.address = address.trim().toLowerCase();
        command.refused = password === MOCK_REFUSED_MAIL_PASSWORD;
        break;
      }
      case 'mail.unlink':
        command.address = request.payload.address.toLowerCase();
        break;
      case 'whatsapp.pair':
        if (!/^\+\d{8,15}$/.test(request.payload.phoneNumber)) {
          fail('invalid', 'not a phone number', ['phoneNumber must be + and 8 to 15 digits']);
        }
        command.phoneNumber = request.payload.phoneNumber;
        break;
      case 'whatsapp.unlink':
      case 'whatsapp.listGroups':
        break;
      default:
        fail('invalid', 'unknown command type');
    }
    state.commands.push(command);
    return commandView(command);
  }

  function findRule(id: string): Rule {
    return state.rules.find((rule) => rule.id === id) ?? fail('notFound', 'no such rule');
  }

  function findPersonById(id: string): Person {
    return state.people.find((person) => person.id === id) ?? fail('notFound', 'no such person');
  }

  function sortByName<T extends { name: string }>(items: T[]): T[] {
    return [...items].sort((a, b) => a.name.localeCompare(b.name));
  }

  function route(
    name: RouteName,
    params: Record<string, string>,
    query: URLSearchParams,
    body: unknown,
    token: string | null,
  ): unknown {
    const at = now();

    if (name === 'signIn') {
      state.wrongPasswords = state.wrongPasswords.filter((time) => time > at - 15 * 60);
      if (state.wrongPasswords.length >= 5) fail('rateLimited', 'too many wrong passwords');
      if (!isRecord(body) || body.password !== MOCK_PASSWORD) {
        state.wrongPasswords.push(at);
        fail('unauthorized', 'wrong password');
      }
      const session = `mock-session-${nextId('s')}`;
      state.sessions.push(session);
      return { token: session, expiresAt: at + 90 * 24 * 3600 };
    }

    if (name.startsWith('pairRelay') || ROUTES[name].includes(' /relay/')) {
      fail('notFound', 'the mock does not serve the relay endpoints');
    }
    if (token === null || !state.sessions.includes(token)) fail('unauthorized', 'no session');

    switch (name) {
      case 'signOut':
        state.sessions = state.sessions.filter((session) => session !== token);
        return undefined;
      case 'status':
        return status();

      case 'listMessages': {
        arrive();
        const list = query.get('list');
        if (list !== MESSAGE_LISTS[0] && list !== MESSAGE_LISTS[1]) {
          fail('invalid', 'bad query', ['list must be passed or other']);
        }
        const limit = Number(query.get('limit') ?? MESSAGE_PAGE.default);
        if (!Number.isInteger(limit) || limit < 1 || limit > MESSAGE_PAGE.max) {
          fail('invalid', 'bad query', ['limit must be from 1 to 100']);
        }
        const all = state.messages.filter(
          (message) => message.verdict.pass === (list === 'passed'),
        );
        const start = Number(query.get('cursor') ?? 0);
        const page = all.slice(start, start + limit);
        return {
          messages: page.map(listItem),
          ...(start + limit < all.length ? { nextCursor: String(start + limit) } : {}),
          unseenPassed: unseenPassed(),
        };
      }
      case 'getMessage': {
        const message = state.messages.find((stored) => stored.key === params.key);
        return { message: message ?? fail('notFound', 'no such message') };
      }
      case 'markSeen': {
        if (isRecord(body) && body.allPassed === true) {
          for (const message of state.messages) if (message.verdict.pass) message.seen = true;
        } else if (isRecord(body) && Array.isArray(body.keys)) {
          const keys = body.keys as unknown[];
          for (const message of state.messages) if (keys.includes(message.key)) message.seen = true;
        } else {
          fail('invalid', 'not a mark-seen request');
        }
        return { unseenPassed: unseenPassed() };
      }

      case 'listPeople':
        return { people: sortByName(state.people) };
      case 'createPerson':
      case 'updatePerson': {
        const parsed = parsePersonInput(body);
        if (!parsed.ok) fail('invalid', 'not a person', parsed.problems);
        if (name === 'createPerson') {
          const person: Person = { ...parsed.value, id: nextId('p') };
          state.people.push(person);
          return { person };
        }
        const person = findPersonById(params.id ?? '');
        Object.assign(person, parsed.value);
        return { person };
      }
      case 'deletePerson':
        findPersonById(params.id ?? '');
        state.people = state.people.filter((person) => person.id !== params.id);
        return undefined;

      case 'listGroups':
        return { groups: sortByName(state.groups) };
      case 'updateGroup': {
        const group = state.groups.find(
          (known) => known.platform === params.platform && known.id === params.id,
        );
        if (!(PLATFORMS as readonly string[]).includes(params.platform ?? '') || !group) {
          fail('notFound', 'no such group');
        }
        if (!isRecord(body) || typeof body.allowed !== 'boolean') {
          fail('invalid', 'not a group update', ['allowed must be true or false']);
        }
        group.allowed = body.allowed;
        return { group };
      }

      case 'listRules':
        return { rules: state.rules };
      case 'createRule':
      case 'updateRule': {
        const parsed = parseRuleInput(body);
        if (!parsed.ok) fail('invalid', 'not a rule', parsed.problems);
        if (name === 'createRule') {
          const rule: Rule = { ...parsed.value, id: nextId('r') };
          state.rules.push(rule);
          return { rule };
        }
        const rule = findRule(params.id ?? '');
        Object.assign(rule, parsed.value);
        return { rule };
      }
      case 'deleteRule':
        findRule(params.id ?? '');
        state.rules = state.rules.filter((rule) => rule.id !== params.id);
        return undefined;
      case 'reorderRules': {
        const ids = isRecord(body) && Array.isArray(body.ids) ? (body.ids as unknown[]) : [];
        const complete =
          ids.length === state.rules.length &&
          new Set(ids).size === ids.length &&
          state.rules.every((rule) => ids.includes(rule.id));
        if (!complete) fail('conflict', 'ids must hold every rule exactly once');
        state.rules.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        return { rules: state.rules };
      }
      case 'testRule': {
        if (!isRecord(body)) fail('invalid', 'not a rule test');
        const parsed = parseRuleInput(body.rule);
        if (!parsed.ok) fail('invalid', 'not a rule', parsed.problems);
        const days = body.days ?? RULE_TEST.defaultDays;
        if (
          typeof days !== 'number' ||
          !Number.isInteger(days) ||
          days < 1 ||
          days > RULE_TEST.maxDays
        ) {
          fail('invalid', 'bad days', ['days must be from 1 to 30']);
        }
        const rule = { ...parsed.value, enabled: true };
        const scanned = state.messages.filter((message) => message.receivedAt >= at - days * 86400);
        const matched = scanned.filter((message) => ruleMatches(rule, message));
        return {
          scanned: scanned.length,
          matched: matched.length,
          messages: matched.slice(0, RULE_TEST.maxMatches).map(listItem),
        };
      }

      case 'createCommand':
        return { command: createCommand(body) };
      case 'getCommand': {
        const command = state.commands.find((known) => known.id === params.id);
        return { command: commandView(command ?? fail('notFound', 'no such command')) };
      }

      case 'createRelayPairing': {
        const code = 'K7M2PQ9X';
        state.relay = {
          ...(state.relay.pairedAt !== undefined ? { pairedAt: state.relay.pairedAt } : {}),
          code,
          codeExpiresAt: at + MOCK_DELAYS.relayPairingLifetime,
          pairAt: at + MOCK_DELAYS.relayPairing,
        };
        return { code, expiresAt: at + MOCK_DELAYS.relayPairingLifetime };
      }

      case 'getPushKey':
        return { publicKey: 'BMockVapidPublicKeyForTheMockBackendOnly' };
      case 'subscribePush': {
        const endpoint = isRecord(body) ? body.endpoint : undefined;
        if (
          typeof endpoint !== 'string' ||
          endpoint === '' ||
          !isRecord(body) ||
          !isRecord(body.keys)
        ) {
          fail('invalid', 'not a push subscription');
        }
        if (!state.pushEndpoints.includes(endpoint)) state.pushEndpoints.push(endpoint);
        return undefined;
      }
      case 'unsubscribePush': {
        const endpoint = isRecord(body) ? body.endpoint : undefined;
        state.pushEndpoints = state.pushEndpoints.filter((known) => known !== endpoint);
        return undefined;
      }
      case 'testPush': {
        const endpoint = isRecord(body) ? body.endpoint : undefined;
        if (typeof endpoint !== 'string' || !state.pushEndpoints.includes(endpoint)) {
          fail('notFound', 'no such subscription');
        }
        push({
          kind: 'test',
          title: 'SocialTrap',
          body: 'Notifications work on this phone.',
          unseenPassed: unseenPassed(),
        });
        return undefined;
      }
      default:
        return fail('notFound', 'no such route');
    }
  }

  const fetch: FetchLike = (url, init = {}) => {
    try {
      const parsed = new URL(url, 'http://mock.invalid');
      const method = (init.method ?? 'GET').toUpperCase();
      const path = parsed.pathname.replace(/^\/mock-api/, '');
      const match = COMPILED.map((candidate) => ({
        candidate,
        found: candidate.method === method ? candidate.pattern.exec(path) : null,
      })).find((entry) => entry.found !== null);
      if (!match?.found) fail('notFound', 'no such route');

      const params: Record<string, string> = {};
      match.candidate.names.forEach((param, index) => {
        params[param] = decodeURIComponent(match.found?.[index + 1] ?? '');
      });

      let body: unknown;
      if (typeof init.body === 'string') {
        try {
          body = JSON.parse(init.body);
        } catch {
          fail('invalid', 'the body is not JSON');
        }
      }

      const header = new Headers(init.headers).get('Authorization');
      const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;

      moment = readClock();
      advance();
      const result = route(match.candidate.name, params, parsed.searchParams, body, token);
      options.storage?.save(JSON.stringify(state));
      return Promise.resolve(
        result === undefined ? new Response(null, { status: 204 }) : json(200, result),
      );
    } catch (error) {
      options.storage?.save(JSON.stringify(state));
      if (error instanceof HttpError) {
        const body: ApiErrorBody = {
          error: {
            code: error.code,
            message: error.message,
            ...(error.problems ? { problems: error.problems } : {}),
          },
        };
        return Promise.resolve(json(error.status, body));
      }
      return Promise.resolve(
        json(500, {
          error: { code: 'internal', message: 'the mock failed' },
        } satisfies ApiErrorBody),
      );
    }
  };

  return {
    fetch,
    onPush: (listener) => {
      listeners.push(listener);
    },
    get state() {
      return state;
    },
  };
}
