import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminToken, api } from './admin-session';
import { seedOrderingBranch, signIn } from './helpers';

/**
 * Support tickets (T-SUPPORT-002): the owner opens one in the portal, support answers through the
 * real admin API with a reply and an internal note, and the owner reads the reply only.
 */
test('the owner opens a ticket, reads the reply and answers it', async ({ page }) => {
  test.setTimeout(90_000);
  const password = 'support owner passphrase 1';
  const branch = await seedOrderingBranch(password);
  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: 'Support' }).click();
  await expect(page.getByTestId('tickets-empty')).toBeVisible();

  await test.step('open a ticket', async () => {
    await page.getByRole('button', { name: 'New ticket' }).click();
    await page.getByLabel('What is it about?').selectOption('ACCOUNT');
    await page.getByLabel('Subject').fill('Change the branch phone');
    await page.getByLabel('Message').fill('Please tell me how to change it.');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('heading', { name: 'Change the branch phone' })).toBeVisible();
    await expect(page.getByTestId('ticket-status')).toHaveAttribute('data-status', 'OPEN');
  });
  const ticketId = new URL(page.url()).pathname.split('/').pop() as string;

  await test.step('support replies and leaves a note', async () => {
    const token = await adminToken();
    for (const [visibility, body] of [
      ['INTERNAL', 'Owner verified by phone'],
      ['PUBLIC', 'You can change it on the branch page.'],
    ]) {
      await api(
        'POST',
        `/admin/support/tickets/${ticketId}/messages`,
        { body, visibility },
        token,
        {
          'idempotency-key': randomUUID(),
        },
      );
    }
    await page.reload();
  });

  await test.step('only the public reply is shown, and the owner answers', async () => {
    const thread = page.getByTestId('ticket-messages');
    await expect(thread).toContainText('You can change it on the branch page.');
    await expect(thread).not.toContainText('Owner verified by phone');
    await page.getByLabel('Your reply').fill('Thank you, done.');
    await page.getByRole('button', { name: 'Send reply' }).click();
    await expect(thread).toContainText('Thank you, done.');
    await expect(page.getByLabel('Your reply')).toHaveValue('');
  });

  await test.step('the ticket is on the list', async () => {
    await page.getByRole('link', { name: '← All tickets' }).click();
    await expect(page.getByTestId('tickets')).toContainText('Change the branch phone');
  });
});
