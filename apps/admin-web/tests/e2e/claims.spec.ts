import { type Browser, expect, type Page, test } from '@playwright/test';
import { seedClaim } from './claims-seed';
import { createFinanceStaff, financeSignIn } from './finance-seed';
import { seedingAdmin } from './refunds-seed';

/**
 * Item claim screens (T-PAYMENT-009): browser → BFF → API → PostgreSQL and private storage. The
 * store and the courier answer through the API their apps call; the merchant portal's own journey
 * is in apps/merchant-web.
 */

async function secondPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  return context.newPage();
}

test('the store is at fault: one person proposes, another approves, the refund is waiting', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const claim = await seedClaim(await seedingAdmin());
  const a = await createFinanceStaff('claim-a');
  const b = await createFinanceStaff('claim-b');
  const pageB = await secondPage(browser);
  await financeSignIn(page, a);
  await financeSignIn(pageB, b);
  const card = page.getByTestId(`claim-${claim.claimId}`);
  const cardB = pageB.getByTestId(`claim-${claim.claimId}`);
  const path = `/finance/claims?orderId=${claim.orderId}`;

  await test.step('nothing can be proposed while an answer is missing', async () => {
    await page.goto(path);
    await expect(card).toContainText('Still waiting for an answer');
    await expect(card.getByRole('button', { name: 'Propose a result' })).toHaveCount(0);
  });

  await test.step('both answered; A proposes and cannot approve it', async () => {
    await claim.storeAnswers();
    await claim.courierAnswers();
    await page.reload();
    await expect(card).toContainText('Agrees');
    await expect(card).toContainText('Not sure');
    const photo = page.context().waitForEvent('page');
    await card.getByRole('button', { name: 'Open the photo' }).click();
    await (await photo).close();

    await card.getByRole('button', { name: 'Propose a result' }).click();
    await card.getByLabel('Result').selectOption('STORE_AT_FAULT');
    await card.getByLabel('Why').fill('The photo shows one wrap');
    await card.getByRole('button', { name: 'Send for approval' }).click();
    await expect(card).toContainText('The store is at fault · Waiting');
    // 1,500.00 back to the customer: 1,350.00 from the store, 150.00 of commission.
    await expect(card).toContainText('1,500.00 YER');
    await expect(card).toContainText('1,350.00 YER');
    await expect(card).toContainText('150.00 YER');
    await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Reject' })).toHaveCount(0);
  });

  await test.step('B approves, and the refund is on the refunds page', async () => {
    await pageB.goto(path);
    await cardB.getByRole('button', { name: 'Approve' }).click();
    await cardB.getByRole('button', { name: 'Approve' }).last().click();
    await expect(cardB).toContainText('The store is at fault · Approved');
    await expect(cardB).toContainText('Waiting to be paid');
    await cardB.getByRole('link', { name: 'Go to the refund' }).click();
    const refund = pageB.getByTestId('cash-refunds').locator(`li[data-order="${claim.orderId}"]`);
    await expect(refund).toContainText('1,500.00 YER');
    await expect(refund).toContainText('Approved, not yet paid');
  });

  await test.step('the claims page is Arabic and right to left', async () => {
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(card).toContainText('المتجر هو المخطئ');
  });
  await pageB.context().close();
});

test('an accepted replacement leaves nothing to propose', async ({ page }) => {
  test.setTimeout(240_000);
  const claim = await seedClaim(await seedingAdmin());
  const a = await createFinanceStaff('claim-r');
  await financeSignIn(page, a);
  const card = page.getByTestId(`claim-${claim.claimId}`);
  const propose = card.getByRole('button', { name: 'Propose a result' });
  const path = `/finance/claims?orderId=${claim.orderId}`;

  await test.step('both answered, then offered: the offer comes first', async () => {
    await claim.storeAnswers();
    await claim.courierAnswers();
    await page.goto(path);
    await expect(propose).toBeVisible();
    await claim.storeOffersReplacement();
    await page.reload();
    await expect(card).toContainText('Offered, waiting for the customer');
    await expect(propose).toHaveCount(0);
  });

  await test.step('accepted, then confirmed by the customer', async () => {
    await claim.customerAccepts();
    await page.reload();
    await expect(card).toContainText('Accepted, not confirmed yet');
    await expect(propose).toHaveCount(0);
    await claim.customerReceives();
    await page.reload();
    await expect(card).toContainText('Item replaced');
    await expect(propose).toHaveCount(0);
  });
});
