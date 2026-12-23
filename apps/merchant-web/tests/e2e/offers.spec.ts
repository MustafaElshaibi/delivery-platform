import { expect, test } from '@playwright/test';
import { adminToken, api } from './admin-session';
import { placeOrder, seedOrderingBranch, signIn } from './helpers';

/** "2026-12-23T14:00" in the branch's zone (Asia/Aden, UTC+3 all year), `days` from now. */
const adenWallTime = (days: number) =>
  new Date(Date.now() + days * 86_400_000 + 3 * 3_600_000).toISOString().slice(0, 16);

/** A store's own offer (ADR-0048): from a draft to an order that carries its discount. */
test('the owner drafts an offer, activates it and sees it on an order', async ({ page }) => {
  test.setTimeout(120_000);
  const password = 'maple e2e passphrase 1';
  const branch = await seedOrderingBranch(password);

  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: branch.storeName }).click();
  await page.getByRole('link', { name: 'Offers' }).click();
  const form = page.getByTestId('new-offer');
  const fill = async (percent: string) => {
    await form.getByLabel('Name customers see').fill('Lunch offer');
    await form.getByLabel('Percent off').fill(percent);
    await form.getByLabel('Budget, optional (YER)').fill('1,000');
    await form.getByLabel('Starts').fill(adenWallTime(-1));
    await form.getByLabel('Ends').fill(adenWallTime(7));
    await form.getByRole('button', { name: 'Save draft' }).click();
  };

  await test.step('no offers until the platform sets the market’s limits', async () => {
    await fill('10');
    await expect(form.getByRole('alert')).toContainText('not set up for this market');
    await api(
      'PUT',
      `/admin/policies/promotions.limits/scopes/MARKET?subjectId=${branch.marketId}`,
      {
        value: { maxOfferRateBps: 5000, maxOfferDays: 30 },
        reason: 'E2E offer limits',
        expectedRevision: 0,
      },
      await adminToken(),
    );
  });

  await test.step('a limit is named next to its field', async () => {
    await fill('60');
    await expect(form).toContainText('The highest percentage here is 50%.');
  });

  const offer = page.getByTestId('offer');
  await test.step('the draft is saved and activated after a confirmation', async () => {
    await fill('10');
    await expect(offer.getByTestId('offer-status')).toHaveText('Draft');
    await offer.getByRole('button', { name: 'Activate' }).click();
    await expect(offer.getByTestId('offer-confirm')).toContainText('terms cannot be changed');
    await offer.getByRole('button', { name: 'Confirm' }).click();
    await expect(offer.getByTestId('offer-status')).toHaveText('Active');
  });

  await test.step('an order gets the discount and the offer holds its amount', async () => {
    const orderId = await placeOrder(branch);
    await page.getByRole('link', { name: 'Orders' }).click();
    await page
      .getByTestId(`order-${orderId}`)
      .getByRole('button', { name: 'Details / reject' })
      .click();
    await expect(page.getByTestId('discount-store')).toContainText('−');
    await expect(page.getByTestId('discount-platform')).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await page.getByRole('link', { name: 'Offers' }).click();
    await page.reload();
    await expect(offer.getByTestId('offer-reserved')).toHaveText('150.00 YER');
  });

  const confirm = async (action: 'Pause' | 'Resume' | 'Raise budget' | 'End') => {
    await offer.getByRole('button', { name: action }).click();
    await offer.getByRole('button', { name: 'Confirm' }).click();
  };
  const status = offer.getByTestId('offer-status');

  await test.step('paused, resumed, given a larger budget and ended', async () => {
    await confirm('Pause');
    await expect(status).toHaveText('Paused');
    await confirm('Resume');
    await expect(status).toHaveText('Active');
    await offer.getByRole('button', { name: 'Raise budget' }).click();
    await offer.getByLabel('New budget (YER)').fill('2,000');
    await offer.getByRole('button', { name: 'Confirm' }).click();
    await expect(offer.getByTestId('offer-budget')).toHaveText('2,000.00 YER');
    await confirm('End');
    await expect(status).toHaveText('Ended');
    await expect(offer.getByRole('button')).toHaveCount(0);
    // The open order keeps what it was given.
    await expect(offer.getByTestId('offer-reserved')).toHaveText('150.00 YER');
  });
});
