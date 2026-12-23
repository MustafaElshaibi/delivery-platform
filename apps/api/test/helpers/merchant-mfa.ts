import type { INestApplication } from '@nestjs/common';
import * as OTPAuth from 'otpauth';
import request from 'supertest';

/**
 * Merchant owners must have a second factor (D-061a), and the integration suites run with that
 * rule on. This finishes a password sign-in the way a person would: enrols on the first one,
 * and spends a recovery code on later ones (a TOTP step cannot be used twice). Accounts that
 * need neither (managers and staff without a factor) are returned as they are.
 */
const recovery = new Map<string, string[]>();

export async function secondFactor(
  app: INestApplication,
  email: string,
  tokens: { accessToken: string; mfa: string },
): Promise<{ Authorization: string }> {
  const auth = { Authorization: `Bearer ${tokens.accessToken}` };
  const post = (path: string, body: object = {}) =>
    request(app.getHttpServer()).post(`/api/v1${path}`).set(auth).send(body).expect(200);
  if (tokens.mfa === 'ENROLLMENT_REQUIRED') {
    const enrolled = await post('/me/mfa/totp/enroll');
    const secret = OTPAuth.Secret.fromBase32(enrolled.body.data.secret as string);
    const activated = await post('/me/mfa/totp/activate', {
      code: new OTPAuth.TOTP({ secret }).generate(),
    });
    recovery.set(email, activated.body.data.recoveryCodes as string[]);
  } else if (tokens.mfa === 'PENDING_VERIFICATION') {
    const recoveryCode = recovery.get(email)?.pop();
    if (!recoveryCode) throw new Error(`No recovery code left for ${email}`);
    await post('/auth/mfa/verify', { recoveryCode });
  }
  return auth;
}
