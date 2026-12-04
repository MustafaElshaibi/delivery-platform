import { getCountries, getCountryCallingCode } from 'libphonenumber-js/max';

export interface PhoneCountry {
  code: string;
  dialCode: string;
  nameEn: string;
  nameAr: string;
}

const en = new Intl.DisplayNames(['en'], { type: 'region' });
const ar = new Intl.DisplayNames(['ar'], { type: 'region' });

/** Every country a phone number can be entered for, whether or not the platform operates there. */
export const PHONE_COUNTRIES: readonly PhoneCountry[] = getCountries()
  .map((code) => ({
    code,
    dialCode: getCountryCallingCode(code),
    nameEn: en.of(code) ?? code,
    nameAr: ar.of(code) ?? code,
  }))
  .sort((a, b) => a.nameEn.localeCompare(b.nameEn, 'en'));
