import { expect, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { api, setSeedToken, withDb } from './delivery-seed';
import { ADMIN_PASSWORD } from './env';
import { createFinanceStaff, financeSignIn, seedFinanceWorld } from './finance-seed';
import { staffAccount } from './staff';

/** Finance sees which stores owe the platform against the store debt limit (D-074). */

/** A super administrator's API session for seeding: enrols MFA on this file's own account. */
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

test('Finance sees a store that owes and that no limit is set, then the limit', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const token = await seedingToken();
  setSeedToken(token);
  const world = await seedFinanceWorld(token);
  // The seed leaves 1,000.00 owed to the merchant; 1,500.00 it owes turns that into 500.00 debt.
  await withDb(async (db) => {
    await db.query('BEGIN');
    const cash = await db.query<{ id: string }>(
      `SELECT id FROM ledger_accounts WHERE market_id = $1 AND code = 'platform_cash'`,
      [world.marketId],
    );
    const receivable = await db.query<{ id: string }>(
      `INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
       VALUES (gen_random_uuid(), 'merchant_receivable', 'MERCHANT', $1, 'YER', 'DEBIT', $2)
       RETURNING id`,
      [world.merchantId, world.marketId],
    );
    const tx = await db.query<{ id: string }>(
      `INSERT INTO ledger_transactions (id, kind, source_type, source_id, market_id, occurred_at)
       VALUES (gen_random_uuid(), 'e2e.seed', 'e2e', gen_random_uuid()::text, $1, now())
       RETURNING id`,
      [world.marketId],
    );
    await db.query(
      `INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
       VALUES (gen_random_uuid(), $1, $2, 'DEBIT', 150000, 'YER'),
              (gen_random_uuid(), $1, $3, 'CREDIT', 150000, 'YER')`,
      [tx.rows[0]!.id, receivable.rows[0]!.id, cash.rows[0]!.id],
    );
    await db.query('COMMIT');
  });

  await financeSignIn(page, await createFinanceStaff('debts'));
  await page.goto(`/finance/store-debts?marketId=${world.marketId}`);
  const row = page.getByTestId(`debtor-${world.merchantId}`);
  await expect(row).toContainText('500.00');
  await expect(row.getByTestId('debt-state')).toHaveAttribute('data-status', 'NO_LIMIT');
  await expect(page.getByTestId('no-limit')).toBeVisible();

  await api(
    'PUT',
    `/admin/policies/merchant.debt_limit/scopes/MARKET?subjectId=${world.marketId}`,
    {
      value: { limit: { amountMinor: '40000', currency: 'YER' } },
      reason: 'End-to-end journey',
      expectedRevision: 0,
    },
    token,
  );
  await page.reload();
  await expect(row.getByTestId('debt-state')).toContainText('At the limit');
  await expect(page.getByTestId('no-limit')).toHaveCount(0);
});
