import { PRODUCT_NAME } from '@socialtrap/core';

/** The name this part reports in logs. */
export const SERVICE_NAME = `${PRODUCT_NAME} backend`;

export type { Deps } from './deps.js';
export { handleRequest, matchRoute } from './router.js';
export { ingest } from './ingest.js';
export { runWatchdog } from './watch.js';
export { serveSite } from './site.js';
export { hashPassword, verifyPassword } from './password.js';
export type { HttpRequest, HttpResponse } from './http.js';
export type { PushSender } from './push.js';
export type { Table } from './table.js';
