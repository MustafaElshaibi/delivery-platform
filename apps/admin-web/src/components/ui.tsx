import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

/** Minimal shared UI primitives (Tailwind). */
export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      {title && <h2 className="mb-4 text-lg font-semibold">{title}</h2>}
      {children}
    </section>
  );
}

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'danger' | 'ghost' }) {
  const styles = {
    primary: 'bg-slate-900 text-white hover:bg-slate-700',
    danger: 'bg-red-600 text-white hover:bg-red-500',
    ghost: 'bg-transparent text-slate-700 hover:bg-slate-100',
  }[variant];
  return (
    <button
      {...props}
      className={`rounded-md px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
    />
  );
}

export function TextField({
  label,
  errors,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; errors?: string[] }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      <input
        {...props}
        className="w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
      />
      {errors?.map((message) => (
        <span key={message} className="mt-1 block text-xs text-red-600">
          {message}
        </span>
      ))}
    </label>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
    >
      {children}
    </div>
  );
}

/** TanStack Form + Standard Schema errors → plain strings. */
export function errorMessages(errors: readonly unknown[]): string[] {
  return errors
    .map((e) => (typeof e === 'string' ? e : (e as { message?: string } | null)?.message))
    .filter((m): m is string => Boolean(m));
}

/** User-facing text for API error codes (codes are stable; messages may be localised later). */
export function describeError(code: string, fallback: string): string {
  const messages: Record<string, string> = {
    INVALID_CREDENTIALS: 'Email or password is incorrect.',
    CLIENT_NOT_ALLOWED: 'This account cannot use the administration console.',
    ACCOUNT_SUSPENDED: 'This account is suspended.',
    RATE_LIMITED: 'Too many attempts. Please wait a few minutes and try again.',
    MFA_CODE_INVALID: 'The authentication code is not valid.',
    FORBIDDEN: 'You do not have permission to do this.',
    USER_NOT_FOUND: 'No user with this ID.',
    LAST_SUPER_ADMIN: 'The last active super administrator cannot be suspended or removed.',
    IDENTIFIER_UNAVAILABLE: 'An account with this email already exists.',
    EMAIL_REQUIRED: 'Staff roles need an account with an email address.',
    VERIFICATION_FAILED: 'The code is wrong or has expired. Request a new one.',
    WEAK_PASSWORD: 'Choose a longer, less common password (at least 10 characters).',
    VALIDATION_FAILED: 'Some fields are not valid.',
    MFA_REQUIRED: 'Complete two-factor authentication first.',
    CITY_CODE_TAKEN: 'A city with this code already exists.',
    INVALID_CITY: 'Use a code of lowercase letters, digits or dashes (for example sanaa).',
    INVALID_TIMEZONE: 'Use an exact IANA time zone name, for example Asia/Aden.',
    CITY_NOT_FOUND: 'This city no longer exists.',
    MARKET_NOT_FOUND: 'This market no longer exists.',
    MERCHANT_NOT_FOUND: 'This merchant no longer exists.',
    MERCHANT_STATE_CONFLICT: 'The merchant cannot move to that status from its current one.',
    STORE_CITY_OUTSIDE_MARKET: "The branch's city is not in the merchant's market.",
    STORE_STATE_CONFLICT: 'The branch is not in a state that allows this.',
    INVALID_LOCATION: 'The map location is not valid.',
    MARKET_CODE_TAKEN: 'A market with this code already exists.',
    UNSUPPORTED_CURRENCY: 'This currency is not supported.',
    INVALID_CASH_ROUNDING: 'Cash rounding must be a whole number of minor units (1–1000000).',
    INVALID_BOUNDARY: 'The boundary is not a valid shape.',
    SERVICE_AREA_NAME_TAKEN: 'Another area in this city already has that name.',
    SERVICE_AREA_NOT_FOUND: 'This service area no longer exists.',
    COURIER_NOT_FOUND: 'This courier no longer exists.',
    COURIER_STATE_CONFLICT: 'The courier cannot move to that status from the current one.',
    COURIER_HAS_ACTIVE_DELIVERY:
      'The courier is holding a delivery (or the goods of a failed one). Resolve that first.',
    COURIER_NOT_ELIGIBLE:
      'This courier cannot take the delivery now (offline, suspended or in another market).',
    DELIVERY_NOT_FOUND: 'This delivery no longer exists.',
    DELIVERY_ALREADY_ASSIGNED: 'A courier already has this delivery. The list is refreshed.',
    CASH_EXPOSURE_LIMIT: 'The courier holds too much cash to take another cash delivery.',
    INCIDENT_NOT_FOUND: 'This incident no longer exists.',
    INCIDENT_ALREADY_RESOLVED: 'Someone already resolved this incident.',
    RETURN_NOT_CONFIRMED: 'The branch has not confirmed that the goods are back.',
    REASON_REQUIRED: 'Enter a reason (at least 3 characters).',
    MARKET_NOT_READY: 'The market is not ready to be activated:',
    PARENT_INACTIVE: 'Activate the level above first (country, then region).',
    CHILDREN_ACTIVE: 'Deactivate what is below it first.',
    REGION_CODE_TAKEN: 'A region with this code already exists in this country.',
    REGION_NOT_IN_MARKET_COUNTRY: "The region is not in the market's country.",
    REGION_FIXED: 'A city cannot move to another region.',
    REGION_REQUIRED: "Choose the city's region.",
    COUNTRY_FIXED: 'A market cannot change its country.',
    COUNTRY_REQUIRED: "Choose the market's country.",
    COUNTRY_NOT_FOUND: 'This country is not configured.',
    MARKET_COUNTRY_REQUIRED: "Set the market's country before adding cities to it.",
    POLICY_REVISION_CONFLICT:
      'Someone changed this policy meanwhile. It was reloaded; check and try again.',
    POLICY_VALUE_INVALID: 'Some values are outside the allowed range.',
    POLICY_SCOPE_NOT_ALLOWED: 'This policy cannot be set at this level.',
    POLICY_CURRENCY_MISMATCH: 'Use the currency of this market.',
    POLICY_SUBJECT_NOT_FOUND: 'This market, city, branch or courier does not exist.',
    POLICY_NOT_FOUND: 'There is no such policy.',
    HANDOVER_EXCEEDS_HELD_CASH: 'This is more than the courier holds.',
    INVALID_AMOUNT: 'Enter a positive amount.',
    CASH_LIMIT_NOT_CONFIGURED:
      'No courier cash limit is configured for this market, so cash deliveries cannot be assigned.',
    PAYLOAD_TOO_LARGE:
      'This is too large to send. For a boundary, simplify it (fewer points) and try again.',
  };
  return messages[code] ?? fallback;
}

/** describeError plus the server's reason where it helps (e.g. where a polygon crosses itself). */
export function describeFailure(error: {
  code: string;
  message: string;
  details?: { issue: string }[];
}): string {
  const base = describeError(error.code, error.message);
  return (error.code === 'INVALID_BOUNDARY' ||
    error.code === 'POLICY_VALUE_INVALID' ||
    error.code === 'MARKET_NOT_READY') &&
    error.details?.length
    ? `${base} ${error.details.map((d) => d.issue).join('; ')}`
    : base;
}
