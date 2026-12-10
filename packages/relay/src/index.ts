import { PRODUCT_NAME } from '@socialtrap/core';

/** The name this part reports in logs. */
export const SERVICE_NAME = `${PRODUCT_NAME} relay`;

export * from './api-client.js';
export * from './clock.js';
export * from './commands.js';
export * from './envelope.js';
export * from './forwarder.js';
export * from './heartbeat.js';
export * from './log.js';
export * from './pairing.js';
export * from './queue.js';
export * from './relay.js';
export * from './settings.js';
export * from './source.js';
export * from './sources/index.js';
export * from './sources/mail/account.js';
export * from './sources/mail/bookmarks.js';
export * from './sources/mail/fit.js';
export * from './sources/mail/mail-source.js';
export * from './sources/test-source.js';
export * from './version.js';
