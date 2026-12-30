import { expect, type Page, test } from '@playwright/test';
import { seedClaim } from './claims-seed';
import { signIn } from './helpers';

/**
 * The branch's item claims (T-PAYMENT-009): browser → BFF → API → PostgreSQL and private storage.
 * The customer, the courier and platform staff act through the API; the staff screens' journey is
 * in apps/admin-web.
 */

const PASSWORD = 'juniper e2e passphrase 3';

async function openClaims(page: Page, email: string, storeName: string) {
  await signIn(page, email, PASSWORD);
  await page.getByRole('link', { name: storeName }).click();
  await page.getByRole('link', { name: 'Item claims' }).click();
}

test('the store answers a claim and sees the decision and what it pays', async ({ page }) => {
  test.setTimeout(180_000);
  const claim = await seedClaim(PASSWORD);
  const card = page.getByTestId(`claim-${claim.claimId}`);

  await test.step('the claim shows the item and its photo, and no customer', async () => {
    await openClaims(page, claim.branch.ownerEmail, claim.branch.storeName);
    await expect(card).toContainText('Missing item');
    await expect(card).toContainText('1 × Falafel wrap');
    await expect(card).toContainText('1,500.00 YER');
    await expect(card).toContainText('One wrap was not in the bag');
    await expect(card).not.toContainText('Customer e2e');
    const photo = page.context().waitForEvent('page');
    await card.getByRole('button', { name: 'Open the photo' }).click();
    await (await photo).close();
  });

  await test.step('the store answers once', async () => {
    await card.getByRole('radio', { name: 'We disagree' }).check();
    await card.getByLabel('Note (optional)').fill('Both wraps were packed');
    await card.getByRole('button', { name: 'Send answer' }).click();
    await expect(card).toContainText('Your answer: We disagree — Both wraps were packed');
    await expect(card.getByRole('button', { name: 'Send answer' })).toHaveCount(0);
  });

  await test.step('two people of the platform decide; the store sees its share', async () => {
    await claim.courierAnswers();
    await claim.decide('STORE_AT_FAULT');
    await page.reload();
    // On a phone the open tab is scrolled into view, also after a reload.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('link', { name: 'Item claims' })).toBeInViewport({ ratio: 1 });
    await expect(card).toContainText('Decided: the store is at fault');
    await expect(card).toContainText('Taken from your settlement: 1,350.00 YER');
    await expect(card.getByRole('button', { name: 'Offer a replacement' })).toHaveCount(0);
  });
});

test('the store sends the item instead, and no refund can be proposed', async ({ page }) => {
  test.setTimeout(180_000);
  const claim = await seedClaim(PASSWORD);
  const card = page.getByTestId(`claim-${claim.claimId}`);

  await test.step('the store offers the item', async () => {
    await openClaims(page, claim.branch.ownerEmail, claim.branch.storeName);
    await card.getByLabel('Message (optional)').fill('Within the hour');
    await card.getByRole('button', { name: 'Offer a replacement' }).click();
    await expect(card).toContainText('Offered, waiting for the customer');
    await expect(card.getByRole('button', { name: 'Withdraw the offer' })).toBeVisible();
  });

  await test.step('the customer accepts and confirms it arrived', async () => {
    await claim.customerAccepts();
    await page.reload();
    await expect(card).toContainText('The customer accepted. Send the item.');
    await claim.customerReceives();
    await page.reload();
    await expect(card).toContainText('Item replaced');
    await expect(card).toContainText('The item was delivered.');
    await expect(card.getByRole('button', { name: 'Withdraw the offer' })).toHaveCount(0);
  });

  await test.step('platform staff are refused a refund of the replaced item', async () => {
    await expect(claim.propose('STORE_AT_FAULT')).rejects.toThrow('409 CLAIM_STATE_CONFLICT');
  });
});
