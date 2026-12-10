import type { UnixSeconds } from '@socialtrap/core';
import type { PushSender } from './push.js';
import type { Secrets } from './secrets.js';
import type { Table } from './table.js';

/** Everything a handler reaches outside itself. Tests pass fakes. */
export interface Deps {
  table: Table;
  secrets: Secrets;
  push: PushSender;
  /** The backend's clock. */
  now(): UnixSeconds;
  /** One structured log line. Never message content or secrets. */
  log(event: string, details?: Record<string, unknown>): void;
}
