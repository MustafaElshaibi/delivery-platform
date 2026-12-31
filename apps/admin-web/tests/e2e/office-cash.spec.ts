import { expect, test, type Page } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { api, seedDeliveryBranch, setSeedToken } from './delivery-seed';
import { ADMIN_PASSWORD } from './env';
import { createFinanceStaff, financeSignIn, type FinanceStaff } from './finance-seed';
import { staffAccount } from './staff';

/**
 * Office cash (T-SETTLEMENT-008, D-173): money arrives from the company books and goes to the
 * bank, which counts it short; the shortage waits for its review; a transfer above the limit is
 * refused; an office count finds another shortage. One person records, a second decides.
 */

async function seedingToken(): Promise<string> {
  const email = await staffAccount('SUPER_ADMIN');
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const { secret } = await api<{ secret: string }>(
    'POST',
    '/me/mfa/totp/enroll',
    undefined,
    login.accessToken,
  );
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
  await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, login.accessToken);
  return login.accessToken;
}

async function attach(page: Page, within: string): Promise<void> {
  const upload = page.getByTestId(within).getByTestId('evidence-upload');
  await upload.locator('input[type=file]').setInputFiles({
    name: 'slip.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
  });
  await expect(upload.getByTestId('evidence-attached')).toBeVisible();
}

const row = (page: Page, type: string) =>
  page.getByTestId('office-cash-table').locator(`tr[data-type="${type}"]`).first();

test('one person records office cash, a second one confirms it', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const token = await seedingToken();
  setSeedToken(token);
  const branch = await seedDeliveryBranch();
  await api(
    'PUT',
    `/admin/policies/accounting.office_cash/scopes/MARKET?subjectId=${branch.marketId}`,
    {
      value: {
        bankDeposits: true,
        officeCounts: true,
        debtRepayments: true,
        shortagePayments: true,
        extraCash: true,
        companyTransfers: true,
        bankCharges: true,
        bankName: 'E2E Bank',
      },
      reason: 'E2E office cash',
      expectedRevision: 0,
    },
    token,
  );
  const first: FinanceStaff = await createFinanceStaff('office-a');
  const second: FinanceStaff = await createFinanceStaff('office-b');
  const address = `/finance/office-cash?marketId=${branch.marketId}`;

  await financeSignIn(page, first);
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await financeSignIn(otherPage, second);

  await page.goto(address);
  await page.getByTestId('office-cash-new').click();
  await page.getByTestId('office-cash-type').selectOption('COMPANY_TRANSFER');
  await page.getByTestId('office-cash-amount').fill('1000');
  await page.getByTestId('office-cash-direction').selectOption('IN');
  await page.getByTestId('office-cash-place').selectOption('OFFICE');
  await page.getByTestId('office-cash-reference').fill('BOOKS-1');
  await page.getByTestId('office-cash-reason').fill('Opening office cash');
  await attach(page, 'office-cash-form');
  await page.getByTestId('office-cash-submit').click();
  await expect(page.getByTestId('office-cash-sent')).toBeVisible();
  await expect(row(page, 'COMPANY_TRANSFER').getByTestId('office-cash-four-eyes')).toBeVisible();

  await otherPage.goto(address);
  await row(otherPage, 'COMPANY_TRANSFER').getByTestId('office-cash-confirm').click();
  await otherPage.getByTestId('office-cash-decide').click();
  await expect(otherPage.getByTestId('balance-platformCash')).toContainText('1,000');

  await page.goto(address);
  await page.getByTestId('office-cash-new').click();
  await page.getByTestId('office-cash-amount').fill('400');
  await page.getByTestId('office-cash-reason').fill('Taken to the bank');
  await page.getByTestId('office-cash-submit').click();
  await expect(page.getByTestId('balance-cashInTransit')).toContainText('400');

  // The one who recorded the deposit is offered no way to decide it.
  await page.goto(address);
  const own = row(page, 'BANK_DEPOSIT');
  await expect(own.getByTestId('office-cash-four-eyes')).toBeVisible();
  await expect(own.getByTestId('office-cash-confirm')).toHaveCount(0);
  await otherPage.goto(address);
  const deposit = row(otherPage, 'BANK_DEPOSIT');
  await expect(deposit.getByTestId('office-cash-reject')).toHaveCount(0);
  await deposit.getByTestId('office-cash-confirm').click();
  await expect(otherPage.getByRole('dialog')).toBeVisible();
  await otherPage.getByTestId('office-cash-received').fill('390');
  await otherPage.getByTestId('office-cash-bank-reference').fill('SLIP-1');
  await attach(otherPage, 'office-cash-confirm-form');
  await otherPage.getByTestId('office-cash-decide').click();
  await expect(otherPage.getByTestId('balance-bankClearing')).toContainText('390.00');
  await expect(otherPage.getByTestId('balance-cashInTransit')).toContainText('0.00');
  await expect(otherPage.getByTestId('balance-platformCash')).toContainText('600.00');
  await expect(otherPage.getByTestId('balance-officeCashSuspense')).toContainText('10.00');
  await expect(otherPage.getByTestId('office-cash-shortages').locator('li')).toHaveCount(1);
  await expect(otherPage.getByTestId('office-cash-shortages')).toContainText('10.00');

  // Nothing was earned, so nothing may move to the company books.
  await page.goto(address);
  await expect(page.getByTestId('limit-limitMinor')).toContainText('0.00');
  await page.getByTestId('office-cash-new').click();
  await page.getByTestId('office-cash-type').selectOption('COMPANY_TRANSFER');
  await page.getByTestId('office-cash-amount').fill('50');
  await page.getByTestId('office-cash-place').selectOption('OFFICE');
  await page.getByTestId('office-cash-reference').fill('BOOKS-OUT');
  await page.getByTestId('office-cash-reason').fill('More than was earned');
  await attach(page, 'office-cash-form');
  await page.getByTestId('office-cash-submit').click();
  await expect(page.getByTestId('office-cash-form').getByRole('alert')).toContainText(
    'can move to the company books',
  );
  await expect(page.getByTestId('balance-platformCash')).toContainText('600.00');

  await page.goto(address);
  await page.getByTestId('office-cash-new').click();
  await page.getByTestId('office-cash-type').selectOption('OFFICE_COUNT');
  await page.getByTestId('office-cash-amount').fill('590');
  await page.getByTestId('office-cash-reason').fill('Evening count');
  await page.getByTestId('office-cash-submit').click();
  await otherPage.goto(address);
  await row(otherPage, 'OFFICE_COUNT').getByTestId('office-cash-confirm').click();
  await otherPage.getByTestId('office-cash-decide').click();
  await expect(otherPage.getByTestId('office-cash-shortages').locator('li')).toHaveCount(2);
  await expect(otherPage.getByTestId('balance-officeCashSuspense')).toContainText('20.00');
  await expect(otherPage.getByTestId('balance-platformCash')).toContainText('590.00');

  // The same page in Arabic, right to left.
  await otherPage.getByRole('button', { name: 'العربية' }).click();
  await expect(otherPage.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(otherPage.getByRole('heading', { name: 'نقد المكتب والمندوبين' })).toBeVisible();
  await expect(otherPage.getByTestId('office-cash-shortages')).toBeVisible();
  await other.close();
});
