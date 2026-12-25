import { describe, expect, it } from 'vitest';
import { bannerBody, emptyBannerForm, formOfBanner } from '../../src/lib/banners';

const filled = {
  ...emptyBannerForm(),
  imageFileId: 'f',
  altAr: ' عرض ',
  altEn: 'Offer',
  starts: '2027-01-01T10:00',
  ends: '2027-01-02T10:00',
  position: '٣',
};

describe('banner form (T-CONTENT-001)', () => {
  it("reads times in the market's zone and Arabic digits", () => {
    const result = bannerBody(filled, 'Asia/Aden');
    expect(result).toEqual({
      ok: true,
      body: {
        imageFileId: 'f',
        altAr: 'عرض',
        altEn: 'Offer',
        link: null,
        startsAt: '2027-01-01T07:00:00.000Z',
        endsAt: '2027-01-02T07:00:00.000Z',
        position: 3,
        enabled: true,
      },
    });
  });

  it('names what is missing', () => {
    const problem = (over: object) => {
      const r = bannerBody({ ...filled, ...over }, 'UTC');
      return r.ok ? null : r.problem;
    };
    expect(problem({ imageFileId: '' })).toBe('picture');
    expect(problem({ altEn: ' ' })).toBe('text');
    expect(problem({ linkType: 'STORE' })).toBe('link');
    expect(problem({ linkType: 'STORE_TYPE' })).toBe('link');
    expect(problem({ ends: filled.starts })).toBe('times');
    expect(problem({ starts: '' })).toBe('times');
    expect(problem({ position: '1.5' })).toBe('position');
  });

  it('keeps only the link of the chosen kind, and fills the form back', () => {
    const r = bannerBody(
      { ...filled, linkType: 'STORE_TYPE', storeId: 's', storeTypeCode: 'BAKERY' },
      'UTC',
    );
    expect(r.ok && r.body.link).toEqual({ type: 'STORE_TYPE', storeTypeCode: 'BAKERY' });
    if (!r.ok) return;
    const form = formOfBanner(
      {
        ...r.body,
        link: { type: 'STORE_TYPE', storeId: null, storeTypeCode: 'BAKERY' },
      },
      'UTC',
    );
    expect(form).toMatchObject({ starts: filled.starts, ends: filled.ends, position: '3' });
  });
});
