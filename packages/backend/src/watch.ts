/**
 * Noticing failures (design 5.6): a push naming a connection the relay
 * reports as down, and a push when the relay itself has gone quiet. The
 * second runs on a schedule in the cloud, so it works when the Pi does not.
 */
import type { ConnectionReport, PushPayload, UnixSeconds } from '@socialtrap/core';
import { pendingCommands } from './commands.js';
import type { Deps } from './deps.js';
import { countUnseenPassed } from './messages.js';
import { pushToAll } from './push.js';
import { loadRelayState } from './relay.js';
import type { Item } from './table.js';

/** The watchdog speaks up when the last heartbeat is older than this. */
export const QUIET_AFTER_SECONDS = 10 * 60;
/** While the relay stays quiet, the owner is reminded this often. */
export const QUIET_REMINDER_SECONDS = 24 * 60 * 60;

export const ALERTS_KEY = { pk: 'RELAY', sk: 'ALERTS' } as const;

/** What the owner has been told already, so that nothing is said twice. */
export type AlertsItem = Item & {
  /** Failed connections already pushed about: connection → its `since`. */
  failed?: Record<string, UnixSeconds>;
  /** The heartbeat time the last "gone quiet" push was about. */
  quietFor?: UnixSeconds;
  quietAlertedAt?: UnixSeconds;
};

const connectionId = (connection: ConnectionReport): string =>
  `${connection.source} ${connection.account}`;

function connectionName(connection: ConnectionReport): string {
  switch (connection.source) {
    case 'whatsapp':
      return 'WhatsApp';
    case 'email':
      return `Mail ${connection.account}`;
    case 'matrix':
      return `Bridge ${connection.account}`;
  }
}

async function alert(deps: Deps, title: string, body: string): Promise<boolean> {
  const payload: PushPayload = {
    kind: 'alert',
    title,
    body,
    unseenPassed: await countUnseenPassed(deps),
  };
  return (await pushToAll(deps, payload)) > 0;
}

/**
 * Sends one push for every connection that is `failed` and has not been
 * pushed about since it failed. A push that reached no phone is tried again
 * at the next heartbeat or watchdog run.
 */
export async function alertFailedConnections(
  deps: Deps,
  connections: readonly ConnectionReport[],
  alerts: AlertsItem | undefined,
): Promise<void> {
  const before = alerts?.failed ?? {};
  const after: Record<string, UnixSeconds> = {};
  for (const connection of connections) {
    if (connection.state !== 'failed') continue;
    const id = connectionId(connection);
    if (before[id] === connection.since) {
      after[id] = connection.since;
      continue;
    }
    const delivered = await alert(
      deps,
      `${connectionName(connection)} stopped working`,
      connection.error?.message ?? 'Open SocialTrap to see what happened and link it again.',
    );
    deps.log('alert.connection', { source: connection.source, delivered });
    if (delivered) after[id] = connection.since;
  }
  const same =
    Object.keys(before).length === Object.keys(after).length &&
    Object.entries(after).every(([id, since]) => before[id] === since);
  if (same) return;
  if (alerts) await deps.table.update(ALERTS_KEY, { failed: after });
  else await deps.table.put({ ...ALERTS_KEY, failed: after });
}

function ago(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${String(minutes)} minutes`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${String(hours)} hours` : `${String(Math.floor(hours / 24))} days`;
}

export interface WatchdogReport {
  paired: boolean;
  quiet: boolean;
  alerted: boolean;
}

/** One run of the scheduled watchdog. */
export async function runWatchdog(deps: Deps): Promise<WatchdogReport> {
  // Commands nobody answered are settled here too, so a mail account whose
  // linking never finished does not stay stored.
  await pendingCommands(deps);

  const state = await loadRelayState(deps);
  if (!state.auth) return { paired: false, quiet: false, alerted: false };

  const now = deps.now();
  const lastSeen = state.heartbeat?.at ?? state.auth.pairedAt;
  if (now - lastSeen <= QUIET_AFTER_SECONDS) {
    // The relay is talking. Whatever it last reported as failed is pushed
    // again if the first push reached no phone.
    await alertFailedConnections(deps, state.heartbeat?.connections ?? [], state.alerts);
    return { paired: true, quiet: false, alerted: false };
  }

  const { alerts } = state;
  const told =
    alerts?.quietFor === lastSeen &&
    alerts.quietAlertedAt !== undefined &&
    now - alerts.quietAlertedAt < QUIET_REMINDER_SECONDS;
  if (told) return { paired: true, quiet: true, alerted: false };

  const delivered = await alert(
    deps,
    'The relay has gone quiet',
    `Nothing heard from the Raspberry Pi for ${ago(now - lastSeen)}. ` +
      'Messages are delayed until it is back.',
  );
  deps.log('alert.quiet', { lastSeen, delivered });
  if (delivered) {
    const set = { quietFor: lastSeen, quietAlertedAt: now };
    if (alerts) await deps.table.update(ALERTS_KEY, set);
    else await deps.table.put({ ...ALERTS_KEY, ...set });
  }
  return { paired: true, quiet: true, alerted: delivered };
}
