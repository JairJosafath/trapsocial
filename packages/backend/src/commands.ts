/**
 * The command queue the relay polls (`docs/api.md`, "Commands"), and the
 * mail accounts that linking commands create and remove.
 */
import { randomBytes } from 'node:crypto';
import {
  COMMAND_ERROR_CODES,
  COMMAND_TYPES,
  type CommandError,
  type CommandRequest,
  type CommandStatus,
  type CommandType,
  type CommandTypes,
  type CommandView,
  type ConnectionReport,
  type MailAccountSettings,
  type RelayCommand,
  type UnixSeconds,
} from '@socialtrap/core';
import type { Deps } from './deps.js';
import { conflict, invalid, isRecord, notFound } from './http.js';
import { isRelayPaired } from './relay.js';
import { noteGroup } from './settings.js';
import { all, type Item, type ItemKey } from './table.js';

/** A command without a result this long after it was created is `expired`. */
export const COMMAND_SECONDS = 5 * 60;
/** How long a finished command can still be read by the app. */
const COMMAND_KEPT_SECONDS = 24 * 60 * 60;

const CMD = 'CMD';
const MAIL = 'MAIL';

type CommandItem = Item & {
  type: CommandType;
  /** The payload as JSON, encrypted: it can hold a mail password. */
  payload: string;
  status: Exclude<CommandStatus, 'expired'> | 'expired';
  createdAt: UnixSeconds;
  expiresAt: UnixSeconds;
  result?: Record<string, unknown>;
  error?: CommandError;
};

type MailItem = Item & {
  /** `MailAccountSettings` as JSON, encrypted. */
  settings: string;
  state: 'pending' | 'linked';
  commandId: string;
  at: UnixSeconds;
};

const commandKey = (id: string): ItemKey => ({ pk: CMD, sk: id });
const mailKey = (address: string): ItemKey => ({ pk: MAIL, sk: address });

// --- checking what the app asks for ----------------------------------------

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' && value.length <= 500
    ? value.trim()
    : undefined;

export function parseCommandRequest(body: Record<string, unknown>): CommandRequest {
  const { type } = body;
  if (typeof type !== 'string' || !(COMMAND_TYPES as readonly string[]).includes(type)) {
    throw invalid(`type must be one of ${COMMAND_TYPES.join(', ')}`);
  }
  const payload = isRecord(body['payload']) ? body['payload'] : {};
  const problems: string[] = [];
  const need = (name: string): string => {
    const value = text(payload[name]);
    if (value === undefined) problems.push(`payload.${name} must be a non-empty string`);
    return value ?? '';
  };

  let command: CommandRequest;
  switch (type as CommandType) {
    case 'mail.link': {
      const { port } = payload;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        problems.push('payload.port must be a whole number from 1 to 65535');
      }
      // The password is taken as it is: white space can be part of it.
      const password = payload['password'];
      if (typeof password !== 'string' || password === '' || password.length > 500) {
        problems.push('payload.password must be a non-empty string');
      }
      command = {
        type: 'mail.link',
        payload: {
          address: need('address').toLowerCase(),
          host: need('host'),
          port: port as number,
          username: need('username'),
          password: password as string,
        },
      };
      break;
    }
    case 'mail.unlink':
      command = { type: 'mail.unlink', payload: { address: need('address').toLowerCase() } };
      break;
    case 'whatsapp.pair': {
      const phoneNumber = typeof payload['phoneNumber'] === 'string' ? payload['phoneNumber'] : '';
      if (!/^\+\d{8,15}$/.test(phoneNumber)) {
        problems.push('payload.phoneNumber must be + and 8 to 15 digits');
      }
      command = { type: 'whatsapp.pair', payload: { phoneNumber } };
      break;
    }
    case 'whatsapp.unlink':
      command = { type: 'whatsapp.unlink', payload: {} };
      break;
    case 'whatsapp.listGroups':
      command = { type: 'whatsapp.listGroups', payload: {} };
      break;
  }
  if (problems.length > 0) throw invalid(...problems);
  return command;
}

// --- the queue -------------------------------------------------------------

function toView(item: CommandItem): CommandView {
  return {
    id: item.sk,
    type: item.type,
    status: item.status,
    createdAt: item.createdAt,
    expiresAt: item.expiresAt,
    ...(item.result ? { result: item.result } : {}),
    ...(item.error ? { error: item.error } : {}),
  } as CommandView;
}

/** `POST /app/commands` */
export async function createCommand(deps: Deps, request: CommandRequest): Promise<CommandView> {
  if (!(await isRelayPaired(deps))) {
    throw conflict('No relay is paired yet. Pair the Raspberry Pi first.');
  }
  const now = deps.now();
  // The time comes first so that the queue reads oldest first.
  const id = `c-${now.toString(36).padStart(8, '0')}-${randomBytes(6).toString('hex')}`;

  if (request.type === 'mail.link') {
    const mail: MailItem = {
      ...mailKey(request.payload.address),
      settings: await deps.secrets.encrypt(JSON.stringify(request.payload)),
      state: 'pending',
      commandId: id,
      at: now,
    };
    await deps.table.put(mail);
  } else if (request.type === 'mail.unlink') {
    await deps.table.delete(mailKey(request.payload.address));
  }

  const item: CommandItem = {
    ...commandKey(id),
    type: request.type,
    payload: await deps.secrets.encrypt(JSON.stringify(request.payload)),
    status: 'pending',
    createdAt: now,
    expiresAt: now + COMMAND_SECONDS,
    ttl: now + COMMAND_KEPT_SECONDS,
  };
  await deps.table.put(item);
  deps.log('command.created', { id, type: request.type });
  return toView(item);
}

/** Removes the mail account a `mail.link` command stored, if it is still that command's. */
async function dropPendingMail(deps: Deps, item: CommandItem): Promise<void> {
  if (item.type !== 'mail.link') return;
  const { address } = JSON.parse(await deps.secrets.decrypt(item.payload)) as MailAccountSettings;
  const mail = (await deps.table.get(mailKey(address))) as MailItem | undefined;
  if (mail?.commandId === item.sk && mail.state === 'pending') {
    await deps.table.delete(mailKey(address));
  }
}

/** Turns a pending command whose time is up into `expired`. */
async function settle(deps: Deps, item: CommandItem): Promise<CommandItem> {
  if (item.status !== 'pending' || deps.now() < item.expiresAt) return item;
  const changed = await deps.table.update(
    commandKey(item.sk),
    { status: 'expired' },
    { ifEquals: { status: 'pending' } },
  );
  if (!changed) {
    // A result arrived in this very moment; read what it became.
    return ((await deps.table.get(commandKey(item.sk))) as CommandItem | undefined) ?? item;
  }
  await dropPendingMail(deps, item);
  deps.log('command.expired', { id: item.sk, type: item.type });
  return { ...item, status: 'expired' };
}

/** `GET /app/commands/:id` */
export async function getCommand(deps: Deps, id: string): Promise<CommandView> {
  const item = (await deps.table.get(commandKey(id))) as CommandItem | undefined;
  if (!item) throw notFound('command');
  return toView(await settle(deps, item));
}

/** The commands still waiting for the relay, oldest first. */
export async function pendingCommands(deps: Deps): Promise<RelayCommand[]> {
  const commands: RelayCommand[] = [];
  for (const raw of (await all(deps.table, CMD)) as CommandItem[]) {
    const item = await settle(deps, raw);
    if (item.status !== 'pending') continue;
    commands.push({
      id: item.sk,
      type: item.type,
      payload: JSON.parse(await deps.secrets.decrypt(item.payload)) as never,
      createdAt: item.createdAt,
    });
  }
  return commands;
}

// --- results from the relay ------------------------------------------------

type Outcome = { ok: true; result: Record<string, unknown> } | { ok: false; error: CommandError };

function parseResult(type: CommandType, body: Record<string, unknown>): Outcome {
  if (body['ok'] === false) {
    const error = isRecord(body['error']) ? body['error'] : {};
    const { code, message } = error;
    if (
      typeof code !== 'string' ||
      !(COMMAND_ERROR_CODES as readonly string[]).includes(code) ||
      typeof message !== 'string'
    ) {
      throw invalid(`error must have a code (${COMMAND_ERROR_CODES.join(', ')}) and a message`);
    }
    return {
      ok: false,
      error: { code: code as CommandError['code'], message: message.slice(0, 500) },
    };
  }
  if (body['ok'] !== true) throw invalid('ok must be true or false');
  const result = isRecord(body['result']) ? body['result'] : {};
  switch (type) {
    case 'whatsapp.pair': {
      const { pairingCode } = result;
      if (typeof pairingCode !== 'string' || pairingCode === '' || pairingCode.length > 32) {
        throw invalid('result.pairingCode must be a non-empty string');
      }
      return { ok: true, result: { pairingCode } };
    }
    case 'whatsapp.listGroups': {
      const { groups } = result;
      const valid =
        Array.isArray(groups) &&
        groups.every(
          (group: unknown) =>
            isRecord(group) &&
            typeof group['id'] === 'string' &&
            group['id'] !== '' &&
            typeof group['name'] === 'string',
        );
      if (!valid) throw invalid('result.groups must be a list of { id, name }');
      return {
        ok: true,
        result: {
          groups: (groups as { id: string; name: string }[]).map(({ id, name }) => ({ id, name })),
        },
      };
    }
    default:
      return { ok: true, result: {} };
  }
}

/**
 * `POST /relay/commands/:id/result`. A result for a command that is no
 * longer pending changes nothing.
 */
export async function recordCommandResult(
  deps: Deps,
  id: string,
  body: Record<string, unknown>,
): Promise<void> {
  const found = (await deps.table.get(commandKey(id))) as CommandItem | undefined;
  if (!found) throw notFound('command');
  const item = await settle(deps, found);
  if (item.status !== 'pending') return;

  const outcome = parseResult(item.type, body);
  const changed = await deps.table.update(
    commandKey(id),
    outcome.ok
      ? { status: 'done', result: outcome.result }
      : { status: 'failed', error: outcome.error },
    { ifEquals: { status: 'pending' } },
  );
  if (!changed) return;
  deps.log('command.result', { id, type: item.type, ok: outcome.ok });

  if (item.type === 'mail.link') {
    if (outcome.ok) {
      const { address } = JSON.parse(
        await deps.secrets.decrypt(item.payload),
      ) as MailAccountSettings;
      await deps.table.update(
        mailKey(address),
        { state: 'linked', at: deps.now() },
        { ifEquals: { commandId: id } },
      );
    } else {
      await dropPendingMail(deps, item);
    }
  }
  if (item.type === 'whatsapp.listGroups' && outcome.ok) {
    const { groups } = outcome.result as CommandTypes['whatsapp.listGroups']['result'];
    for (const group of groups) {
      await noteGroup(deps, 'whatsapp', group.id, group.name.trim() || undefined);
    }
  }
}

// --- mail accounts ---------------------------------------------------------

async function linkedMail(deps: Deps): Promise<MailItem[]> {
  return ((await all(deps.table, MAIL)) as MailItem[]).filter((item) => item.state === 'linked');
}

/** `GET /relay/accounts`: every linked mail account, with its password. */
export async function linkedMailAccounts(deps: Deps): Promise<MailAccountSettings[]> {
  const items = await linkedMail(deps);
  return Promise.all(
    items.map(
      async (item) => JSON.parse(await deps.secrets.decrypt(item.settings)) as MailAccountSettings,
    ),
  );
}

/**
 * The connections for `GET /app/status`: the last heartbeat's list, plus
 * every linked mail account the relay has not reported, as `connecting`.
 */
export async function connectionsForStatus(
  deps: Deps,
  reported: readonly ConnectionReport[],
): Promise<ConnectionReport[]> {
  const known = new Set(
    reported.filter((c) => c.source === 'email').map((c) => c.account.toLowerCase()),
  );
  const missing = (await linkedMail(deps))
    .filter((item) => !known.has(item.sk))
    .map((item): ConnectionReport => ({
      source: 'email',
      account: item.sk,
      state: 'connecting',
      since: item.at,
    }));
  return [...reported, ...missing];
}
