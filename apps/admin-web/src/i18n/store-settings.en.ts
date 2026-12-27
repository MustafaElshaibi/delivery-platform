/** English texts of T-WEB-021. `store-settings.ar.ts` provides the same keys. */
export const storeSettingsEn = {
  open: 'Settings',
  title: (branch: string) => `Settings: ${branch}`,
  delivery: 'Who delivers',
  deliveryNote: 'Orders already placed keep the way they were placed with.',
  deliveryHint: {
    PLATFORM_ONLY: 'The platform’s couriers bring every order.',
    STORE_ONLY:
      'Only the store’s approved couriers. Without one for this branch, customers cannot order. Cash only.',
    STORE_FIRST_THEN_PLATFORM:
      'The store’s couriers are asked first; without an answer the order goes to the platform’s. Cash only.',
  },
  inventory: 'Stock',
  inventoryMode: { AVAILABILITY_ONLY: 'Available or sold out', TRACKED: 'Counted' },
  inventoryHint: {
    AVAILABILITY_ONLY: 'The store marks a product as available or sold out.',
    TRACKED:
      'Every product has a quantity, and an order takes from it. A product that was never counted starts at 0 and is sold out until the store enters a quantity.',
  },
  saveDelivery: 'Save delivery',
  saveInventory: 'Save stock',
  saved: 'Saved.',
  removeMember: 'Remove',
  removeMemberOf: (name: string) => `Remove ${name}`,
  removeTitle: 'Remove this member?',
  removeText: (name: string) =>
    `${name} loses access to this merchant at once. To return, they need a new invitation.`,
  removeConfirm: 'Remove member',
  removed: (name: string) => `${name} was removed.`,
};

export const storageEn = {
  title: 'File storage',
  intro: 'Where pictures, documents and photos are kept.',
  state: 'State',
  ok: 'Working',
  notConfigured: 'Not set up',
  unreachable: 'Not reachable',
  okText: 'Files can be uploaded and opened.',
  notConfiguredText:
    'Uploads are switched off. The storage settings of the server are missing; everything else works.',
  unreachableText:
    'Files cannot be uploaded or opened now. Check that the storage service runs and that its login is right.',
  publicBucket: 'Public files',
  publicHint: 'Logos, product pictures and banners',
  privateBucket: 'Private files',
  privateHint: 'Documents of couriers and merchants, and evidence photos',
  detail: 'Answer of the storage',
  again: 'Check again',
};

export const storeSettingsErrorsEn = {
  LAST_OWNER: 'A merchant must keep at least one owner. Invite another owner first.',
  MEMBER_NOT_FOUND: 'This member was already removed.',
  INVENTORY_MODE_LOCKED: 'Stock is reserved for open orders; try again once they finish.',
};
