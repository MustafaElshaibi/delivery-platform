/**
 * A typed recovery code in the form the API takes: seven groups of four, or two of five for a code
 * issued before D-117. Spaces, missing dashes and capitals are fine. Null when it is neither.
 */
export function recoveryCodeOf(input: string): string | null {
  const hex = input.replace(/[\s-]/g, '').toLowerCase();
  if (/^[0-9a-f]{28}$/.test(hex)) return hex.match(/.{4}/g)!.join('-');
  if (/^[0-9a-f]{10}$/.test(hex)) return `${hex.slice(0, 5)}-${hex.slice(5)}`;
  return null;
}
