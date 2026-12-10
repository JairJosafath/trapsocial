/** Lambda entry point: the watchdog, run on a schedule (design 5.6). */
import { runtimeDeps } from '../runtime.js';
import { runWatchdog, type WatchdogReport } from '../watch.js';

export async function handler(): Promise<WatchdogReport> {
  const deps = runtimeDeps();
  const report = await runWatchdog(deps);
  deps.log('watchdog', { ...report });
  return report;
}
