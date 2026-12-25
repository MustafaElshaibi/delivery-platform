import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { api, withDb } from './delivery-seed';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './env';

/** An Operations admin for the browser, with a second factor enrolled through the API. */
export async function operationsAdmin() {
  const email = `banners-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'Banners', 'ACTIVE', now(), now()
         FROM users WHERE email = $2
       RETURNING id`,
      [email, ADMIN_EMAIL],
    );
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'OPS_ADMIN')`, [
      created.rows[0]!.id,
    ]);
  });
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const enrolment = await api<{ secret: string }>(
    'POST',
    '/me/mfa/totp/enroll',
    {},
    login.accessToken,
  );
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enrolment.secret) });
  await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, login.accessToken);
  return { email, totp };
}
