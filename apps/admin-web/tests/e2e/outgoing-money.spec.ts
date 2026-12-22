import { expect, test } from '@playwright/test';
import pg from 'pg';
import { createFinanceStaff, financeSignIn, type FinanceStaff } from './finance-seed';
import { apiTestEnv } from './env';

/**
 * The hold on outgoing money (T-PAYMENT-008, ADR-0043): one Finance person stops, proposes the
 * release and cannot approve it; a second one approves.
 */
test.describe.configure({ mode: 'serial' });

/** Holds and confirmations are facts no role deletes; the journey's own are removed. */
async function clearOutgoingMoney(): Promise<void> {
  const db = new pg.Client({ connectionString: apiTestEnv().MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL session_replication_role = 'replica'");
    await db.query('DELETE FROM confirmed_database_identities');
    await db.query('DELETE FROM outgoing_money_holds');
    await db.query('DELETE FROM outgoing_money_release_proposals');
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
}

test.beforeAll(clearOutgoingMoney);
test.afterAll(clearOutgoingMoney);

test('one person stops outgoing money, two release it', async ({ page, browser }) => {
  const first: FinanceStaff = await createFinanceStaff('outgoing-a');
  const second: FinanceStaff = await createFinanceStaff('outgoing-b');

  await financeSignIn(page, first);
  await page.goto('/finance/outgoing-money');
  const state = page.getByTestId('outgoing-state');
  await expect(state).toHaveAttribute('data-held', 'false');
  await page.getByLabel(/^Why/).fill('A restore is being checked');
  await page.getByTestId('hold-submit').click();
  await expect(state).toHaveAttribute('data-held', 'true');
  await page.goto('/finance/overview');
  await expect(page.getByTestId('outgoing-banner')).toBeVisible();
  await page.goto('/finance/outgoing-money');
  await page
    .getByTestId('release-evidence')
    .fill('Provider reports compared with refunds and payouts: no difference.');
  await page.getByTestId('propose-release').click();
  await expect(page.getByTestId('own-proposal')).toBeVisible();
  await expect(page.getByTestId('approve-release')).toHaveCount(0);

  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await financeSignIn(otherPage, second);
  await otherPage.goto('/finance/outgoing-money');
  await otherPage.getByTestId('approve-release').click();
  await expect(otherPage.getByTestId('outgoing-state')).toHaveAttribute('data-held', 'false');
  await other.close();
});
