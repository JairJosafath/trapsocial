/**
 * What the status of design 5.6 means in words: every time the app opens it
 * says when the relay and each connection last worked, and warns about what
 * is broken, including this phone's notifications.
 */
import type { CommandView, ConnectionReport, StatusResponse } from '@socialtrap/core';
import type { NotificationsState } from './app.svelte.js';
import { ago, sourceLabel } from './format.js';
import { hrefFor } from './routes.js';

export type Light = 'ok' | 'wait' | 'bad' | 'off';

export const LIGHT_WORDS: Record<Light, string> = {
  ok: 'Working',
  wait: 'Connecting',
  bad: 'Needs attention',
  off: 'Not set up',
};

export function connectionLight(connection: ConnectionReport): Light {
  if (connection.state === 'connected') return 'ok';
  return connection.state === 'connecting' ? 'wait' : 'bad';
}

const CONNECTION_ERRORS: Record<NonNullable<ConnectionReport['error']>['code'], string> = {
  authFailed: 'The mail server refused the address or password.',
  loggedOut: 'WhatsApp unlinked this device. Link it again.',
  unreachable: 'The server cannot be reached.',
  failed: 'It stopped working.',
};

/** Why a connection is not working, for the owner. */
export function connectionProblem(connection: ConnectionReport): string {
  if (connection.state !== 'failed') return '';
  const code = connection.error?.code ?? 'failed';
  const detail =
    code === 'failed' && connection.error?.message ? ` ${connection.error.message}` : '';
  return `${CONNECTION_ERRORS[code]}${detail}`;
}

export function connectionName(connection: ConnectionReport): string {
  return `${sourceLabel(connection.source)} ${connection.account}`;
}

/** Why a command did not succeed, for the owner; empty when it did or is still running. */
export function commandProblem(command: CommandView): string {
  if (command.status === 'expired') {
    return 'The relay did not answer in time. Check that the Raspberry Pi is online.';
  }
  if (command.status !== 'failed') return '';
  switch (command.error?.code) {
    case 'authFailed':
      return 'The mail server refused the address or password.';
    case 'unreachable':
      return 'The server could not be reached. Check the server name and try again.';
    case 'notLinked':
      return 'There is nothing linked to do that with.';
    case 'unsupported':
      return 'The relay on the Raspberry Pi is too old for this. Update it.';
    default:
      return command.error?.message ?? 'The relay could not do it.';
  }
}

export interface StatusNote {
  level: 'bad' | 'warn';
  text: string;
  href: string;
}

/** Everything that needs the owner, worst first. Empty when all is well. */
export function statusNotes(
  status: StatusResponse | null,
  statusFailed: boolean,
  notifications: NotificationsState,
): StatusNote[] {
  const notes: StatusNote[] = [];
  const connections = hrefFor({ name: 'settings', section: 'connections' });
  const push = hrefFor({ name: 'settings', section: 'notifications' });

  if (statusFailed) {
    notes.push({
      level: 'bad',
      text: 'The server cannot be reached. What you see may be old.',
      href: connections,
    });
  }
  if (status) {
    if (!status.relay.paired) {
      notes.push({ level: 'warn', text: 'No relay is paired yet.', href: connections });
    } else if (!status.relay.online) {
      const since =
        status.relay.lastHeartbeatAt !== undefined
          ? `Last heard from ${ago(status.relay.lastHeartbeatAt, status.now)}.`
          : 'It has never been heard from.';
      notes.push({ level: 'bad', text: `The relay is offline. ${since}`, href: connections });
    }
    for (const connection of status.connections) {
      if (connection.state === 'failed') {
        notes.push({
          level: 'bad',
          text: `${connectionName(connection)}: ${connectionProblem(connection)}`,
          href: connections,
        });
      }
    }
  }
  if (notifications === 'lapsed') {
    notes.push({
      level: 'bad',
      text: 'Notifications stopped working on this phone. Turn them on again.',
      href: push,
    });
  } else if (notifications !== 'on') {
    notes.push({ level: 'warn', text: 'Notifications are off on this phone.', href: push });
  }
  return notes;
}

/** The quiet line when nothing is wrong: when each part last worked. */
export function statusSummary(status: StatusResponse): string {
  const parts: string[] = [];
  if (status.relay.lastHeartbeatAt !== undefined) {
    parts.push(`Relay ${ago(status.relay.lastHeartbeatAt, status.now)}`);
  }
  for (const connection of status.connections) {
    const last =
      connection.lastItemAt !== undefined
        ? ago(connection.lastItemAt, status.now)
        : 'nothing received yet';
    parts.push(`${sourceLabel(connection.source)} ${last}`);
  }
  return parts.join(' · ');
}
