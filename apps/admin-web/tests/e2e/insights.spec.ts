import { expect, test } from '@playwright/test';
import {
  api,
  courierApplicant,
  courierOnline,
  courierStep,
  type DeliveryBranch,
  escalate,
  merchantAction,
  placeOrder,
  seedDeliveryBranch,
} from './delivery-seed';
import { seedingAdmin } from './refunds-seed';
import { operationsSignIn, staffAccount } from './staff';

/** The insights page (T-WEB-020): real orders, one delivered and one refused, in their own market. */
let branch: DeliveryBranch;
let courierName: string;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  const token = await seedingAdmin();
  branch = await seedDeliveryBranch();
  const applicant = await courierApplicant(branch.cityId);
  courierName = applicant.displayName;
  await api('POST', `/admin/couriers/${applicant.userId}/approve`, { reason: 'E2E' }, token);
  const courier = await courierOnline(applicant);

  const delivered = await placeOrder(branch);
  await merchantAction(branch, delivered, 'accept', 'PLACED');
  const deliveryId = await escalate(delivered);
  await api(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId: applicant.userId, reason: 'Insights e2e' },
    token,
  );
  await merchantAction(branch, delivered, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, delivered, 'ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(courier, deliveryId, step);
  }
  await courierStep(courier, deliveryId, 'delivered', { collectedMinor: '200000' });

  const refused = await placeOrder(branch);
  await api(
    'POST',
    `/merchant/orders/${refused}/reject`,
    { expectedStatus: 'PLACED', reasonCode: 'TOO_BUSY' },
    branch.ownerToken,
    { 'Idempotency-Key': `reject-${refused}` },
  );
});

test('Operations reads a market’s figures, narrows them and keeps them as a file', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await page.getByRole('link', { name: 'Insights', exact: true }).click();
  // The overview has its own Market select and stays on screen until this page is ready.
  await expect(page.getByRole('heading', { level: 1, name: 'Insights' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel('Market').selectOption(branch.marketId);

  await expect(page.getByTestId('figure-sales')).toContainText('1,500.00 YER');
  await expect(page.getByTestId('figure-delivered')).toContainText('1');
  await expect(page.getByTestId('figure-lost')).toContainText('1');
  await expect(page.getByTestId('insights-covered')).toContainText('Asia/Aden');
  await expect(page.getByTestId('insights-per-day')).toContainText('YER');
  await expect(page.getByTestId('insights-products')).toContainText('Falafel wrap');
  await expect(page.getByTestId('insights-lost-stores')).toContainText('1 of 2');
  await expect(page.getByTestId('insights-reasons')).toContainText('Store too busy');
  await expect(page.getByTestId('customers-new')).toContainText('2');
  await expect(page.getByTestId('insights-couriers')).toContainText(courierName);
  await expect(page.getByTestId('delivery-delivered')).toContainText('1');

  await test.step('a store in a list narrows the page, and the address keeps every choice', async () => {
    await page.getByRole('button', { name: '7 days' }).click();
    await page
      .getByTestId('insights-best-stores')
      .getByRole('button', { name: branch.storeName })
      .click();
    await expect(page).toHaveURL(new RegExp(`days=7.*storeId=.*${branch.storeId}`));
    await expect(page.getByLabel('Store')).toHaveValue(branch.storeName);
    await page.getByRole('button', { name: 'Other dates' }).click();
    // A period the wrong way round is explained, not shown as empty figures.
    await page.getByLabel('From').fill('2099-01-01');
    await expect(page.getByText('Choose a first day, and a last day')).toHaveCount(2);
    await page.getByRole('button', { name: '30 days' }).click();
    await expect(page.getByTestId('figure-sales')).toContainText('1,500.00 YER');
  });

  await test.step('the report shows the same figures and is saved as Excel', async () => {
    await page.getByTestId('open-report-insights').click();
    const sheet = page.getByTestId('report-sheet');
    await expect(sheet).toContainText('Business insights');
    await expect(sheet).toContainText('1,500.00');
    await expect(sheet).toContainText(branch.storeName);
    const download = page.waitForEvent('download');
    await page.getByTestId('report-xlsx').click();
    expect((await download).suggestedFilename()).toMatch(/^wassel-insights-.*\.xlsx$/);
    await page.getByTestId('report-close').click();
  });

  await test.step('in Arabic the page reads right to left', async () => {
    await page.getByTestId('language-switch').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('مؤشرات الأعمال');
    await expect(page.getByTestId('insights-reasons')).toContainText('المتجر مشغول');
  });
});
