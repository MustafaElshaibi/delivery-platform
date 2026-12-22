export function formatMinor(amount: bigint, exponent: number): string {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 9)
    throw new RangeError('currency exponent');
  const sign = amount < 0n ? '-' : '';
  const digits = (amount < 0n ? -amount : amount).toString().padStart(exponent + 1, '0');
  return exponent === 0
    ? sign + digits
    : `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/** The two CSV cells of an amount: exact minor units and the currency-formatted text. */
export function moneyCells(minor: string | bigint, exponent: number): [string, string] {
  return [minor.toString(), formatMinor(BigInt(minor), exponent)];
}

/** Escapes spreadsheet formulas before RFC 4180 quoting. */
export function csvCell(value: string): string {
  // A plain negative number cannot be a formula, so signed amounts stay numeric.
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function csvRow(values: readonly string[]): string {
  return values.map(csvCell).join(',') + '\r\n';
}

export function trialBalanceTotals(rows: readonly { debitMinor: bigint; creditMinor: bigint }[]) {
  const debitMinor = rows.reduce((sum, row) => sum + row.debitMinor, 0n);
  const creditMinor = rows.reduce((sum, row) => sum + row.creditMinor, 0n);
  return { debitMinor, creditMinor, balanced: debitMinor === creditMinor };
}
