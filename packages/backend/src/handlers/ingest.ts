/**
 * Lambda entry point: ingest (`POST /relay/envelopes`). The same router as
 * the app API; it is its own function because it takes large bodies and
 * must not compete with the app for memory or time.
 */
import {
  fromLambdaEvent,
  toLambdaResult,
  type LambdaHttpEvent,
  type LambdaHttpResult,
} from '../http.js';
import { handleRequest } from '../router.js';
import { runtimeDeps } from '../runtime.js';

export async function handler(event: LambdaHttpEvent): Promise<LambdaHttpResult> {
  return toLambdaResult(await handleRequest(runtimeDeps(), fromLambdaEvent(event)));
}
