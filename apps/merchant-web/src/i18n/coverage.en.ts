/** English texts of the delivery area card (ADR-0052). `coverage.ar.ts` provides the same keys. */
export const coverageEn = {
  title: 'Where you deliver',
  intro: 'Your branch and the zones it delivers to.',
  mapLabel: 'Map of the branch and its delivery zones. The list below names the same zones.',
  served: 'You deliver here',
  notServed: 'You do not deliver here',
  inactive: 'Not open yet',
  limit: (km: string) => `Up to ${km} km from the branch, in a straight line (dashed circle).`,
  none: 'No zone is set for this branch yet, so customers cannot see it.',
  change: 'Zones and the branch’s place are set by the platform. Ask support to change them.',
  ask: 'Ask support',
};

export type CoverageMessages = typeof coverageEn;
