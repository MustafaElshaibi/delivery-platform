/** Where a signed-in staff member must go next, given the session's MFA state. */
export function nextStepFor(mfa: string): '/' | '/mfa/setup' | '/mfa/verify' {
  if (mfa === 'ENROLLMENT_REQUIRED') return '/mfa/setup';
  if (mfa === 'PENDING_VERIFICATION') return '/mfa/verify';
  return '/';
}
