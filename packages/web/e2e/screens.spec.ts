import { expect, test, type Page } from '@playwright/test';

/** A phone that finished setup earlier, with everything linked and messages stored. */
async function openSetUp(page: Page) {
  await page.addInitScript(() => {
    if (window.localStorage.getItem('socialtrap.onboarding') === null) {
      window.localStorage.setItem('socialtrap.demo.preset', 'linked');
      window.localStorage.setItem(
        'socialtrap.onboarding',
        JSON.stringify({ step: 'done', finished: true }),
      );
    }
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Passed');
}

test('Passed lists what notified, with reasons, and a message opens in its app', async ({
  page,
}) => {
  await openSetUp(page);

  const passed = page.getByRole('list', { name: 'Passed messages' });
  const rows = passed.getByRole('listitem');
  await expect(rows).toHaveCount(5);
  // Newest first.
  await expect(rows.nth(0)).toContainText('Mom · WhatsApp');
  await expect(rows.nth(0)).toContainText('Are you coming Sunday?');
  await expect(rows.nth(0)).toContainText('person: Mom');
  await expect(rows.nth(1)).toContainText('Northwind Bank · Email');
  await expect(rows.nth(1)).toContainText('rule: Payment reminders');
  await expect(passed).toContainText('Mom in Family · WhatsApp');
  await expect(passed).toContainText('Missed call');
  await expect(page.getByTestId('unseen-count')).toHaveText('5');
  await expect(page.getByLabel('Status')).toContainText('Relay');

  // Message detail: the text, the reason, a way out to the original app, and no reply box.
  await rows.nth(0).getByRole('link').click();
  const message = page.getByRole('article', { name: 'Message' });
  await expect(message).toContainText('Are you coming Sunday? Dad is making his soup.');
  await expect(page.getByTestId('verdict')).toHaveText('Passed: person: Mom');
  await expect(page.getByRole('link', { name: 'Open in WhatsApp' })).toHaveAttribute(
    'href',
    'https://wa.me/15550100101',
  );
  await expect(page.locator('input, textarea, [contenteditable]')).toHaveCount(0);

  // Opening it marked it seen.
  await page.getByRole('link', { name: 'Back to the list' }).click();
  await expect(page.getByTestId('unseen-count')).toHaveText('4');
  await page.getByRole('button', { name: 'Mark all seen' }).click();
  await expect(page.getByTestId('unseen-count')).toHaveCount(0);
});

test('Everything else lists what did not pass', async ({ page }) => {
  await openSetUp(page);
  await page.getByRole('link', { name: 'Everything else' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Everything else');

  const other = page.getByRole('list', { name: 'Other messages' });
  await expect(other).toContainText('Priya in Book club · WhatsApp');
  await expect(other).toContainText('group not allowed');
  await expect(other).toContainText('Weekly Deals · Email');
  await expect(other).toContainText('no match');
  await expect(other).not.toContainText('Are you coming Sunday?');

  // A long mail is cut in the list and whole on its own screen.
  await other.getByRole('link').filter({ hasText: 'Alex Kim' }).click();
  await expect(page.getByRole('article', { name: 'Message' })).toContainText('Love to everyone.');
  await expect(page.getByTestId('verdict')).toHaveText('Did not pass: no match');
});

test('Settings: people, groups, rules with the rule test, status with unlinking', async ({
  page,
}) => {
  await openSetUp(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const menu = page.getByRole('list', { name: 'Settings' });
  const back = () => page.getByRole('link', { name: 'Back to Settings' }).click();

  // People and their identities.
  await menu.getByRole('link', { name: /^People/ }).click();
  await page.getByRole('button', { name: /Mom/ }).click();
  await page.getByRole('button', { name: '+ Add another identity' }).click();
  await page.getByLabel('Kind of identity 2').selectOption({ label: 'Email address' });
  await page.getByLabel('Identity 2', { exact: true }).fill('mom@family.example');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('list', { name: 'People' })).toContainText(
    'Email address: mom@family.example',
  );
  await back();

  // Allowed groups.
  await menu.getByRole('link', { name: /^Groups/ }).click();
  const groups = page.getByRole('list', { name: 'Groups' });
  await expect(
    groups.getByRole('listitem').filter({ hasText: 'Family' }).getByRole('checkbox'),
  ).toBeChecked();
  const bookClub = groups.getByRole('listitem').filter({ hasText: 'Book club' });
  await bookClub.getByRole('checkbox').check();
  await page.reload();
  await expect(bookClub.getByRole('checkbox')).toBeChecked();
  await back();

  // Rules: a new one, tested, saved, reordered.
  await menu.getByRole('link', { name: /^Rules/ }).click();
  await page.getByRole('button', { name: 'Add a rule' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Codes');
  await page.getByLabel('Field of condition 1').selectOption({ label: 'Subject' });
  await page.getByLabel('Value of condition 1').fill('verification code');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Test result' })).toContainText(
    /1 of \d+ messages match/,
  );
  await page.getByRole('button', { name: 'Save' }).click();
  const rules = page.getByRole('list', { name: 'Rules', exact: true }).getByRole('listitem');
  await expect(rules).toHaveCount(2);
  await expect(rules.nth(1)).toContainText('Codes');
  await page.getByRole('button', { name: 'Move Codes up' }).click();
  await expect(rules.nth(0)).toContainText('Codes');
  await back();

  // Status of the relay and each connection, and unlinking.
  await menu.getByRole('link', { name: /Status and linking/ }).click();
  await expect(page.getByTestId('relay-state')).toHaveText('The relay is online');
  await expect(page.getByTestId('whatsapp-state')).toHaveText('WhatsApp is linked');
  const mail = page.getByRole('region', { name: 'Linked mail accounts' });
  await expect(mail).toContainText('owner@mail.example');
  await mail.getByRole('button', { name: 'Unlink' }).click();
  await mail.getByRole('button', { name: 'Yes, unlink' }).click();
  await expect(mail).toHaveCount(0);
  await back();

  // Signing out of this phone.
  await page.getByRole('button', { name: 'Sign out of this phone' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
});

test('the app installs to the home screen and opens without a connection', async ({
  page,
  context,
}) => {
  await openSetUp(page);

  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    return (await fetch(link?.href ?? '')).json() as Promise<{
      display: string;
      icons: { src: string }[];
    }>;
  });
  expect(manifest.display).toBe('standalone');
  for (const icon of manifest.icons) {
    expect((await page.request.get(`/${icon.src}`)).ok()).toBe(true);
  }
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);

  // The service worker has the app shell: a reload works offline.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Passed');
  await expect(page.getByRole('list', { name: 'Passed messages' })).toContainText('Mom');
});
