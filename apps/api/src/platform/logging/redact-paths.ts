/**
 * Paths removed from every log line (plan §20.3: never log tokens, OTPs, card data, secrets).
 * Exported for unit testing.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.otpCode',
  // Delivery confirmation codes (D-025): in the courier's request and the customer's response.
  '*.pin',
  // Push tokens and the Firebase credential (T-NOTIFY-003).
  '*.deviceToken',
  '*.fcmToken',
  '*.registrationToken',
  '*.FIREBASE_SERVICE_ACCOUNT_JSON',
  '*.serviceAccount',
  '*.private_key',
  '*.secret',
  '*.cardNumber',
  '*.cvv',
  // Hosted payment pages are bearer links (ADR-0036): never in logs.
  '*.secretKey',
  '*.apiKey',
  '*.actionUrl',
  '*.redirectUrl',
  // Full addresses are personal data (plan §20.3): never in logs.
  '*.details',
  // Payout destinations (T-SETTLEMENT-004 R6): bank details are never logged.
  'details',
  'req.body.details',
  'accountNumber',
  '*.accountNumber',
  'iban',
  '*.iban',
  'encryptedDetails',
  '*.encryptedDetails',
  // Payout provider webhooks (R7): the signature header and the signing secret are never logged.
  'req.headers["x-fake-payout-signature"]',
  '*.PAYOUT_WEBHOOK_SECRET',
  'webhookSigningSecret',
  '*.webhookSigningSecret',
  'req.body.webhookSigningSecret',
  '*.district',
  '*.street',
  '*.building',
  '*.floor',
  '*.unit',
  '*.postalCode',
  '*.landmark',
  '*.courierNotes',
  '*.contactPhone',
];
