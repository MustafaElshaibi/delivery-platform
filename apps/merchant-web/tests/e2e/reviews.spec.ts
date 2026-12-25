import { expect, test } from '@playwright/test';
import {
  adminAssign,
  courierStep,
  onlineCourier,
  placeOrder,
  reviewOrder,
  seedOrderingBranch,
  signIn,
  startSearch,
} from './helpers';

/**
 * A branch's reviews (T-REVIEW-001): an order is delivered and reviewed through the real API, and
 * the owner reads it in the portal without learning who the customer is.
 */
test('the owner reads a delivered order’s review on the branch page', async ({ page }) => {
  test.setTimeout(120_000);
  const password = 'maple e2e passphrase 1';
  const branch = await seedOrderingBranch(password);
  const orderId = await placeOrder(branch);
  const courier = await onlineCourier(branch);
  const card = page.getByTestId(`order-${orderId}`);

  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: branch.storeName }).click();

  await test.step('there is nothing to show yet', async () => {
    await page.getByRole('link', { name: 'Reviews' }).click();
    await expect(page.getByTestId('reviews-summary')).toHaveText('No rating yet');
    await expect(page.getByTestId('reviews-empty')).toBeVisible();
  });

  await test.step('the order is delivered', async () => {
    await page.getByRole('link', { name: 'Orders' }).click();
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(card.getByTestId('delivery-status')).toHaveText('Courier search starts soon');
    const deliveryId = await startSearch(orderId);
    await adminAssign(deliveryId, courier.userId);
    await card.getByRole('button', { name: 'Start preparing' }).click();
    await card.getByRole('button', { name: 'Mark ready' }).click();
    await courierStep(courier.token, deliveryId, 'arrived');
    await courierStep(courier.token, deliveryId, 'picked-up');
    await courierStep(courier.token, deliveryId, 'departed');
    await courierStep(courier.token, deliveryId, 'delivered', { collectedMinor: '200000' });
  });

  await test.step('the receipt of the delivered order opens, in both languages', async () => {
    await page.getByRole('link', { name: 'Orders' }).click();
    await page.getByTestId(`finished-${orderId}`).getByRole('button').click();
    await page.getByRole('link', { name: 'Receipt' }).click();
    const receipt = page.getByTestId('receipt');
    await expect(receipt).toContainText(`#${orderId.replace(/-/g, '').slice(-6).toUpperCase()}`);
    await expect(receipt).toContainText('This is a receipt, not a tax invoice.');
    await page.getByTestId('receipt-language').click();
    await expect(receipt).toHaveAttribute('dir', 'rtl');
    await expect(receipt).toContainText('هذا إيصال وليس فاتورة ضريبية.');
    await page.goBack();
  });

  await test.step('the customer’s review appears, with the order reference only', async () => {
    await reviewOrder(orderId, {
      storeRating: 4,
      courierRating: 2,
      comment: 'Warm and well packed',
    });
    await page.getByRole('link', { name: 'Reviews' }).click();
    await page.reload();
    await expect(page.getByTestId('reviews-summary')).toHaveText('4.0 out of 5 · 1 review');
    const review = page.getByTestId('review');
    await expect(review).toContainText('Warm and well packed');
    await expect(review.getByRole('img', { name: 'Rated 4 out of 5' })).toBeVisible();
    await expect(review).toContainText(`#${orderId.replace(/-/g, '').slice(-6).toUpperCase()}`);
    await expect(page.getByTestId('reviews-list')).not.toContainText('Customer');
  });
});
