import { type Browser, expect, type Page, test } from '@playwright/test';
import { withDb } from './delivery-seed';
import { confirmStepUp, createFinanceStaff, financeSignIn, makeStale } from './finance-seed';
import {
  seedCompletedCardOrder,
  seedingAdmin,
  seedOverpaidCashOrder,
  seedUnknownAttemptCase,
} from './refunds-seed';

/**
 * Refund and payment case screens (T-WEB-016): browser → BFF → API → PostgreSQL, with the worker
 * and the fake sandbox payment provider. Each journey seeds its own order and two finance people,
 * so none depends on another.
 */

/** A second person, in a browser of their own. */
async function secondPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  return context.newPage();
}

async function twoPeople(page: Page, browser: Browser) {
  const a = await createFinanceStaff('refund-a');
  const b = await createFinanceStaff('refund-b');
  const pageB = await secondPage(browser);
  await financeSignIn(page, a);
  await financeSignIn(pageB, b);
  return { a, b, pageB };
}

/** The proposal of an order on the refunds page. */
const proposalOf = (page: Page, orderId: string) =>
  page.getByTestId('refund-requests').locator(`li[data-order="${orderId}"]`);

/** The cash refund of an order on the refunds page. */
const cashRefundOf = (page: Page, orderId: string) =>
  page.getByTestId('cash-refunds').locator(`li[data-order="${orderId}"]`);

// A 1x1 PNG: the proof of payment goes straight to private storage.
const PROOF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('a cash refund is proposed, approved by another, paid with proof and confirmed', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const orderId = await seedOverpaidCashOrder(await seedingAdmin());
  const { a, pageB } = await twoPeople(page, browser);

  await test.step('A proposes from the order, after confirming identity', async () => {
    await makeStale(a.email);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId('refundable')).toContainText('99.50 YER');
    await page.getByTestId('act-propose-CASH').click();
    await page.getByTestId('propose-CASH-amount').fill('99.50');
    await page.getByTestId('propose-CASH-note').fill('The courier kept the change');
    await page.getByTestId('submit-propose-CASH').click();
    await confirmStepUp(page, a);
    await page.getByTestId('submit-propose-CASH').click();
    await expect(page.getByTestId('refund-notice')).toContainText(
      'A different person must approve it',
    );
    const proposals = page.getByTestId('order-refund-requests');
    await expect(proposals).toContainText('99.50 YER');
    await expect(proposals).toContainText('Waiting for approval');
    await expect(proposals.getByRole('listitem')).toHaveCount(1);
  });

  await test.step('A cannot decide their own proposal; B approves it', async () => {
    await page.goto(`/finance/refunds?orderId=${orderId}`);
    const own = proposalOf(page, orderId);
    await expect(own).toContainText('You proposed this');
    await expect(own.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(own.getByRole('button', { name: 'Reject' })).toHaveCount(0);

    await pageB.goto(`/finance/refunds?orderId=${orderId}`);
    const row = proposalOf(pageB, orderId);
    await row.getByRole('button', { name: 'Approve' }).click();
    await row.getByRole('button', { name: 'Approve refund' }).click();
    await expect(row).toContainText('Approved');
    await expect(cashRefundOf(pageB, orderId)).toContainText('Approved, not yet paid');
  });

  await test.step('A records the handover with its proof, and cannot confirm it', async () => {
    await page.reload();
    const row = cashRefundOf(page, orderId);
    await row.getByRole('button', { name: 'Record the payment' }).click();
    await row.getByLabel('Cash handed to the customer').check();
    // A handover is rounded up to the market's cash unit; the figure comes from the API.
    await expect(row.getByTestId('to-pay')).toContainText('100.00 YER');
    await row
      .getByTestId('evidence-input')
      .setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: PROOF });
    await expect(row.getByTestId('evidence-attached')).toContainText('receipt.png');
    await row.getByRole('button', { name: 'Record payment' }).click();
    await expect(row).toContainText('Recorded, waiting for a second person');
    await expect(row).toContainText('You recorded this payment');
    await expect(row.getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
    await expect(row.locator('[data-refund-state="refunded"]')).toHaveCount(0);
  });

  await test.step('B opens the proof and confirms: now it reads refunded', async () => {
    await pageB.reload();
    const row = cashRefundOf(pageB, orderId);
    const opened = pageB.context().waitForEvent('page');
    await row.getByRole('button', { name: 'Open proof' }).click();
    await (await opened).close();
    await row.getByRole('button', { name: 'Confirm payment' }).click();
    await row.getByRole('button', { name: 'I checked the proof: confirm' }).click();
    await expect(row.locator('[data-refund-state="refunded"]')).toHaveText('Refunded');
    await expect(row).toContainText('Confirmed');

    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId('order-refunds-list')).toContainText('Refunded');
    // The whole overpayment is refunded: no maximum and no further proposal.
    await expect(page.getByTestId('refund-not-offered')).toContainText('Nothing can be proposed');
    await expect(page.getByTestId('refundable')).toHaveCount(0);
  });

  await test.step('the refunds page is Arabic and right to left', async () => {
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await page.goto(`/finance/refunds?orderId=${orderId}`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(cashRefundOf(page, orderId)).toContainText('99.50');
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  });
  await pageB.context().close();
});

test('an online refund proposal is rejected by a second person', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const orderId = await seedCompletedCardOrder(await seedingAdmin());
  const { pageB } = await twoPeople(page, browser);

  await test.step('A proposes; an amount above the shown maximum is refused', async () => {
    await page.goto(`/orders/${orderId}`);
    // Nothing was refunded yet: the whole captured payment.
    await expect(page.getByTestId('refundable')).toContainText('1,850.00 YER');
    await page.getByTestId('act-propose-PROVIDER').click();
    await page.getByTestId('propose-PROVIDER-amount').fill('1850.01');
    await page.getByTestId('propose-PROVIDER-reason').selectOption('ITEM_MISSING');
    await page.getByTestId('propose-PROVIDER-note').fill('One wrap was missing');
    await page.getByTestId('submit-propose-PROVIDER').click();
    await expect(page.getByTestId('form-propose-PROVIDER').getByRole('alert')).toContainText(
      'more than can still be refunded',
    );
    await page.getByTestId('propose-PROVIDER-amount').fill('1350');
    await page.getByTestId('submit-propose-PROVIDER').click();
    await expect(page.getByTestId('order-refund-requests')).toContainText('Waiting for approval');
    await expect(page.getByTestId('order-refund-requests')).toContainText('1,350.00 YER');
  });

  await test.step('B can fill the split from the discounted line, and reads it', async () => {
    await pageB.goto(`/finance/refunds?orderId=${orderId}`);
    const row = proposalOf(pageB, orderId);
    await row.getByRole('button', { name: 'Approve' }).click();
    await row.getByTestId('allocation-toggle').check();
    await expect(row.getByTestId('allocation-merchantPayableReversalMinor')).toHaveValue('');
    await row.getByTestId('use-suggestion').click();
    await expect(row.getByTestId('allocation-merchantPayableReversalMinor')).toHaveValue('1215.00');
    await expect(row.getByTestId('allocation-commissionReversalMinor')).toHaveValue('135.00');
    await expect(row.getByTestId('allocation-platformDiscountReversalMinor')).toHaveValue('0.00');
  });

  await test.step('B rejects it with a reason; nothing is refunded', async () => {
    await pageB.goto(`/finance/refunds?orderId=${orderId}`);
    const row = proposalOf(pageB, orderId);
    await row.getByRole('button', { name: 'Reject' }).click();
    await row.getByRole('button', { name: 'Reject proposal' }).click();
    await expect(row.getByRole('alert')).toContainText('3 to 500 characters');
    await row.getByLabel('Why it is rejected (3 to 500 characters)').fill('Delivered complete');
    await row.getByRole('button', { name: 'Reject proposal' }).click();
    await expect(row).toContainText('Rejected');
    await expect(row).toContainText('Delivered complete');
    await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('order-refund-requests')).toContainText('Rejected');
    await expect(page.getByTestId('order-refunds-list').getByRole('listitem')).toHaveCount(0);
    await expect(page.getByTestId('order-refunds')).not.toContainText('Refunded');
    // A rejected proposal refunded nothing: the maximum is unchanged.
    await expect(page.getByTestId('refundable')).toContainText('1,850.00 YER');
  });
  await pageB.context().close();
});

test('a payment with an unknown outcome is closed as not found by two people', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { caseId, orderId } = await seedUnknownAttemptCase(await seedingAdmin());
  const { pageB } = await twoPeople(page, browser);

  await test.step('A finds the case, asks the provider, and proposes “not found”', async () => {
    // The order of the list is chosen in the address as well as on the page.
    await page.goto('/finance/payment-cases?sort=queue');
    await expect(page.getByTestId('case-sort')).toHaveValue('queue');
    // By kind too: a page holds 200, and earlier runs leave many escalated cases.
    await page.goto('/finance/payment-cases?status=ESCALATED&kind=ATTEMPT_CREATE_UNKNOWN');
    const listed = page.getByTestId(`payment-case-${caseId}`);
    await expect(listed).toContainText('Not known whether a payment was started');
    await listed.getByRole('link', { name: 'Not known whether a payment was started' }).click();
    await expect(page.getByTestId('attempt-state')).toHaveText('Being confirmed');

    await page.getByTestId('act-recheck').click();
    await page.getByTestId('submit-recheck').click();
    await expect(page.getByTestId('refund-notice')).toContainText('The provider has nothing');
    await expect(page.getByTestId('case-evidence')).toContainText('checked by staff');

    await page.getByTestId('act-propose-not-found').click();
    await page
      .getByTestId('form-propose-not-found')
      .getByRole('textbox')
      .fill('Nothing at the provider dashboard either');
    await page.getByTestId('submit-propose-not-found').click();
    await expect(page.getByTestId('case-actions')).toContainText('You proposed this');
    await expect(page.getByTestId('act-approve-resolution')).toHaveCount(0);
    await expect(page.getByTestId('act-reject-resolution')).toHaveCount(0);
  });

  await test.step('B approves: the attempt is failed, never successful', async () => {
    await pageB.goto(`/finance/payment-cases/${caseId}`);
    await pageB.getByTestId('act-approve-resolution').click();
    await pageB.getByTestId('submit-approve-resolution').click();
    await expect(pageB.getByTestId('case-detail')).toContainText('Resolved');
    await expect(pageB.getByTestId('case-detail')).toContainText('Not found at the provider');
    await expect(pageB.getByTestId('attempt-state')).toHaveAttribute('data-status', 'FAILED');
    await expect(pageB.getByTestId('act-recheck')).toHaveCount(0);
    const payment = await withDb(async (db) => {
      const r = await db.query<{ status: string }>(
        `SELECT status::text AS status FROM payments WHERE order_id = $1 AND method = 'ONLINE'`,
        [orderId],
      );
      return r.rows[0]?.status;
    });
    expect(payment).not.toBe('CAPTURED');
  });
  await pageB.context().close();
});
