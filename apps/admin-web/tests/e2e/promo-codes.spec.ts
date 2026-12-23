import { expect, test } from '@playwright/test';
import { api, seedDeliveryBranch } from './delivery-seed';
import { createFinanceStaff, financeSignIn } from './finance-seed';
import { seedingAdmin } from './refunds-seed';

/** "2026-12-23T14:00" in the market's zone (Asia/Aden, UTC+3 all year), `days` from now. */
const adenWallTime = (days: number) =>
  new Date(Date.now() + days * 86_400_000 + 3 * 3_600_000).toISOString().slice(0, 16);

/**
 * A platform promo code (ADR-0048): one person drafts it, and above the own-approval budget
 * another activates it. The market's limits come from the policy the page links to.
 */
test('a promo code is drafted by one person and approved by another', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const admin = await seedingAdmin();
  const branch = await seedDeliveryBranch();
  const drafter = await createFinanceStaff('code-drafter', 'SUPER_ADMIN');
  const approver = await createFinanceStaff('code-approver');
  const code = `E2E${Date.now().toString(36).toUpperCase()}`;
  await financeSignIn(page, drafter);
  const form = page.getByTestId('new-code');

  await test.step('the page says what is missing and links to the policy', async () => {
    await page.getByRole('link', { name: 'Promo codes' }).click();
    await form.getByLabel('Market').selectOption(branch.marketId);
    await expect(form.getByTestId('limits-missing')).toContainText('no limits for promo codes');
    await form.getByRole('link', { name: 'Set them in the policy editor' }).click();
    await expect(page).toHaveURL(new RegExp(`subjectId=${branch.marketId}`));
    await api(
      'PUT',
      `/admin/policies/promotions.limits/scopes/MARKET?subjectId=${branch.marketId}`,
      {
        value: {
          maxCodeBudget: { amountMinor: '10000000', currency: 'YER' },
          ownApprovalMaxBudget: { amountMinor: '100000', currency: 'YER' },
        },
        reason: 'E2E code limits',
        expectedRevision: 0,
      },
      admin,
    );
  });

  await test.step('the draft is saved and its drafter cannot activate it', async () => {
    await page.goto('/promo-codes');
    await form.getByLabel('Market').selectOption(branch.marketId);
    await form.getByLabel('Code (4 to 20 letters and digits)').fill(code.toLowerCase());
    await form.getByLabel('Name customers see').fill('Welcome');
    await form.getByLabel('Percent off').fill('10');
    await form.getByLabel('Starts').fill(adenWallTime(-1));
    await form.getByLabel('Ends').fill(adenWallTime(7));
    await form.getByLabel('Budget (YER)').fill('5,000');
    await form.getByRole('button', { name: 'Save draft' }).click();
    await page.getByTestId(`code-${code}`).getByRole('link', { name: code }).click();
    await expect(page.getByTestId('approver-rule')).toContainText('1,000.00 YER');
    await page.getByTestId('action-activate').click();
    await page.getByLabel('Reason (recorded)').fill('Launch campaign');
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByRole('alert')).toContainText('Another person must approve');
  });

  const context = await browser.newContext();
  await context.addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  const second = await context.newPage();

  await test.step('another person activates it', async () => {
    await financeSignIn(second, approver);
    await second.goto(page.url());
    await second.getByTestId('action-activate').click();
    await second.getByLabel('Reason (recorded)').fill('Checked the budget');
    await second.getByRole('button', { name: 'Confirm' }).click();
    await expect(second.getByTestId('code-status')).toHaveText('Active');
    await expect(second.getByTestId('action-pause')).toHaveCount(0);
  });

  await test.step('a budget this large is never reached by raising', async () => {
    await second.getByTestId('action-raise').click();
    await second.getByLabel('New budget (YER)').fill('6,000');
    await second.getByLabel('Reason (recorded)').fill('More orders expected');
    await second.getByRole('button', { name: 'Confirm' }).click();
    await expect(second.getByRole('alert')).toContainText('Make a new code');
  });
  await context.close();
});
