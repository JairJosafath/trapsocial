import type { ConnectionReport } from '@socialtrap/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Harness, PHONE, ready } from './testing/harness.js';
import { runWatchdog } from './watch.js';

let h: Harness;
const titles = () => h.push.payloads.map((payload) => payload.title);
const failedMail: ConnectionReport = {
  source: 'email',
  account: 'owner@example.com',
  state: 'failed',
  since: 1_765_295_000,
  error: { code: 'authFailed', message: 'The mail server refused the password.' },
};

beforeEach(async () => {
  h = await ready();
  await h.subscribe();
});

describe('the watchdog: the relay goes quiet', () => {
  it('says nothing while heartbeats arrive', async () => {
    await h.heartbeat();
    h.advance(600);
    expect(await runWatchdog(h.deps)).toEqual({ paired: true, quiet: false, alerted: false });
    expect(h.push.sent).toEqual([]);
  });

  it('pushes once when the last heartbeat is more than 10 minutes old', async () => {
    await h.heartbeat();
    h.advance(601);
    expect(await runWatchdog(h.deps)).toEqual({ paired: true, quiet: true, alerted: true });
    expect(h.push.payloads).toEqual([
      {
        kind: 'alert',
        title: 'The relay has gone quiet',
        body: 'Nothing heard from the Raspberry Pi for 10 minutes. Messages are delayed until it is back.',
        unseenPassed: 0,
      },
    ]);

    h.advance(300);
    expect(await runWatchdog(h.deps)).toEqual({ paired: true, quiet: true, alerted: false });
    expect(h.push.sent).toHaveLength(1);
  });

  it('reminds once a day while the relay stays quiet', async () => {
    await h.heartbeat();
    h.advance(601);
    await runWatchdog(h.deps);
    h.advance(24 * 60 * 60);
    await runWatchdog(h.deps);
    expect(h.push.sent).toHaveLength(2);
    expect(h.push.payloads[1]?.body).toContain('24 hours');
  });

  it('pushes again when the relay came back and went quiet again', async () => {
    await h.heartbeat();
    h.advance(601);
    await runWatchdog(h.deps);
    await h.heartbeat();
    await runWatchdog(h.deps);
    expect(h.push.sent).toHaveLength(1);
    h.advance(601);
    await runWatchdog(h.deps);
    expect(titles()).toEqual(['The relay has gone quiet', 'The relay has gone quiet']);
  });

  it('counts from the pairing when a paired relay never sent a heartbeat', async () => {
    h.advance(601);
    expect((await runWatchdog(h.deps)).alerted).toBe(true);
  });

  it('says nothing when no relay was ever paired', async () => {
    h = new Harness();
    await h.signIn();
    await h.subscribe();
    h.advance(100_000);
    expect(await runWatchdog(h.deps)).toEqual({ paired: false, quiet: false, alerted: false });
    expect(h.push.sent).toEqual([]);
  });

  it('tries again at the next run when the push reached no phone', async () => {
    await h.heartbeat();
    h.push.outcomes.set(PHONE.endpoint, 'failed');
    h.advance(601);
    expect((await runWatchdog(h.deps)).alerted).toBe(false);
    h.push.outcomes.clear();
    h.advance(300);
    expect((await runWatchdog(h.deps)).alerted).toBe(true);
  });

  it('expires commands nobody answered', async () => {
    await h.ok('createCommand', {
      body: {
        type: 'mail.link',
        payload: {
          address: 'owner@example.com',
          host: 'imap.example.com',
          port: 993,
          username: 'o',
          password: 'p',
        },
      },
    });
    h.advance(301);
    await runWatchdog(h.deps);
    expect(h.table.dump().filter((item) => item.pk === 'MAIL')).toEqual([]);
  });
});

describe('a connection the relay reports as down', () => {
  it('pushes once, naming it, when a connection becomes failed', async () => {
    await h.heartbeat([{ ...failedMail, state: 'connecting' }]);
    expect(h.push.sent).toEqual([]);

    await h.heartbeat([failedMail]);
    expect(h.push.payloads).toEqual([
      {
        kind: 'alert',
        title: 'Mail owner@example.com stopped working',
        body: 'The mail server refused the password.',
        unseenPassed: 0,
      },
    ]);
    await h.heartbeat([failedMail]);
    await runWatchdog(h.deps);
    expect(h.push.sent).toHaveLength(1);
  });

  it('pushes again when it failed again after working', async () => {
    await h.heartbeat([failedMail]);
    await h.heartbeat([{ ...failedMail, state: 'connected', since: failedMail.since + 60 }]);
    await h.heartbeat([{ ...failedMail, since: failedMail.since + 120 }]);
    expect(h.push.sent).toHaveLength(2);
  });

  it('names each failed connection in its own push', async () => {
    const whatsapp: ConnectionReport = {
      source: 'whatsapp',
      account: '+15550199999',
      state: 'failed',
      since: 1_765_295_100,
    };
    await h.heartbeat([
      failedMail,
      whatsapp,
      { ...whatsapp, source: 'matrix', account: 'linkedin' },
    ]);
    expect(titles()).toEqual([
      'Mail owner@example.com stopped working',
      'WhatsApp stopped working',
      'Bridge linkedin stopped working',
    ]);
    expect(h.push.payloads[1]?.body).toBe(
      'Open SocialTrap to see what happened and link it again.',
    );
  });

  it('is pushed by the watchdog when the push at the heartbeat reached no phone', async () => {
    h.push.outcomes.set(PHONE.endpoint, 'failed');
    await h.heartbeat([failedMail]);
    h.push.outcomes.clear();
    await runWatchdog(h.deps);
    expect(titles()).toEqual(['Mail owner@example.com stopped working']);
    await runWatchdog(h.deps);
    expect(h.push.sent).toHaveLength(1);
  });
});
