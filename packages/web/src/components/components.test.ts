import { STARTER_RULES } from '@socialtrap/core';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import type { OnboardingState } from '../lib/onboarding.js';
import { testApp } from '../lib/testing.js';
import Inbox from './Inbox.svelte';
import MessageDetail from './MessageDetail.svelte';
import NotificationsPanel from './NotificationsPanel.svelte';
import Onboarding from './Onboarding.svelte';
import PeoplePanel from './PeoplePanel.svelte';
import RulesPanel from './RulesPanel.svelte';
import Settings from './Settings.svelte';
import WhatsAppPanel from './WhatsAppPanel.svelte';

describe('Inbox', () => {
  it('lists passed messages newest first, each with its reason', async () => {
    const { app } = await testApp();
    render(Inbox, { app, list: 'passed' });
    const list = await screen.findByRole('list', { name: 'Passed messages' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(rows[0]?.textContent).toContain('Mom · WhatsApp');
    expect(rows[0]?.textContent).toContain('person: Mom');
    expect(rows[1]?.textContent).toContain('rule: Payment reminders');
    expect(within(list).getAllByText('Not seen yet')).toHaveLength(5);
    expect(within(list).getAllByRole('link')[0]?.getAttribute('href')).toMatch(/^#\/message\//);
  });

  it('marks all seen and clears the badge', async () => {
    const { app, badges } = await testApp();
    render(Inbox, { app, list: 'passed' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Mark all seen' }));
    await waitFor(() => {
      expect(screen.queryByText('Not seen yet')).toBeNull();
    });
    expect(badges.at(-1)).toBe(0);
  });

  it('lists everything else, and says so when there is nothing', async () => {
    const { app } = await testApp();
    render(Inbox, { app, list: 'other' });
    const list = await screen.findByRole('list', { name: 'Other messages' });
    expect(list.textContent).toContain('group not allowed');
    expect(list.textContent).not.toContain('person: Mom');

    const empty = await testApp({ preset: 'fresh' });
    render(Inbox, { app: empty.app, list: 'passed' });
    expect(await screen.findByText(/Nothing has passed your filters yet/)).toBeTruthy();
  });
});

describe('MessageDetail', () => {
  it('shows the text and a button to the original app, marks it seen, and has no reply box', async () => {
    const { app } = await testApp();
    const { messages } = await app.api.listMessages({ list: 'passed' });
    const first = messages[0];
    if (!first) throw new Error('a passed message expected');
    const { container } = render(MessageDetail, { app, messageKey: first.key });

    const article = await screen.findByRole('article', { name: 'Message' });
    expect(article.textContent).toContain('Are you coming Sunday? Dad is making his soup.');
    expect(screen.getByRole('link', { name: 'Open in WhatsApp' }).getAttribute('href')).toBe(
      'https://wa.me/15550100101',
    );
    expect(screen.getByTestId('verdict').textContent).toBe('Passed: person: Mom');
    expect(container.querySelector('input, textarea, [contenteditable]')).toBeNull();
    await waitFor(() => {
      expect(app.unseenPassed).toBe(4);
    });
  });

  it('says so when the message is gone', async () => {
    const { app } = await testApp();
    render(MessageDetail, { app, messageKey: 'gone' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/no longer kept/);
  });
});

describe('Onboarding', () => {
  async function at(step: OnboardingState['step'], signedIn = true) {
    const { app } = await testApp({ preset: 'fresh', signedIn });
    const onchange = vi.fn<(next: OnboardingState) => void>();
    render(Onboarding, { app, progress: { step, finished: false }, onchange });
    return { app, onchange };
  }

  it('starts with the Add to Home Screen how-to in a browser tab', async () => {
    await at('install', false);
    expect(screen.getByTestId('step-count').textContent).toBe('Step 1 of 11');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Add to Home Screen');
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
  });

  it('asks to sign in before anything that needs a session, then goes on where it was', async () => {
    const { onchange } = await at('people', false);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sign in');
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'demo' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('People');
    });
    expect(screen.getByTestId('step-count').textContent).toBe('Step 8 of 11');
    expect(onchange).not.toHaveBeenCalled();
  });

  it('offers no skip on steps 3 and 4', async () => {
    await at('relay');
    expect(screen.getByTestId('step-count').textContent).toBe('Step 4 of 11');
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Continue anyway' })).toBeTruthy();
  });

  it.each(['email', 'social', 'whatsapp', 'people', 'groups', 'rules'] as const)(
    'lets the %s step be skipped',
    async (step) => {
      const { onchange } = await at(step);
      await fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
      expect(onchange).toHaveBeenCalledWith(expect.objectContaining({ finished: false }));
      expect(onchange.mock.lastCall?.[0].step).not.toBe(step);
    },
  );

  it('ends with a summary and finishes', async () => {
    const { onchange } = await at('done');
    await waitFor(() => {
      expect(screen.getByRole('list', { name: 'Summary' }).textContent).toContain('Not paired');
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Open my inbox' }));
    expect(onchange).toHaveBeenCalledWith({ step: 'done', finished: true });
  });
});

describe('NotificationsPanel', () => {
  it('turns notifications on and sends the test push', async () => {
    const { app, mock } = await testApp();
    const pushes: string[] = [];
    mock.onPush((payload) => pushes.push(payload.kind));
    render(NotificationsPanel, { app });
    await fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }));
    expect((await screen.findByRole('status')).textContent).toMatch(
      /test notification is on its way/,
    );
    expect(screen.getByTestId('notifications-state').textContent.trim()).toBe(
      'Notifications are on',
    );
    expect(pushes).toEqual(['test']);
  });

  it('explains what to do when the permission was refused', async () => {
    const { app } = await testApp({ push: { answer: 'denied' } });
    render(NotificationsPanel, { app });
    await fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }));
    await waitFor(() => {
      expect(screen.getByTestId('notifications-state').textContent.trim()).toBe(
        'Notifications are blocked',
      );
    });
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
  });
});

describe('WhatsAppPanel', () => {
  it('shows a pairing code to type into WhatsApp, not a QR code', async () => {
    const { app } = await testApp({ preset: 'fresh' });
    await app.api.createRelayPairing();
    const { container } = render(WhatsAppPanel, { app });
    await fireEvent.input(screen.getByLabelText(/Your WhatsApp number/), {
      target: { value: '+1 555 010 0100' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Get a pairing code' }));
    expect((await screen.findByTestId('whatsapp-code')).textContent).toBe('K7M2-PQ9X');
    expect(screen.getByText(/Link with phone number instead/)).toBeTruthy();
    expect(container.querySelector('canvas, img, svg')).toBeNull();
    await waitFor(
      () => {
        expect(screen.getByTestId('whatsapp-state').textContent.trim()).toBe('WhatsApp is linked');
      },
      { timeout: 3000 },
    );
  });

  it('asks for the country code before bothering the relay', async () => {
    const { app, mock } = await testApp({ preset: 'fresh' });
    render(WhatsAppPanel, { app });
    await fireEvent.input(screen.getByLabelText(/Your WhatsApp number/), {
      target: { value: '0612345678' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Get a pairing code' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/country code/);
    expect(mock.state.commands).toEqual([]);
  });

  it('says the relay must be paired first', async () => {
    const { app } = await testApp({ preset: 'fresh' });
    render(WhatsAppPanel, { app });
    await fireEvent.input(screen.getByLabelText(/Your WhatsApp number/), {
      target: { value: '+15550100100' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Get a pairing code' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Pair the relay first/);
  });
});

describe('PeoplePanel', () => {
  it('adds a person with an identity', async () => {
    const { app } = await testApp({ preset: 'fresh' });
    render(PeoplePanel, { app });
    await fireEvent.click(await screen.findByRole('button', { name: 'Add a person' }));
    await fireEvent.input(screen.getByLabelText('Name', { exact: true }), {
      target: { value: 'Mom' },
    });
    await fireEvent.input(screen.getByLabelText('Identity 1', { exact: true }), {
      target: { value: '+15550100101' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const list = await screen.findByRole('list', { name: 'People' });
    expect(list.textContent).toContain('WhatsApp number: +15550100101');
    expect(await app.api.listPeople()).toEqual([
      expect.objectContaining({
        name: 'Mom',
        identities: [{ platform: 'whatsapp', kind: 'id', value: '+15550100101' }],
      }),
    ]);
  });

  it('shows what is wrong instead of saving a person without a name', async () => {
    const { app } = await testApp({ preset: 'fresh' });
    render(PeoplePanel, { app });
    await fireEvent.click(await screen.findByRole('button', { name: 'Add a person' }));
    await fireEvent.submit(screen.getByRole('form', { name: 'Add a person' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /name must be a non-empty string/,
    );
    expect(await app.api.listPeople()).toEqual([]);
  });
});

describe('RulesPanel', () => {
  it('offers the starter rules; switching one on adds it, switched on', async () => {
    const { app } = await testApp({ preset: 'fresh' });
    render(RulesPanel, { app });
    const starters = await screen.findByRole('list', { name: 'Starter rules' });
    expect(within(starters).getAllByRole('listitem')).toHaveLength(STARTER_RULES.length);
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Sign-in codes switched on' }));
    const rules = await screen.findByRole('list', { name: 'Rules' });
    expect(rules.textContent).toContain('Sign-in codes');
    expect(await app.api.listRules()).toEqual([
      expect.objectContaining({ name: 'Sign-in codes', enabled: true }),
    ]);
    expect(
      within(screen.getByRole('list', { name: 'Starter rules' })).getAllByRole('listitem'),
    ).toHaveLength(STARTER_RULES.length - 1);
  });

  it('tests a rule being edited and says what it would add', async () => {
    const { app } = await testApp();
    render(RulesPanel, { app });
    await fireEvent.click(await screen.findByRole('button', { name: 'Add a rule' }));
    await fireEvent.input(screen.getByLabelText('Name', { exact: true }), {
      target: { value: 'Deals' },
    });
    await fireEvent.input(screen.getByLabelText('Value of condition 1'), {
      target: { value: 'unsubscribe' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    const result = await screen.findByRole('region', { name: 'Test result' });
    expect(result.textContent).toMatch(/1 of \d+\s+messages match/);
    expect(result.textContent).toContain('This rule would add it');
    expect(await app.api.listRules()).toHaveLength(1);
  });

  it('switches a rule off and moves it', async () => {
    const { app } = await testApp();
    await app.api.createRule({
      ...(STARTER_RULES[1] ?? { name: 'x', enabled: false, match: 'all', conditions: [] }),
    });
    render(RulesPanel, { app });
    await fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Payment reminders switched on' }),
    );
    await waitFor(async () => {
      expect((await app.api.listRules())[0]?.enabled).toBe(false);
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Move Sign-in codes up' }));
    await waitFor(async () => {
      expect((await app.api.listRules()).map((rule) => rule.name)).toEqual([
        'Sign-in codes',
        'Payment reminders',
      ]);
    });
  });
});

describe('Settings', () => {
  it('lists every part the design names, and signs out', async () => {
    const { app } = await testApp();
    const onsetup = vi.fn();
    render(Settings, { app, section: undefined, onsetup });
    const menu = screen.getByRole('list', { name: 'Settings' });
    expect(
      within(menu)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      '#/settings/people',
      '#/settings/groups',
      '#/settings/rules',
      '#/settings/connections',
      '#/settings/social',
      '#/settings/notifications',
    ]);
    await fireEvent.click(screen.getByRole('button', { name: 'Walk through setup again' }));
    expect(onsetup).toHaveBeenCalledOnce();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out of this phone' }));
    await waitFor(() => {
      expect(app.signedIn).toBe(false);
    });
  });

  it('shows the relay, WhatsApp and mail with unlinking under status', async () => {
    const { app } = await testApp();
    render(Settings, { app, section: 'connections', onsetup: () => undefined });
    await waitFor(() => {
      expect(screen.getByTestId('relay-state').textContent.trim()).toBe('The relay is online');
    });
    expect(screen.getByTestId('whatsapp-state').textContent.trim()).toBe('WhatsApp is linked');
    expect(screen.getAllByRole('button', { name: 'Unlink' })).toHaveLength(2);
  });
});
