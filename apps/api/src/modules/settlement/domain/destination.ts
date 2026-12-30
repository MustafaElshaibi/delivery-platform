/**
 * Payout destination details (settlement-lifecycle §5.5). Framework-free. The details are
 * encrypted before storage and never leave the service; only the mask is shown.
 */
export interface DestinationDetails {
  /** Bank transfer: the account holder. Cash: who receives it. */
  name: string;
  bankName?: string;
  accountNumber?: string;
  iban?: string;
  phone?: string;
}

const NAME = /^[^\p{Cc}]{2,120}$/u;
const ACCOUNT = /^[A-Z0-9]{4,34}$/;
const IBAN = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;
const PHONE = /^\+[1-9][0-9]{6,14}$/;

export interface DetailsProblem {
  field: string;
  issue: string;
}

/**
 * Trims, removes spaces from numbers and keeps only the fields of the method. A provider pays into
 * a bank account, so PROVIDER takes the bank fields.
 */
export function normaliseDetails(
  method: 'BANK_TRANSFER' | 'CASH' | 'PROVIDER',
  raw: DestinationDetails,
): { details: DestinationDetails } | { problems: DetailsProblem[] } {
  const compact = (v: string | undefined) => v?.replace(/[\s-]/g, '').toUpperCase() || undefined;
  const text = (v: string | undefined) => v?.trim() || undefined;
  const problems: DetailsProblem[] = [];
  const name = text(raw.name) ?? '';
  if (!NAME.test(name)) problems.push({ field: 'name', issue: '2–120 characters' });

  if (method === 'CASH') {
    const phone = raw.phone?.replace(/[\s-]/g, '') || undefined;
    if (phone && !PHONE.test(phone)) problems.push({ field: 'phone', issue: 'E.164 number' });
    return problems.length > 0 ? { problems } : { details: { name, ...(phone ? { phone } : {}) } };
  }

  const bankName = text(raw.bankName);
  const accountNumber = compact(raw.accountNumber);
  const iban = compact(raw.iban);
  if (!bankName || !NAME.test(bankName)) {
    problems.push({ field: 'bankName', issue: '2–120 characters' });
  }
  if (!accountNumber && !iban) {
    problems.push({ field: 'accountNumber', issue: 'an account number or an IBAN is required' });
  }
  if (accountNumber && !ACCOUNT.test(accountNumber)) {
    problems.push({ field: 'accountNumber', issue: '4–34 letters or digits' });
  }
  if (iban && !IBAN.test(iban)) problems.push({ field: 'iban', issue: 'not an IBAN' });
  if (problems.length > 0) return { problems };
  return {
    details: {
      name,
      bankName,
      ...(accountNumber ? { accountNumber } : {}),
      ...(iban ? { iban } : {}),
    },
  };
}

/** Do two stored (normalised) bank details name one account? By IBAN or by account number. */
export function sameBankAccount(a: DestinationDetails, b: DestinationDetails): boolean {
  const numbers = (d: DestinationDetails) => [d.iban, d.accountNumber].filter(Boolean);
  const theirs = numbers(b);
  return numbers(a).some((n) => theirs.includes(n));
}

/** The last four characters only. */
export function maskedDetails(
  method: 'BANK_TRANSFER' | 'CASH' | 'PROVIDER',
  d: DestinationDetails,
): string {
  const value = method === 'CASH' ? d.phone : (d.iban ?? d.accountNumber);
  return value ? `••••${value.slice(-4)}` : '••••';
}
