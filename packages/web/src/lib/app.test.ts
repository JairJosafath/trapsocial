import { describe, expect, it } from 'vitest';
import { MOCK_PASSWORD } from './mock/backend.js';
import { TEST_SUBSCRIPTION, testApp } from './testing.js';

describe('the session', () => {
  it('keeps the token on the phone and drops it on sign-out', async () => {
    const { app, store } = await testApp({ signedIn: false });
    expect(app.signedIn).toBe(false);
    await app.signIn(MOCK_PASSWORD);
    expect(app.signedIn).toBe(true);
    expect(store.getItem('socialtrap.token')).toBe(app.token);
    await app.signOut();
    expect(app.signedIn).toBe(false);
    expect(store.getItem('socialtrap.token')).toBeNull();
  });

  it('drops the token on a 401 anywhere, so the sign-in screen shows', async () => {
    const { app, mock, store } = await testApp();
    mock.state.sessions = [];
    expect(await app.refreshStatus()).toBeNull();
    expect(app.signedIn).toBe(false);
    expect(store.getItem('socialtrap.token')).toBeNull();
  });
});

describe('status', () => {
  it('sets the icon badge to the unseen passed messages', async () => {
    const { app, badges } = await testApp();
    const status = await app.refreshStatus();
    expect(status?.unseenPassed).toBe(5);
    expect(app.unseenPassed).toBe(5);
    expect(badges.at(-1)).toBe(5);
    expect(app.statusFailed).toBe(false);
  });

  it('polls while a screen watches, and stops with the last watcher', async () => {
    const { app } = await testApp();
    const stop = app.watchStatus();
    const stopSecond = app.watchStatus();
    await expect.poll(() => app.status?.now).toBeDefined();
    const first = app.status?.now ?? 0;
    await expect.poll(() => app.status?.now).toBeGreaterThan(first);
    stop();
    stopSecond();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stopped = app.status?.now;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(app.status?.now).toBe(stopped);
  });
});

describe('commands', () => {
  it('waits for the relay’s answer', async () => {
    const { app } = await testApp();
    const command = await app.runCommand({ type: 'whatsapp.listGroups', payload: {} });
    expect(command.status).toBe('done');
    expect(command.result?.groups).toHaveLength(3);
  });
});

describe('notifications for this phone', () => {
  it('asks the permission, subscribes and tells the backend', async () => {
    const { app, mock } = await testApp();
    expect(app.notifications).toBe('off');
    expect(await app.enableNotifications()).toBe('on');
    expect(mock.state.pushEndpoints).toEqual([TEST_SUBSCRIPTION.endpoint]);
    await app.sendTestNotification();
    await app.disableNotifications();
    expect(app.notifications).toBe('off');
    expect(mock.state.pushEndpoints).toEqual([]);
  });

  it('says blocked when the owner refuses, and unsupported where push does not exist', async () => {
    const refused = await testApp({ push: { answer: 'denied' } });
    expect(await refused.app.enableNotifications()).toBe('blocked');
    expect(refused.mock.state.pushEndpoints).toEqual([]);

    const none = await testApp({ push: { available: false } });
    expect(none.app.notifications).toBe('unsupported');
    expect(await none.app.enableNotifications()).toBe('unsupported');
  });

  it('on opening, sends the subscription again, which repairs one the backend lost', async () => {
    const { app, mock } = await testApp();
    await app.enableNotifications();
    mock.state.pushEndpoints = [];
    expect(await app.checkNotifications()).toBe('on');
    expect(mock.state.pushEndpoints).toEqual([TEST_SUBSCRIPTION.endpoint]);
  });

  it('on opening, renews a subscription the browser lost', async () => {
    const { app, mock, push } = await testApp();
    await app.enableNotifications();
    push.subscription = null;
    mock.state.pushEndpoints = [];
    expect(await app.checkNotifications()).toBe('on');
    expect(push.subscription).toEqual(TEST_SUBSCRIPTION);
    expect(mock.state.pushEndpoints).toEqual([TEST_SUBSCRIPTION.endpoint]);
  });

  it('warns when the subscription lapsed and cannot be renewed (design 5.6)', async () => {
    const { app, push } = await testApp();
    await app.enableNotifications();
    push.subscription = null;
    push.failSubscribe = true;
    expect(await app.checkNotifications()).toBe('lapsed');
    expect(app.notifications).toBe('lapsed');
  });

  it('does not ask anything on opening when notifications were never turned on', async () => {
    const { app, mock } = await testApp();
    expect(await app.checkNotifications()).toBe('off');
    expect(mock.state.pushEndpoints).toEqual([]);
  });
});
