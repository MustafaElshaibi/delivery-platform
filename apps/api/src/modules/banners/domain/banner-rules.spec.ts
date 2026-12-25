import { altText, assertPeriod, bannerState } from './banner-rules.js';

const at = (iso: string) => new Date(iso);
const banner = {
  enabled: true,
  startsAt: at('2027-01-01T00:00:00Z'),
  endsAt: at('2027-01-02T00:00:00Z'),
};

describe('banner rules', () => {
  it('runs from the start up to, not including, the end', () => {
    expect(bannerState(banner, at('2026-12-31T23:59:59.999Z'))).toBe('SCHEDULED');
    expect(bannerState(banner, banner.startsAt)).toBe('ACTIVE');
    expect(bannerState(banner, at('2027-01-01T23:59:59.999Z'))).toBe('ACTIVE');
    expect(bannerState(banner, banner.endsAt)).toBe('ENDED');
  });

  it('is off while switched off, and ended once over either way', () => {
    const off = { ...banner, enabled: false };
    expect(bannerState(off, banner.startsAt)).toBe('OFF');
    expect(bannerState(off, at('2026-12-01T00:00:00Z'))).toBe('OFF');
    expect(bannerState(off, banner.endsAt)).toBe('ENDED');
  });

  it('refuses an end that is not after the start', () => {
    expect(() => assertPeriod(banner.startsAt, banner.startsAt)).toThrow('period');
    expect(() => assertPeriod(banner.endsAt, banner.startsAt)).toThrow('period');
    expect(() => assertPeriod(banner.startsAt, banner.endsAt)).not.toThrow();
  });

  it('tidies the alternative text and refuses empty or long text', () => {
    expect(altText('  خصم \n اليوم ', 'altAr')).toBe('خصم اليوم');
    expect(() => altText('   ', 'altEn')).toThrow();
    expect(() => altText('x'.repeat(151), 'altEn')).toThrow();
  });
});
