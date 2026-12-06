import { purgeAllowed } from './retention-gate.js';

describe('purgeAllowed (D-023)', () => {
  it('blocks production until it is approved', () => {
    expect(purgeAllowed('production', false)).toBe(false);
    expect(purgeAllowed('production', true)).toBe(true);
  });

  it('allows development, test and staging', () => {
    for (const env of ['development', 'test', 'staging']) {
      expect(purgeAllowed(env, false)).toBe(true);
    }
  });
});
