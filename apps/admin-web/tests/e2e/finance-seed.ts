import { expect, test, type Page } from '@playwright/test';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './env';
import { api, seedDeliveryBranch, withDb } from './delivery-seed';
import { signIn } from './helpers';

/**
 * Seeding and sign-in helpers for the Finance journeys (R10). Finance staff are created by
 * copying the e2e administrator's password hash (their MFA is enrolled through the real screens);
 * the market, merchant and ledger position come from the real API plus one ledger posting.
 */

export interface FinanceStaff {
  email: string;
  password: string;
  role: 'FINANCE' | 'SUPER_ADMIN';
  totp?: OTPAuth.TOTP;
}

export async function createFinanceStaff(
  label: string,
  role: FinanceStaff['role'] = 'FINANCE',
): Promise<FinanceStaff> {
  const email = `finance-${label}-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, $3, 'ACTIVE', now(), now() FROM users WHERE email = $2
       RETURNING id`,
      [email, ADMIN_EMAIL, `Finance ${label}`],
    );
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, $2)`, [
      created.rows[0]!.id,
      role,
    ]);
  });
  return { email, password: ADMIN_PASSWORD, role };
}

/**
 * A TOTP code the API will accept for `email`: the API takes the current step ±1 and refuses any
 * step at or before the last one used (replay protection), so wait for the next usable step. That
 * wait (up to 30 s a code) is the clock's, so the test gets it on top of its own time limit.
 */
export async function nextCode(email: string, totp: OTPAuth.TOTP): Promise<string> {
  const last = await withDb(async (db) => {
    const r = await db.query<{ step: string | null }>(
      'SELECT mfa_last_used_step::text AS step FROM users WHERE email = $1',
      [email],
    );
    return Number(r.rows[0]?.step ?? 0);
  });
  const target = (last + 1) * 30_000;
  const wait = target - (Date.now() + 30_000);
  if (wait > 0) {
    test.setTimeout(test.info().timeout + wait + 500);
    await new Promise((r) => setTimeout(r, wait + 500));
  }
  return totp.generate({ timestamp: Math.max(target + 1_000, Date.now()) });
}

/** Signs in; the first time through MFA enrolment, afterwards with a fresh code. */
export async function financeSignIn(page: Page, staff: FinanceStaff): Promise<void> {
  await signIn(page, staff.email, staff.password);
  if (!staff.totp) {
    await expect(page).toHaveURL(/\/mfa\/setup$/);
    await page.getByRole('button', { name: 'Start setup' }).click();
    const secret = (await page.getByTestId('mfa-secret').textContent())?.trim() ?? '';
    staff.totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
    await page.getByLabel('6-digit code from the app').fill(staff.totp.generate());
    await page.getByRole('button', { name: 'Activate' }).click();
    await page.getByRole('link', { name: /continue/ }).click();
  } else {
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(staff.email, staff.totp));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', staff.role);
}

/** After a refusal for a stale sign-in, confirms identity in the dialog (T-AUTH-018). */
export async function confirmStepUp(page: Page, staff: FinanceStaff): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Confirm it is you' });
  await dialog.getByLabel('Authenticator code').fill(await nextCode(staff.email, staff.totp!));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

/** Makes the user's sessions look stale, so the next write asks for identity again. */
export async function makeStale(email: string): Promise<void> {
  await withDb((db) =>
    db.query(
      `UPDATE user_sessions s SET recent_auth_at = now() - interval '1 day'
         FROM users u WHERE u.id = s.user_id AND u.email = $1`,
      [email],
    ),
  );
}

export interface FinanceWorld {
  marketId: string;
  marketLabel: string;
  merchantId: string;
}

/**
 * A market with bank and cash payouts enabled, an approved merchant, and 1,000.00 YER (100000
 * minor units) owed to it, posted ten minutes ago so a statement built "now" claims it.
 */
export async function seedFinanceWorld(adminToken: string): Promise<FinanceWorld> {
  const branch = await seedDeliveryBranch();
  const merchantId = await withDb(async (db) => {
    const r = await db.query<{ merchant_id: string }>(
      'SELECT merchant_id FROM stores WHERE id = $1',
      [branch.storeId],
    );
    return r.rows[0]!.merchant_id;
  });
  await api(
    'PUT',
    `/admin/policies/settlement.payouts/scopes/MARKET?subjectId=${branch.marketId}`,
    {
      value: { methods: ['BANK_TRANSFER', 'CASH'], proposalExpiryHours: 72, feeBearer: 'PLATFORM' },
      reason: 'E2E finance',
      expectedRevision: 0,
    },
    adminToken,
  );
  await withDb(async (db) => {
    await db.query('BEGIN');
    const account = async (code: string, type: string, owner: string | null, side: string) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
           VALUES (gen_random_uuid(), $1, $2, $3, 'YER', $4, $5) RETURNING id`,
          [code, type, owner, side, branch.marketId],
        )
      ).rows[0]!.id;
    const cash = await account('platform_cash', 'PLATFORM', null, 'DEBIT');
    const payable = await account('merchant_payable', 'MERCHANT', merchantId, 'CREDIT');
    const tx = (
      await db.query<{ id: string }>(
        `INSERT INTO ledger_transactions (id, kind, source_type, source_id, market_id, occurred_at)
         VALUES (gen_random_uuid(), 'e2e.seed', 'e2e', gen_random_uuid()::text, $1, now() - interval '10 minutes')
         RETURNING id`,
        [branch.marketId],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
       VALUES (gen_random_uuid(), $1, $2, 'DEBIT', 100000, 'YER'),
              (gen_random_uuid(), $1, $3, 'CREDIT', 100000, 'YER')`,
      [tx, cash, payable],
    );
    await db.query('COMMIT');
  });
  return { marketId: branch.marketId, marketLabel: branch.marketLabel, merchantId };
}

/** Waits until the worker has built the party's statement, and returns its id. */
export async function waitForStatement(partyId: string): Promise<string> {
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        id = await withDb(async (db) => {
          const r = await db.query<{ id: string }>(
            'SELECT id FROM settlement_statements WHERE party_id = $1 ORDER BY created_at DESC LIMIT 1',
            [partyId],
          );
          return r.rows[0]?.id;
        });
        return id;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBeDefined();
  return id!;
}

/** The local "YYYY-MM-DDTHH:mm" the datetime field takes: now, to the minute. */
export function localNow(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
