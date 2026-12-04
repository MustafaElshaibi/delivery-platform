import { DomainError } from '../../../common/errors/domain-error.js';

export const ADDRESS_FIELDS = [
  'region',
  'city',
  'district',
  'street',
  'building',
  'floor',
  'unit',
  'postalCode',
  'landmark',
] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];
export type AddressFieldValues = Partial<Record<AddressField, string | null>>;

export interface AddressFieldRule {
  name: AddressField;
  required: boolean;
}

const rules = (
  visible: readonly AddressField[],
  required: readonly AddressField[] = [],
): AddressFieldRule[] => visible.map((name) => ({ name, required: required.includes(name) }));

/**
 * Which fields a country shows and requires (owner decision, session 30; ADR-0023). The pin and
 * the description are always required. Only Yemen has approved rules; no other country's postal
 * or statutory rules are invented. These move to the dashboard with the COUNTRY policy scope
 * (T-CONFIG-005).
 */
const COUNTRY_RULES: Readonly<Record<string, AddressFieldRule[]>> = {
  YE: rules(
    ['region', 'city', 'district', 'street', 'building', 'floor', 'unit', 'landmark'],
    ['region', 'city', 'district'],
  ),
};
const DEFAULT_RULES = rules(ADDRESS_FIELDS);

export const addressRulesFor = (country: string): AddressFieldRule[] =>
  COUNTRY_RULES[country] ?? DEFAULT_RULES;

export function assertAddressFields(country: string, values: AddressFieldValues): void {
  const missing = addressRulesFor(country).filter((r) => r.required && !values[r.name]?.trim());
  if (missing.length > 0) {
    throw new DomainError(
      'RULE_VIOLATION',
      'ADDRESS_FIELDS_REQUIRED',
      'Fill in the required address fields.',
      missing.map((r) => ({ field: r.name, issue: 'required' })),
    );
  }
}

/** The one line couriers and support read: typed parts, then the customer's description. */
export function addressLine(values: AddressFieldValues, details: string): string {
  const parts = ADDRESS_FIELDS.map((name) => {
    const value = values[name]?.trim();
    if (!value) return null;
    if (name === 'building') return `Bldg ${value}`;
    if (name === 'floor') return `Floor ${value}`;
    if (name === 'unit') return `Unit ${value}`;
    return value;
  }).filter((p) => p !== null);
  return parts.length === 0 ? details : `${parts.join(', ')} — ${details}`;
}
