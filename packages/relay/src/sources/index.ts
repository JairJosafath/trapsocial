/**
 * The relay's source list. A step that adds a source (mail in step 6,
 * WhatsApp in step 7) adds it here.
 */
import type { Source } from '../source.js';
import { MailSource } from './mail/mail-source.js';
import { TestSource } from './test-source.js';
import { WhatsAppSource } from './whatsapp/whatsapp-source.js';

export type Environment = Readonly<Record<string, string | undefined>>;

/** The sources this relay runs, given its environment variables. */
export function createSources(env: Environment): Source[] {
  // Mail over IMAP: always on. It holds no connection until an account is linked.
  // WhatsApp through Baileys: always on. It holds no connection until it is paired.
  const sources: Source[] = [new MailSource(), new WhatsAppSource()];

  // Development only: made-up items every so many seconds.
  const testSeconds = Number(env['SOCIALTRAP_TEST_SOURCE_SECONDS']);
  if (Number.isFinite(testSeconds) && testSeconds > 0) {
    sources.push(new TestSource({ intervalSeconds: testSeconds }));
  }

  return sources;
}
