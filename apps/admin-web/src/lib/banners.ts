/** The banner form of the console (T-CONTENT-001): what is typed, and the request it makes. */
import { toAsciiDigits } from './digits';
import { isoToZonedLocal, zonedLocalToIso } from './zoned-time';

export interface BannerForm {
  imageFileId: string;
  altAr: string;
  altEn: string;
  linkType: '' | 'STORE' | 'STORE_TYPE';
  storeId: string;
  storeTypeCode: string;
  /** `datetime-local` values: wall time in the market's zone. */
  starts: string;
  ends: string;
  position: string;
  enabled: boolean;
}

export interface BannerRecord {
  imageFileId: string;
  altAr: string;
  altEn: string;
  link: {
    type: 'STORE' | 'STORE_TYPE';
    storeId: string | null;
    storeTypeCode: string | null;
  } | null;
  startsAt: string;
  endsAt: string;
  position: number;
  enabled: boolean;
}

export const emptyBannerForm = (): BannerForm => ({
  imageFileId: '',
  altAr: '',
  altEn: '',
  linkType: '',
  storeId: '',
  storeTypeCode: '',
  starts: '',
  ends: '',
  position: '0',
  enabled: true,
});

export function formOfBanner(b: BannerRecord, timeZone: string): BannerForm {
  return {
    imageFileId: b.imageFileId,
    altAr: b.altAr,
    altEn: b.altEn,
    linkType: b.link?.type ?? '',
    storeId: b.link?.storeId ?? '',
    storeTypeCode: b.link?.storeTypeCode ?? '',
    starts: isoToZonedLocal(b.startsAt, timeZone),
    ends: isoToZonedLocal(b.endsAt, timeZone),
    position: String(b.position),
    enabled: b.enabled,
  };
}

export type BannerProblem = 'picture' | 'text' | 'link' | 'times' | 'position';

export function bannerBody(form: BannerForm, timeZone: string) {
  const fail = (problem: BannerProblem) => ({ ok: false as const, problem });
  if (!form.imageFileId) return fail('picture');
  if (!form.altAr.trim() || !form.altEn.trim()) return fail('text');
  if (
    (form.linkType === 'STORE' && !form.storeId) ||
    (form.linkType === 'STORE_TYPE' && !form.storeTypeCode)
  ) {
    return fail('link');
  }
  const startsAt = zonedLocalToIso(form.starts, timeZone);
  const endsAt = zonedLocalToIso(form.ends, timeZone);
  if (!startsAt || !endsAt || endsAt <= startsAt) return fail('times');
  const position = toAsciiDigits(form.position).trim();
  if (!/^\d{1,6}$/.test(position) || Number(position) > 100000) return fail('position');
  const link =
    form.linkType === 'STORE'
      ? { type: 'STORE' as const, storeId: form.storeId }
      : form.linkType === 'STORE_TYPE'
        ? { type: 'STORE_TYPE' as const, storeTypeCode: form.storeTypeCode }
        : null;
  return {
    ok: true as const,
    body: {
      imageFileId: form.imageFileId,
      altAr: form.altAr.trim(),
      altEn: form.altEn.trim(),
      link,
      startsAt,
      endsAt,
      position: Number(position),
      enabled: form.enabled,
    },
  };
}
