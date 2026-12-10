/** Lambda entry point: the app API, and the relay's endpoints other than ingest. */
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
