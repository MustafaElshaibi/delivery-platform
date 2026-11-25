import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';
import { useId } from 'react';

/** Minimal shared UI primitives (Tailwind). Same look as admin-web. */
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
      type="button"
      {...props}
      className={`rounded-md px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
    />
  );
}

export function TextField({
  label,
  errors,
  hint,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; errors?: string[]; hint?: string }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      <input
        {...props}
        className="w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
      />
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
      {errors?.map((message) => (
        <span key={message} className="mt-1 block text-xs text-red-600">
          {message}
        </span>
      ))}
    </label>
  );
}

/** Label linked by id (a <select> nested in its <label> is not always resolved by tooling). */
export function SelectField({
  label,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="text-sm">
      <label htmlFor={id} className="mb-1 block font-medium text-slate-700">
        {label}
      </label>
      <select
        id={id}
        {...props}
        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 outline-none focus:border-slate-900"
      >
        {children}
      </select>
    </div>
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

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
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
    CLIENT_NOT_ALLOWED:
      'This account has no active merchant membership. Ask the merchant owner for an invitation.',
    ACCOUNT_SUSPENDED: 'This account is suspended.',
    RATE_LIMITED: 'Too many attempts. Please wait a few minutes and try again.',
    MFA_CODE_INVALID: 'The authentication code is not valid.',
    MFA_REQUIRED: 'Complete two-factor authentication first.',
    FORBIDDEN: 'Your role in this merchant does not allow this.',
    VERIFICATION_FAILED: 'The code is wrong or has expired. Request a new one.',
    WEAK_PASSWORD: 'Choose a longer, less common password (at least 10 characters).',
    VALIDATION_FAILED: 'Some fields are not valid.',
    INVALID_INPUT: 'Some fields are not valid.',
    // Existing accounts accept from the portal home page once signed in. Accounts without any
    // merchant membership cannot sign in to the portal yet (known gap, TASKS.md T-WEB-001).
    INVITATION_REQUIRES_SIGN_IN:
      'An account with this email already exists. If you already work with another merchant, sign in and enter the code on your home page. Otherwise, contact platform support.',
    INVITATION_NOT_VALID:
      'This invitation code is not valid, was already used or has expired. Ask for a new one.',
    ALREADY_MEMBER: 'This person is already a member of the merchant.',
    LAST_OWNER: 'A merchant must keep at least one owner.',
    MEMBER_NOT_FOUND: 'This member no longer exists.',
    MERCHANT_NOT_FOUND: 'This merchant is not available to your account.',
    MERCHANT_NOT_ACTIVE: 'The merchant is not active yet. The platform must approve it first.',
    STORE_NOT_FOUND: 'This branch is not available to your account.',
    STORE_STATE_CONFLICT: 'The branch is not in a state that allows this.',
    INVALID_HOURS: 'The opening hours overlap or are not valid.',
    INVALID_CLOSURE: 'The closure must end after it starts.',
    CLOSURE_NOT_FOUND: 'This closure no longer exists.',
    INVALID_PRICE: 'The price is not valid.',
    CATEGORY_NAME_TAKEN: 'Another category in this branch already has that name.',
    CATEGORY_NOT_FOUND: 'This category no longer exists.',
    PRODUCT_NOT_FOUND: 'This product no longer exists.',
    INVALID_OPTION_RULES:
      'Check the choice limits: the minimum cannot exceed the maximum or the number of choices.',
    INVENTORY_ITEM_NOT_FOUND: 'This stock item no longer exists.',
    STOCK_BELOW_RESERVED:
      'The count cannot be below the quantity already reserved for open orders.',
    INSUFFICIENT_STOCK: 'There is not enough stock.',
    INVENTORY_MODE_LOCKED: 'Stock is reserved for open orders; try again once they finish.',
    ORDER_NOT_FOUND: 'This order is not available to your account.',
    ORDER_STATE_CONFLICT: 'This order changed in the meantime. The list has been refreshed.',
    ACCEPTANCE_DEADLINE_PASSED: 'Too late: the time to accept this order has passed.',
    ORDER_ACTION_NOT_ALLOWED: 'Your role cannot make this change to the order.',
    REASON_REQUIRED: 'Choose a reason.',
    IDEMPOTENCY_IN_PROGRESS: 'This action is still being processed. Wait a moment.',
  };
  return messages[code] ?? fallback;
}

export function describeFailure(error: { code: string; message: string }): string {
  return describeError(error.code, error.message);
}

/** Small state badge. */
export function Badge({
  tone,
  children,
}: {
  tone: 'green' | 'amber' | 'slate' | 'red';
  children: ReactNode;
}) {
  const styles = {
    green: 'bg-emerald-100 text-emerald-800',
    amber: 'bg-amber-100 text-amber-800',
    slate: 'bg-slate-100 text-slate-700',
    red: 'bg-red-100 text-red-700',
  }[tone];
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${styles}`}>{children}</span>;
}
