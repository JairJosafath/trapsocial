import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import type { PushPayload } from '@socialtrap/core';
import { describe, expect, it, vi } from 'vitest';
import { WebPushError, generateRequestDetails, type sendNotification } from 'web-push';
import { WebPushSender } from './push-webpush.js';
import type { PushTarget } from './push.js';
import { Secrets } from './secrets.js';
import { MemorySecretStore } from './testing/harness.js';

const PAYLOAD: PushPayload = { kind: 'test', title: 'SocialTrap', body: 'Hello', unseenPassed: 0 };
const ORIGIN = 'https://abc123.execute-api.eu-west-1.amazonaws.com';

/** A subscription as a browser makes one: its own P-256 key and a 16-byte secret. */
function phone(): PushTarget {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: 'https://push.example.com/send/abc',
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };
}

const fakeSend = () => vi.fn<typeof sendNotification>();

describe('the Web Push sender', () => {
  it('builds a request the push service will accept: encrypted body, VAPID signed with our key', async () => {
    const secrets = new Secrets(new MemorySecretStore());
    const keys = await secrets.vapidKeys();
    const target = phone();
    const send = fakeSend().mockResolvedValue({ statusCode: 201, body: '', headers: {} });

    const sender = new WebPushSender(secrets, ORIGIN, () => undefined, send);
    expect(await sender.send(target, PAYLOAD)).toBe('sent');
    const [subscription, body, options] = send.mock.calls[0] ?? [];
    expect(subscription).toEqual(target);
    expect(body).toBe(JSON.stringify(PAYLOAD));

    // The library itself turns those arguments into the HTTP request; this
    // checks that request against RFC 8291 and RFC 8292.
    const details = generateRequestDetails(target, JSON.stringify(PAYLOAD), options);
    expect(details.endpoint).toBe(target.endpoint);
    expect(details.headers).toMatchObject({
      'Content-Encoding': 'aes128gcm',
      TTL: 86400,
      Urgency: 'high',
    });
    expect(details.body.toString('utf8')).not.toContain('Hello');

    const authorization = String(details.headers['Authorization']);
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(authorization);
    const [, header = '', claims = '', signature = '', k = ''] = match ?? [];
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'))).toMatchObject({
      aud: 'https://push.example.com',
      sub: ORIGIN,
    });
    const point = Buffer.from(keys.publicKey, 'base64url');
    const publicKey = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });

  it('reports a subscription the push service no longer knows as gone', async () => {
    const send = fakeSend();
    const sender = new WebPushSender(
      new Secrets(new MemorySecretStore()),
      ORIGIN,
      () => undefined,
      send,
    );
    for (const status of [404, 410]) {
      send.mockRejectedValueOnce(
        new WebPushError('gone', status, {}, '', 'https://push.example.com/send/abc'),
      );
      expect(await sender.send(phone(), PAYLOAD)).toBe('gone');
    }
  });

  it('reports anything else as failed, without throwing', async () => {
    const logged: string[] = [];
    const send = fakeSend()
      .mockRejectedValueOnce(new WebPushError('busy', 503, {}, '', 'https://push.example.com/x'))
      .mockRejectedValueOnce(new Error('socket hang up'));
    const sender = new WebPushSender(
      new Secrets(new MemorySecretStore()),
      ORIGIN,
      (event) => logged.push(event),
      send,
    );
    expect(await sender.send(phone(), PAYLOAD)).toBe('failed');
    expect(await sender.send(phone(), PAYLOAD)).toBe('failed');
    expect(logged).toEqual(['push.failed', 'push.failed']);
  });
});
