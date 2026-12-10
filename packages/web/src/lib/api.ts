/**
 * The app's side of the HTTP contract in `docs/api.md`: one typed method per
 * endpoint. It is given the `fetch` to use, so the same client talks to the
 * real backend or to the mock in `./mock/backend.ts`.
 */
import {
  ROUTES,
  type ApiErrorBody,
  type ApiErrorCode,
  type CommandRequest,
  type CommandResponse,
  type CommandView,
  type Group,
  type GroupRef,
  type GroupResponse,
  type GroupsResponse,
  type ListMessagesQuery,
  type ListMessagesResponse,
  type MarkSeenRequest,
  type MarkSeenResponse,
  type MessageResponse,
  type PeopleResponse,
  type Person,
  type PersonInput,
  type PersonResponse,
  type PushKeyResponse,
  type PushSubscriptionRequest,
  type RelayPairingResponse,
  type RouteName,
  type Rule,
  type RuleInput,
  type RuleResponse,
  type RulesResponse,
  type SignInResponse,
  type StatusResponse,
  type StoredMessage,
  type TestRuleRequest,
  type TestRuleResponse,
} from '@socialtrap/core';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Any answer that is not 2xx, and any request that got no answer at all. */
export class ApiError extends Error {
  readonly code: ApiErrorCode | 'network';
  readonly status: number;
  readonly problems: readonly string[];

  constructor(
    code: ApiErrorCode | 'network',
    status: number,
    message: string,
    problems: readonly string[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.problems = problems;
  }
}

const OWNER_WORDS: Record<ApiErrorCode | 'network', string> = {
  invalid: 'That was not accepted.',
  unauthorized: 'You are signed out. Sign in again.',
  notFound: 'That no longer exists.',
  conflict: 'That does not fit the current state. Try again.',
  tooLarge: 'That is too large.',
  rateLimited: 'Too many attempts. Wait a few minutes and try again.',
  internal: 'The server failed. Try again in a moment.',
  network: 'No connection to the server. Check your internet and try again.',
};

/** What to show the owner for an error. The contract's `message` is not for them. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const base = OWNER_WORDS[error.code];
    return error.problems.length > 0 ? `${base} ${error.problems.join('; ')}.` : base;
  }
  return 'Something went wrong. Try again.';
}

export interface ApiOptions {
  /** Without a trailing slash. */
  baseUrl: string;
  fetch: FetchLike;
  getToken: () => string | null;
  /** Called on any 401: the app drops its token and shows sign-in. */
  onUnauthorized: () => void;
}

interface CallOptions {
  params?: Record<string, string>;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

/** `POST /app/people/:id` plus params → the method and the path with its query. */
export function buildRequest(
  route: RouteName,
  { params = {}, query = {} }: Pick<CallOptions, 'params' | 'query'> = {},
): { method: string; path: string } {
  const [method = 'GET', template = '/'] = ROUTES[route].split(' ');
  const path = template.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`${route} needs the path parameter ${name}`);
    return encodeURIComponent(value);
  });
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) search.set(name, String(value));
  }
  const queryString = search.toString();
  return { method, path: queryString ? `${path}?${queryString}` : path };
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = value.error;
  return typeof error === 'object' && error !== null && 'code' in error;
}

export type Api = ReturnType<typeof createApi>;

export function createApi(options: ApiOptions) {
  async function call<T>(route: RouteName, callOptions: CallOptions = {}): Promise<T> {
    const { method, path } = buildRequest(route, callOptions);
    const headers: Record<string, string> = {};
    const token = options.getToken();
    if (token !== null && route !== 'signIn') headers.Authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers };
    if (callOptions.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(callOptions.body);
    }

    let response: Response;
    try {
      response = await options.fetch(`${options.baseUrl}${path}`, init);
    } catch {
      throw new ApiError('network', 0, 'the request got no answer');
    }

    if (response.ok) {
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }

    // A wrong password is also a 401, but there is no session to drop then.
    if (response.status === 401 && route !== 'signIn') options.onUnauthorized();

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (isErrorBody(body)) {
      throw new ApiError(
        body.error.code,
        response.status,
        body.error.message,
        body.error.problems ?? [],
      );
    }
    // An error without the contract's body is treated like `internal`.
    throw new ApiError(
      response.status === 401 ? 'unauthorized' : 'internal',
      response.status,
      `status ${String(response.status)}`,
    );
  }

  return {
    signIn: (password: string) => call<SignInResponse>('signIn', { body: { password } }),
    signOut: () => call<undefined>('signOut'),
    status: () => call<StatusResponse>('status'),

    listMessages: (query: ListMessagesQuery) =>
      call<ListMessagesResponse>('listMessages', { query: { ...query } }),
    getMessage: async (key: string): Promise<StoredMessage> =>
      (await call<MessageResponse>('getMessage', { params: { key } })).message,
    markSeen: (body: MarkSeenRequest) => call<MarkSeenResponse>('markSeen', { body }),

    listPeople: async (): Promise<Person[]> => (await call<PeopleResponse>('listPeople')).people,
    createPerson: async (body: PersonInput): Promise<Person> =>
      (await call<PersonResponse>('createPerson', { body })).person,
    updatePerson: async (id: string, body: PersonInput): Promise<Person> =>
      (await call<PersonResponse>('updatePerson', { params: { id }, body })).person,
    deletePerson: (id: string) => call<undefined>('deletePerson', { params: { id } }),

    listGroups: async (): Promise<Group[]> => (await call<GroupsResponse>('listGroups')).groups,
    updateGroup: async (ref: GroupRef, allowed: boolean): Promise<Group> =>
      (
        await call<GroupResponse>('updateGroup', {
          params: { platform: ref.platform, id: ref.id },
          body: { allowed },
        })
      ).group,

    listRules: async (): Promise<Rule[]> => (await call<RulesResponse>('listRules')).rules,
    createRule: async (body: RuleInput): Promise<Rule> =>
      (await call<RuleResponse>('createRule', { body })).rule,
    updateRule: async (id: string, body: RuleInput): Promise<Rule> =>
      (await call<RuleResponse>('updateRule', { params: { id }, body })).rule,
    deleteRule: (id: string) => call<undefined>('deleteRule', { params: { id } }),
    reorderRules: async (ids: string[]): Promise<Rule[]> =>
      (await call<RulesResponse>('reorderRules', { body: { ids } })).rules,
    testRule: (body: TestRuleRequest) => call<TestRuleResponse>('testRule', { body }),

    createCommand: async (body: CommandRequest): Promise<CommandView> =>
      (await call<CommandResponse>('createCommand', { body })).command,
    getCommand: async (id: string): Promise<CommandView> =>
      (await call<CommandResponse>('getCommand', { params: { id } })).command,

    createRelayPairing: () => call<RelayPairingResponse>('createRelayPairing'),

    getPushKey: async (): Promise<string> => (await call<PushKeyResponse>('getPushKey')).publicKey,
    subscribePush: (body: PushSubscriptionRequest) => call<undefined>('subscribePush', { body }),
    unsubscribePush: (endpoint: string) =>
      call<undefined>('unsubscribePush', { body: { endpoint } }),
    testPush: (endpoint: string) => call<undefined>('testPush', { body: { endpoint } }),
  };
}
