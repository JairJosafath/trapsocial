import { expect, test, type Page } from '@playwright/test';

/** The titles of the notifications the service worker is showing. */
async function notificationTitles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.getNotifications()).map((notification) => notification.title);
  });
}

async function expectStep(page: Page, number: number, title: string) {
  await expect(page.getByTestId('step-count')).toHaveText(`Step ${String(number)} of 11`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
}

const next = (page: Page) => page.getByRole('button', { name: 'Continue', exact: true }).click();

test('the onboarding walks through all eleven steps and ends in a working inbox', async ({
  page,
}) => {
  await page.goto('/');

  // 1. Add to Home Screen: shown because this is a browser tab.
  await expectStep(page, 1, 'Add to Home Screen');
  await expect(page.getByText('Tap the Share button')).toBeVisible();
  await page.getByRole('button', { name: 'Continue in the browser' }).click();

  // 2. Sign in: the single owner account.
  await expectStep(page, 2, 'Sign in');
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('That is not the password.');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();

  // 3. Notifications: asks the permission and sends a test push.
  await expectStep(page, 3, 'Turn on notifications');
  await expect(page.getByTestId('notifications-state')).toHaveText('Notifications are off');
  await page.getByRole('button', { name: 'Turn on notifications' }).click();
  await expect(page.getByTestId('notifications-state')).toHaveText('Notifications are on');
  await expect(page.getByRole('status')).toContainText('A test notification is on its way');
  await expect.poll(() => notificationTitles(page)).toContain('SocialTrap');
  await next(page);

  // 4. Relay: shows whether the Raspberry Pi is online; pairing with a code.
  await expectStep(page, 4, 'Relay');
  await expect(page.getByTestId('relay-state')).toHaveText('No relay is paired yet');
  await page.getByRole('button', { name: 'Show a pairing code' }).click();
  await expect(page.getByTestId('relay-code')).toHaveText('K7M2PQ9X');
  await expect(page.getByTestId('relay-state')).toHaveText('The relay is online');
  await next(page);

  // 5. Email: address and app password, live status, a refusal, then linked.
  await expectStep(page, 5, 'Email');
  await page.getByLabel('Email address').fill('owner@mail.example');
  await expect(page.getByText('Another provider')).toBeVisible();
  await page.getByLabel('App password').fill('wrong');
  await page.getByLabel('IMAP server').fill('imap.mail.example');
  await page.getByRole('button', { name: 'Link this account' }).click();
  await expect(page.getByRole('status')).toContainText('Waiting');
  await expect(page.getByRole('alert')).toHaveText(
    'The mail server refused the address or password.',
  );
  await page.getByLabel('App password').fill('made-up-app-password');
  await page.getByRole('button', { name: 'Link this account' }).click();
  await expect(page.getByRole('status')).toHaveText('owner@mail.example is linked.');
  await expect(page.getByTestId('connection')).toContainText('owner@mail.example');
  await expect(page.getByRole('button', { name: 'Add another account' })).toBeVisible();
  await next(page);

  // 6. LinkedIn, Facebook, Instagram: the checklist.
  await expectStep(page, 6, 'LinkedIn, Facebook, Instagram');
  const linkedin = page.getByRole('region', { name: 'LinkedIn' });
  await linkedin.getByRole('checkbox').check();
  await linkedin.getByLabel('They go to').selectOption('owner@mail.example');
  await next(page);

  // 7. WhatsApp: a pairing code, never a QR code.
  await expectStep(page, 7, 'WhatsApp');
  await expect(page.getByTestId('whatsapp-state')).toHaveText('WhatsApp is not linked');
  await page.getByLabel('Your WhatsApp number').fill('+1 555 010 0100');
  await page.getByRole('button', { name: 'Get a pairing code' }).click();
  await expect(page.getByTestId('whatsapp-code')).toHaveText('K7M2-PQ9X');
  await expect(page.getByText('Link with phone number instead')).toBeVisible();
  await expect(page.locator('canvas, img')).toHaveCount(0);
  // The pretend owner types the code into WhatsApp a few seconds later.
  await expect(page.getByTestId('whatsapp-state')).toHaveText('WhatsApp is linked', {
    timeout: 20_000,
  });
  await next(page);

  // 8. People: the first person and an identity.
  await expectStep(page, 8, 'People');
  await page.getByRole('button', { name: 'Add a person' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Mom');
  await page.getByLabel('Identity 1', { exact: true }).fill('+15550100101');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('list', { name: 'People' })).toContainText('Mom');
  await next(page);

  // 9. Groups: switch on the groups that may notify.
  await expectStep(page, 9, 'Groups');
  const groups = page.getByRole('list', { name: 'Groups' });
  await expect(groups.getByRole('listitem')).toHaveCount(3);
  await groups.getByRole('listitem').filter({ hasText: 'Family' }).getByRole('checkbox').check();
  await next(page);

  // 10. Rules: a starter rule switched on, opened and tested.
  await expectStep(page, 10, 'Rules');
  await page.getByRole('checkbox', { name: 'Payment reminders switched on' }).check();
  await expect(page.getByRole('list', { name: 'Rules', exact: true })).toContainText(
    'Payment reminders',
  );
  await page.getByRole('button', { name: 'Edit Payment reminders' }).click();
  await page.getByLabel('Look back').selectOption('30');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Test result' })).toContainText(
    /1 of \d+ messages match/,
  );
  await expect(page.getByRole('region', { name: 'Test result' })).toContainText(
    'This rule would add it',
  );
  await page.getByRole('button', { name: 'Cancel' }).click();
  await next(page);

  // 11. Done: a status light per connection.
  await expectStep(page, 11, 'Done');
  const summary = page.getByRole('list', { name: 'Summary' });
  await expect(summary).toContainText('Notifications on this phone');
  await expect(summary).toContainText('Relay');
  await expect(summary).toContainText('WhatsApp · +15550100100');
  await expect(summary).toContainText('Email · owner@mail.example');
  await expect(summary.locator('.light.ok')).toHaveCount(4);
  await page.getByRole('button', { name: 'Open my inbox' }).click();

  // New messages are filtered by what was just set up.
  const passed = page.getByRole('list', { name: 'Passed messages' });
  await expect(passed).toContainText('Mom · WhatsApp');
  await expect(passed).toContainText('person: Mom');
  await expect(passed).toContainText('Northwind Bank · Email');
  await expect(passed).toContainText('rule: Payment reminders');
  await expect.poll(() => notificationTitles(page)).toContain('Mom · WhatsApp');

  // Setup is remembered: a reload opens the inbox, not step 1.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Passed');
});

test('every step from 5 on can be skipped, and is reachable from Settings later', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue in the browser' }).click();
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();

  // Steps 1 to 4 offer no skip.
  await expectStep(page, 3, 'Turn on notifications');
  await expect(page.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue without' }).click();
  await expectStep(page, 4, 'Relay');
  await expect(page.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue anyway' }).click();

  const skippable = [
    'Email',
    'LinkedIn, Facebook, Instagram',
    'WhatsApp',
    'People',
    'Groups',
    'Rules',
  ];
  for (const [index, title] of skippable.entries()) {
    await expectStep(page, 5 + index, title);
    await page.getByRole('button', { name: 'Skip for now' }).click();
  }
  await expectStep(page, 11, 'Done');
  await expect(page.getByRole('list', { name: 'Summary' })).toContainText('Not linked');
  await page.getByRole('button', { name: 'Open my inbox' }).click();

  await expect(page.getByText('Nothing has passed your filters yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'No relay is paired yet.' })).toBeVisible();

  // The same screens, later, from Settings.
  await page.getByRole('link', { name: 'Settings' }).click();
  const menu = page.getByRole('list', { name: 'Settings' });
  await menu.getByRole('link', { name: /Status and linking/ }).click();
  await expect(page.getByRole('region', { name: 'Relay' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'WhatsApp' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Link a mail account' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Settings' }).click();
  for (const [link, proof] of [
    [/^People/, 'Add a person'],
    [/^Groups/, 'Fetch my groups from WhatsApp'],
    [/^Rules/, 'Add a rule'],
    [/^Notifications/, 'Turn on notifications'],
  ] as const) {
    await menu.getByRole('link', { name: link }).click();
    await expect(page.getByRole('button', { name: proof })).toBeVisible();
    await page.getByRole('link', { name: 'Back to Settings' }).click();
  }
  await menu.getByRole('link', { name: /^LinkedIn, Facebook, Instagram/ }).click();
  await expect(page.getByRole('region', { name: 'Instagram' })).toBeVisible();
});
