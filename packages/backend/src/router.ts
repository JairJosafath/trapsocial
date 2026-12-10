/**
 * Every endpoint of `docs/api.md`. The table below is typed by `ROUTES` in
 * `@socialtrap/core`, so a route added to the contract does not compile here
 * until it has a handler.
 */
import {
  MESSAGE_LISTS,
  MESSAGE_PAGE,
  PLATFORMS,
  ROUTES,
  RULE_TEST,
  parsePersonInput,
  parseRuleInput,
  ruleMatches,
  type CommandResponse,
  type GroupResponse,
  type GroupsResponse,
  type ListMessagesResponse,
  type MarkSeenResponse,
  type MessageList,
  type MessageResponse,
  type NormaliserRegistry,
  type PeopleResponse,
  type PersonInput,
  type PersonResponse,
  type PushKeyResponse,
  type PushPayload,
  type PushSubscriptionRequest,
  type RelayAccountsResponse,
  type RouteName,
  type RuleInput,
  type RuleResponse,
  type RulesResponse,
  type StatusResponse,
  type TestRuleResponse,
} from '@socialtrap/core';
import { requireOwner, signIn, signOut } from './auth.js';
import {
  connectionsForStatus,
  createCommand,
  getCommand,
  linkedMailAccounts,
  parseCommandRequest,
  recordCommandResult,
} from './commands.js';
import type { Deps } from './deps.js';
import {
  ApiError,
  invalid,
  jsonObject,
  noContent,
  notFound,
  ok,
  type HttpRequest,
  type HttpResponse,
} from './http.js';
import { ingest } from './ingest.js';
import {
  countUnseenPassed,
  getMessage,
  listMessages,
  markAllPassedSeen,
  markSeen,
  messagesSince,
  toListItem,
} from './messages.js';
import {
  countSubscriptions,
  forgetSubscription,
  getSubscription,
  pushTo,
  saveSubscription,
} from './push.js';
import {
  createPairing,
  heartbeat,
  loadRelayState,
  pairRelay,
  relayStatus,
  requireRelay,
} from './relay.js';
import {
  createPerson,
  createRule,
  deletePerson,
  deleteRule,
  listGroups,
  listPeople,
  listRules,
  reorderRules,
  setGroupAllowed,
  updatePerson,
  updateRule,
} from './settings.js';

/** How long the rule test may read messages before it answers with what it has. */
export const RULE_TEST_BUDGET_MS = 15_000;
/** The most keys one `POST /app/messages/seen` may name. */
export const MARK_SEEN_MAX_KEYS = 500;

interface Context {
  deps: Deps;
  request: HttpRequest;
  params: Readonly<Record<string, string>>;
  /** The owner's session token; set on routes that need the owner. */
  token: string;
  registry: NormaliserRegistry | undefined;
}

type Handler = (context: Context) => Promise<HttpResponse>;

const param = (context: Context, name: string): string => context.params[name] ?? '';

function personInput(request: HttpRequest): PersonInput {
  const parsed = parsePersonInput(jsonObject(request));
  if (!parsed.ok) throw invalid(...parsed.problems);
  return parsed.value;
}

function ruleInput(input: unknown): RuleInput {
  const parsed = parseRuleInput(input);
  if (!parsed.ok) throw invalid(...parsed.problems);
  return parsed.value;
}

function endpointOf(request: HttpRequest): string {
  const { endpoint } = jsonObject(request);
  if (typeof endpoint !== 'string' || endpoint === '') {
    throw invalid('endpoint must be a non-empty string');
  }
  return endpoint;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function subscriptionOf(request: HttpRequest): PushSubscriptionRequest {
  const { endpoint, keys } = jsonObject(request);
  const problems: string[] = [];
  const https = typeof endpoint === 'string' && isHttpsUrl(endpoint);
  if (!https || endpoint.length > 2000) problems.push('endpoint must be an https URL');
  const k = typeof keys === 'object' && keys !== null ? (keys as Record<string, unknown>) : {};
  const { p256dh, auth } = k;
  const isKey = (value: unknown): value is string =>
    typeof value === 'string' && /^[\w+/=-]{1,200}$/.test(value);
  if (!isKey(p256dh)) problems.push('keys.p256dh must be a base64url string');
  if (!isKey(auth)) problems.push('keys.auth must be a base64url string');
  if (problems.length > 0) throw invalid(...problems);
  return { endpoint: endpoint as string, keys: { p256dh: p256dh as string, auth: auth as string } };
}

const HANDLERS: Readonly<Record<RouteName, Handler>> = {
  // --- sign-in -------------------------------------------------------------
  signIn: async ({ deps, request }) => ok(await signIn(deps, jsonObject(request)['password'])),

  signOut: async ({ deps, token }) => {
    await signOut(deps, token);
    return noContent();
  },

  // --- status --------------------------------------------------------------
  status: async ({ deps }) => {
    const now = deps.now();
    const state = await loadRelayState(deps);
    const [connections, unseenPassed, pushSubscriptions] = await Promise.all([
      connectionsForStatus(deps, state.heartbeat?.connections ?? []),
      countUnseenPassed(deps),
      countSubscriptions(deps),
    ]);
    const body: StatusResponse = {
      now,
      relay: relayStatus(state, now),
      connections,
      unseenPassed,
      pushSubscriptions,
    };
    return ok(body);
  },

  // --- messages ------------------------------------------------------------
  listMessages: async ({ deps, request }) => {
    const { list, limit: limitText, cursor } = request.query;
    const problems: string[] = [];
    if (!(MESSAGE_LISTS as readonly (string | undefined)[]).includes(list)) {
      problems.push(`list must be one of ${MESSAGE_LISTS.join(', ')}`);
    }
    const limit = limitText === undefined ? MESSAGE_PAGE.default : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > MESSAGE_PAGE.max) {
      problems.push(`limit must be a whole number from 1 to ${String(MESSAGE_PAGE.max)}`);
    }
    if (problems.length > 0) throw invalid(...problems);
    const [page, unseenPassed] = await Promise.all([
      listMessages(deps, list as MessageList, limit, cursor),
      countUnseenPassed(deps),
    ]);
    const body: ListMessagesResponse = {
      messages: page.messages.map(toListItem),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
      unseenPassed,
    };
    return ok(body);
  },

  getMessage: async (context) => {
    const message = await getMessage(context.deps, param(context, 'key'));
    if (!message) throw notFound('message');
    const body: MessageResponse = { message };
    return ok(body);
  },

  markSeen: async ({ deps, request }) => {
    const { keys, allPassed } = jsonObject(request);
    if (allPassed === true) {
      await markAllPassedSeen(deps);
    } else if (
      Array.isArray(keys) &&
      keys.length <= MARK_SEEN_MAX_KEYS &&
      keys.every((key: unknown) => typeof key === 'string')
    ) {
      await markSeen(deps, keys);
    } else {
      throw invalid(
        `the body must be { "keys": [at most ${String(MARK_SEEN_MAX_KEYS)} keys] } or { "allPassed": true }`,
      );
    }
    const body: MarkSeenResponse = { unseenPassed: await countUnseenPassed(deps) };
    return ok(body);
  },

  // --- people --------------------------------------------------------------
  listPeople: async ({ deps }) => {
    const body: PeopleResponse = { people: await listPeople(deps) };
    return ok(body);
  },

  createPerson: async ({ deps, request }) => {
    const body: PersonResponse = { person: await createPerson(deps, personInput(request)) };
    return ok(body);
  },

  updatePerson: async (context) => {
    const input = personInput(context.request);
    const body: PersonResponse = {
      person: await updatePerson(context.deps, param(context, 'id'), input),
    };
    return ok(body);
  },

  deletePerson: async (context) => {
    await deletePerson(context.deps, param(context, 'id'));
    return noContent();
  },

  // --- groups --------------------------------------------------------------
  listGroups: async ({ deps }) => {
    const body: GroupsResponse = { groups: await listGroups(deps) };
    return ok(body);
  },

  updateGroup: async (context) => {
    const { allowed } = jsonObject(context.request);
    if (typeof allowed !== 'boolean') throw invalid('allowed must be true or false');
    const platform = param(context, 'platform');
    if (!(PLATFORMS as readonly string[]).includes(platform)) throw notFound('group');
    const body: GroupResponse = {
      group: await setGroupAllowed(context.deps, platform, param(context, 'id'), allowed),
    };
    return ok(body);
  },

  // --- rules ---------------------------------------------------------------
  listRules: async ({ deps }) => {
    const body: RulesResponse = { rules: await listRules(deps) };
    return ok(body);
  },

  createRule: async ({ deps, request }) => {
    const body: RuleResponse = { rule: await createRule(deps, ruleInput(jsonObject(request))) };
    return ok(body);
  },

  updateRule: async (context) => {
    const input = ruleInput(jsonObject(context.request));
    const body: RuleResponse = {
      rule: await updateRule(context.deps, param(context, 'id'), input),
    };
    return ok(body);
  },

  deleteRule: async (context) => {
    await deleteRule(context.deps, param(context, 'id'));
    return noContent();
  },

  reorderRules: async ({ deps, request }) => {
    const { ids } = jsonObject(request);
    if (!Array.isArray(ids) || !ids.every((id: unknown) => typeof id === 'string')) {
      throw invalid('ids must be a list of rule ids');
    }
    const body: RulesResponse = { rules: await reorderRules(deps, ids) };
    return ok(body);
  },

  testRule: async ({ deps, request }) => {
    const { rule: ruleBody, days: daysBody } = jsonObject(request);
    // Tested as if it were switched on, whatever the form says.
    const rule = { ...ruleInput(ruleBody), enabled: true };
    const days = daysBody ?? RULE_TEST.defaultDays;
    if (
      typeof days !== 'number' ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > RULE_TEST.maxDays
    ) {
      throw invalid(`days must be a whole number from 1 to ${String(RULE_TEST.maxDays)}`);
    }
    const { messages, complete } = await messagesSince(
      deps,
      deps.now() - days * 24 * 60 * 60,
      Date.now() + RULE_TEST_BUDGET_MS,
    );
    if (!complete) deps.log('ruleTest.cutShort', { scanned: messages.length });
    const matches = messages.filter((message) => ruleMatches(rule, message));
    const body: TestRuleResponse = {
      scanned: messages.length,
      matched: matches.length,
      messages: matches.slice(0, RULE_TEST.maxMatches).map(toListItem),
    };
    return ok(body);
  },

  // --- linking -------------------------------------------------------------
  createCommand: async ({ deps, request }) => {
    const body: CommandResponse = {
      command: await createCommand(deps, parseCommandRequest(jsonObject(request))),
    };
    return ok(body);
  },

  getCommand: async (context) => {
    const body: CommandResponse = {
      command: await getCommand(context.deps, param(context, 'id')),
    };
    return ok(body);
  },

  createRelayPairing: async ({ deps }) => ok(await createPairing(deps)),

  // --- push ----------------------------------------------------------------
  getPushKey: async ({ deps }) => {
    const body: PushKeyResponse = { publicKey: (await deps.secrets.vapidKeys()).publicKey };
    return ok(body);
  },

  subscribePush: async ({ deps, request }) => {
    await saveSubscription(deps, subscriptionOf(request));
    return noContent();
  },

  unsubscribePush: async ({ deps, request }) => {
    await forgetSubscription(deps, endpointOf(request));
    return noContent();
  },

  testPush: async ({ deps, request }) => {
    const target = await getSubscription(deps, endpointOf(request));
    if (!target) throw notFound('push subscription');
    const payload: PushPayload = {
      kind: 'test',
      title: 'SocialTrap',
      body: 'Notifications work on this phone.',
      unseenPassed: await countUnseenPassed(deps),
    };
    const outcome = await pushTo(deps, target, payload);
    if (outcome === 'gone') throw notFound('push subscription');
    if (outcome === 'failed') {
      throw new ApiError('internal', 'The push service did not take the test push.');
    }
    return noContent();
  },

  // --- the relay -----------------------------------------------------------
  pairRelay: async ({ deps, request }) => ok(await pairRelay(deps, jsonObject(request)['code'])),

  ingest: async ({ deps, request, registry }) => ok(await ingest(deps, request.body, registry)),

  heartbeat: async ({ deps, request }) => ok(await heartbeat(deps, jsonObject(request))),

  commandResult: async (context) => {
    await recordCommandResult(context.deps, param(context, 'id'), jsonObject(context.request));
    return noContent();
  },

  relayAccounts: async ({ deps }) => {
    const body: RelayAccountsResponse = { mail: await linkedMailAccounts(deps) };
    return ok(body);
  },
};

// --- matching --------------------------------------------------------------

interface Route {
  name: RouteName;
  method: string;
  segments: string[];
  /** How many segments are fixed text: the more, the more specific. */
  fixed: number;
}

const TABLE: Route[] = (Object.entries(ROUTES) as [RouteName, string][])
  .map(([name, route]) => {
    const [method = '', path = ''] = route.split(' ');
    const segments = path.split('/').filter(Boolean);
    return { name, method, segments, fixed: segments.filter((s) => !s.startsWith(':')).length };
  })
  // `PUT /app/rules/order` has to win over `PUT /app/rules/:id`.
  .sort((a, b) => b.fixed - a.fixed);

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function matchRoute(
  method: string,
  path: string,
): { name: RouteName; params: Record<string, string> } | undefined {
  const segments = path.split('/').filter(Boolean);
  for (const route of TABLE) {
    if (route.method !== method || route.segments.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matches = route.segments.every((pattern, index) => {
      const segment = segments[index] ?? '';
      if (pattern.startsWith(':')) {
        params[pattern.slice(1)] = decode(segment);
        return true;
      }
      return pattern === segment;
    });
    if (matches) return { name: route.name, params };
  }
  return undefined;
}

/** Who may call a route: nobody's secret, the relay's, or the owner's. */
function guard(name: RouteName): 'open' | 'relay' | 'owner' {
  if (name === 'signIn' || name === 'pairRelay') return 'open';
  return ROUTES[name].includes(' /relay/') ? 'relay' : 'owner';
}

export interface HandleOptions {
  /** The normalisers ingest uses; the ones in `@socialtrap/core` when left out. */
  registry?: NormaliserRegistry;
}

/** Answers one request. Never throws: every failure becomes an error response. */
export async function handleRequest(
  deps: Deps,
  request: HttpRequest,
  options: HandleOptions = {},
): Promise<HttpResponse> {
  try {
    const match = matchRoute(request.method, request.path);
    if (!match) throw notFound('route');
    let token = '';
    const who = guard(match.name);
    if (who === 'relay') await requireRelay(deps, request);
    if (who === 'owner') token = await requireOwner(deps, request);
    return await HANDLERS[match.name]({
      deps,
      request,
      params: match.params,
      token,
      registry: options.registry,
    });
  } catch (error) {
    if (error instanceof ApiError) return error.toResponse();
    deps.log('error', {
      method: request.method,
      // The route, not the path: a path can hold a group id or an address.
      route: matchRoute(request.method, request.path)?.name,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
    return new ApiError('internal', 'The backend failed.').toResponse();
  }
}
