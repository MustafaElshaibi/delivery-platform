import { WASSEL_BRANDING } from '@dp/api-client';
import { describe, expect, it } from 'vitest';
import { contrast, ownColours } from '../../src/lib/brand-colours';

describe('dashboard colour', () => {
  it('is not used while it is the platform default, in any letter case', () => {
    const untouched = WASSEL_BRANDING.colors.primary;
    expect(ownColours(untouched)).toBeNull();
    expect(ownColours(untouched.toLowerCase())).toBeNull();
  });

  it('is not used either while it is the colour a platform once started with', () => {
    expect(ownColours('#0F766E')).toBeNull();
  });

  it('keeps a colour that already reads on white', () => {
    expect(ownColours('#1D4ED8')?.light).toBe('#1d4ed8');
  });

  it.each(['#FFEB3B', '#FFFFFF', '#000000', '#1D4ED8', '#808080'])(
    '%s becomes readable in both themes',
    (typed) => {
      const own = ownColours(typed)!;
      expect(contrast(own.light, '#ffffff')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(own.dark, '#231714')).toBeGreaterThanOrEqual(4.5);
    },
  );
});
