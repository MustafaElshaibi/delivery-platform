import { expect, test } from '@playwright/test';
import { ENGLISH } from './env';
import {
  sectionLink,
  addMember,
  adminAssign,
  courierStep,
  onlineCourier,
  orderRefOf,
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
test('the owner reads a delivered order’s review on the branch page', async ({ browser, page }) => {
  test.setTimeout(120_000);
  const password = 'maple e2e passphrase 1';
  const branch = await seedOrderingBranch(password);
  const orderId = await placeOrder(branch);
  const courier = await onlineCourier(branch);
  const card = page.getByTestId(`order-${orderId}`);

  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: branch.storeName }).click();

  await test.step('there is nothing to show yet', async () => {
    await sectionLink(page, 'Reviews').click();
    await expect(page.getByTestId('reviews-summary')).toHaveText('No rating yet');
    await expect(page.getByTestId('reviews-empty')).toBeVisible();
  });

  await test.step('the order is delivered', async () => {
    await sectionLink(page, 'Orders').click();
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
    await sectionLink(page, 'Orders').click();
    await page.getByTestId(`finished-${orderId}`).getByRole('button').click();
    await page.getByRole('link', { name: 'Receipt' }).click();
    const receipt = page.getByTestId('receipt');
    await expect(receipt).toContainText(await orderRefOf(orderId));
    await expect(receipt).toContainText('This is a receipt, not a tax invoice.');
    // As a PDF: shown in a tab to print, or saved; in the language the receipt is read in.
    const shown = (await page.getByTestId('receipt-print').getAttribute('href'))!;
    expect(shown).toContain('language=en');
    const pdf = await page.request.get(shown);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    expect(pdf.headers()['content-disposition']).toMatch(/^inline; /);
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
    await page.getByTestId('receipt-language').click();
    await expect(receipt).toHaveAttribute('dir', 'rtl');
    await expect(receipt).toContainText('هذا إيصال وليس فاتورة ضريبية.');
    const download = page.waitForEvent('download');
    await page.getByTestId('receipt-download').click();
    const number = (await orderRefOf(orderId)).replace(/\D/g, '');
    expect((await download).suggestedFilename()).toBe(`wassel-receipt-${number}.pdf`);
    const unknown = await page.request.get(shown.replace(orderId, crypto.randomUUID()));
    expect(unknown.status()).toBe(404);
    await page.goBack();
  });

  await test.step('the customer’s review appears, with the order reference only', async () => {
    await reviewOrder(orderId, {
      storeRating: 4,
      courierRating: 2,
      comment: 'Warm and well packed',
    });
    await sectionLink(page, 'Reviews').click();
    await page.reload();
    await expect(page.getByTestId('reviews-summary')).toHaveText('4.0 out of 5 · 1 review');
    const review = page.getByTestId('review');
    await expect(review).toContainText('Warm and well packed');
    await expect(review.getByRole('img', { name: 'Rated 4 out of 5' })).toBeVisible();
    await expect(review).toContainText(await orderRefOf(orderId));
    await expect(page.getByTestId('reviews-list')).not.toContainText('Customer');
  });

  await test.step('the delivered order is a sale (T-MERCHANT-011)', async () => {
    await sectionLink(page, 'Sales').click();
    const figure = (id: string) => page.getByTestId(`figure-${id}`);
    // One portion; the delivery fee of 500.00 is not a sale.
    await expect(figure('sales')).toContainText('1,500.00 YER');
    await expect(figure('delivered')).toContainText('1');
    await expect(page.getByTestId('sales-products')).toContainText(branch.productName);
    await expect(page.getByTestId('outcome-placed')).toContainText('1');
    await expect(page.getByTestId('sales-service')).toContainText('4.0 out of 5 · 1 review');
    const perDay = page.getByTestId('sales-per-day');
    await perDay.getByRole('img').focus();
    await page.keyboard.press('End');
    await expect(perDay.getByRole('img')).toHaveAccessibleName(/1 delivered order, 1,500.00 YER$/);
    await page.getByRole('button', { name: '90 days' }).click();
    await perDay.getByText('Show the numbers').click();
    await expect(perDay.getByRole('row')).toHaveCount(91);
    await page.getByRole('button', { name: 'Today' }).click();
    await expect(perDay).toBeHidden();
    await expect(figure('sales')).toContainText('1,500.00 YER');
  });

  await test.step('staff who only handle orders do not see sales', async () => {
    const staff = await addMember(branch, 'STAFF', password);
    const context = await browser.newContext({ storageState: ENGLISH });
    const own = await context.newPage();
    await signIn(own, staff, password);
    await own.goto(`/stores/${branch.storeId}/orders`);
    await expect(sectionLink(own, 'Orders')).toBeVisible();
    await expect(sectionLink(own, 'Sales')).toHaveCount(0);
    await own.goto(`/stores/${branch.storeId}/sales`);
    await expect(own.getByRole('alert')).toHaveText('Only owners and managers see the sales.');
    await context.close();
  });
});
