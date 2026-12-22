/**
 * English texts of merchant couriers and delivery legs (T-DELIVERY-011). The Arabic file
 * mirrors them.
 */
export const merchantCouriersEn = {
  kindFilter: 'Courier kind',
  allKinds: 'All kinds',
  kind: { PLATFORM: 'Platform courier', MERCHANT: 'Store courier' } as Record<string, string>,
  worksFor: (merchant: string) => `Works for ${merchant}`,
  employmentEnded: 'Employment ended by the store',
  cashNote: (merchant: string) =>
    `Cash this courier collects on store deliveries is held by ${merchant}, not by the platform. The platform sets no cash limit, pay or bonus for them.`,
  theStore: 'the store',
  legLabel: 'Delivered by',
  leg: { STORE: 'Store courier', PLATFORM: 'Platform courier' } as Record<string, string>,
  fits: {
    PLATFORM: 'Only platform couriers can be assigned to this delivery.',
    STORE_ONLY:
      "Only the store's own couriers can be assigned; this store does not use platform couriers.",
    STORE_FIRST:
      "Only the store's own couriers can be assigned. To assign a platform courier, first give the delivery to platform couriers.",
    STORE_CUSTODY: "Only the store's own couriers can take over this delivery.",
  },
  noStoreCourier: 'No courier of this store is online and free right now.',
  toPlatform: 'Give to platform couriers',
  toPlatformHelp:
    "Stops waiting for the store's couriers: the delivery is offered to platform couriers. The customer pays the same; the delivery fee then belongs to the platform. It cannot be given back to the store.",
  toPlatformReason: 'Why (recorded in the audit log)',
  toPlatformDone: (ref: string) => `Order ${ref} is now offered to platform couriers.`,
  custodyLabel: 'Cash held by',
  custody: {
    PLATFORM: 'the courier, for the platform',
    MERCHANT: 'the store (not in the books of the platform)',
  } as Record<string, string>,
  closeNoEffect: 'Close, no effect on the books',
  noEffect: 'Closed with no effect on the books',
};

export const merchantCourierErrorsEn = {
  CASH_HELD_BY_MERCHANT:
    'The store holds this cash, so the platform books nothing for it: it can only be closed without a ledger effect.',
  RESOLUTION_NOT_ALLOWED: 'A difference in platform cash must be settled through the books.',
  DELIVERY_NOT_ON_STORE_LEG:
    'This delivery is no longer waiting for a store courier. It was reloaded.',
  DELIVERY_VERSION_CONFLICT: 'The delivery changed meanwhile. It was reloaded; try again.',
  COURIER_EMPLOYMENT_ENDED:
    'The store has ended this employment. The person needs a new nomination or their own application.',
};
