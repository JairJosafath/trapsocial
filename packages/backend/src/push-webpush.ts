import type { PushPayload } from '@socialtrap/core';
import { WebPushError, sendNotification } from 'web-push';
import type { PushOutcome, PushSender, PushTarget } from './push.js';
import type { Secrets } from './secrets.js';

type SendNotification = typeof sendNotification;

/** How long a push service keeps a push for a phone that is offline. */
const TTL_SECONDS = 24 * 60 * 60;

/**
 * Web Push (RFC 8030) with VAPID (RFC 8292) and encrypted payloads
 * (RFC 8291), through the open-source `web-push` library.
 */
export class WebPushSender implements PushSender {
  /**
   * @param subject Who runs this sender, as RFC 8292 wants it: an `https:`
   *   or `mailto:` URL. The backend uses the web app's address.
   */
  constructor(
    private readonly secrets: Secrets,
    private readonly subject: string,
    private readonly log: (event: string, details?: Record<string, unknown>) => void,
    /** The library's sender; tests pass their own, so nothing leaves the machine. */
    private readonly sendPush: SendNotification = sendNotification,
  ) {}

  async send(target: PushTarget, payload: PushPayload): Promise<PushOutcome> {
    try {
      const keys = await this.secrets.vapidKeys();
      await this.sendPush(target, JSON.stringify(payload), {
        vapidDetails: { subject: this.subject, ...keys },
        TTL: TTL_SECONDS,
        urgency: 'high',
      });
      return 'sent';
    } catch (error) {
      const status = error instanceof WebPushError ? error.statusCode : undefined;
      if (status === 404 || status === 410) return 'gone';
      this.log('push.failed', {
        status,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'failed';
    }
  }
}
