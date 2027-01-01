# Field-level access: who reads and writes personal and secret fields

ASVS 8.1.2, T-SEC-004. [`authorization.md`](authorization.md) says who may call a route. This page says which personal or secret fields that route returns or accepts, and what is left out for whom. The levels (L3, L4) are defined in [`data-protection.md`](data-protection.md).

`pnpm openapi:lint` fails when a schema of `openapi.json` has a field with a personal or secret name that has no line here (`scripts/check-docs-coverage.mjs`). It knows fields by name only: free text, such as notes and support messages, is not checked.

## Rules for every field

1. **An answer is built field by field.** Services return declared views; a database row is never returned as it is.
2. **Unknown input is refused.** A request with a field its DTO does not declare gets 400 (`forbidNonWhitelisted`), so a role, price, status or owner cannot be slipped in.
3. **The server decides, not the client:** roles, permissions, prices, fees, totals, payment results, order and delivery status, owner ids and audit data have no writable field in any customer, courier or merchant request, except where the route's own purpose is that decision (accepting an order, for example).
4. **Lists show less than profiles.** Staff lists mask phone and email; opening a profile or an order shows them and writes an audit row.
5. **Secrets go one way.** They are accepted and never returned, or returned once when created.

Permission names below are held by the staff roles listed in `HOLDERS` of the [authorization matrix](../apps/api/test/helpers/authz-matrix.ts).

## Accounts

| Schema | Fields | Read by | Written by |
|---|---|---|---|
| `MeDto` | `phone`, `email` | The account itself | Not here: a change needs a recent sign-in and a code sent to the new contact |
| `AdminUserDto` | `phone`, `email` | `users.read`; every view is audited | Nobody |
| `RegisterCustomerDto` | `phone`, `password` | — | The person registering |
| `LoginDto`, `StepUpDto`, `AcceptInvitationDto`, `InvitationCodeRequestDto` | `password` | Never returned | The account holder |
| `ChangePasswordDto` | `currentPassword`, `newPassword` | Never returned | The account itself |
| `ChangeIdentifierDto` | `currentPassword` | Never returned | The account itself |
| `PasswordResetConfirmDto` | `newPassword` | Never returned | Whoever holds the code sent to the contact |
| `RegisterResponseDto`, `TokensResponseDto` | `accessToken`, `refreshToken` | The client that signed in, once | — |
| `RefreshDto` | `refreshToken` | — | The client that holds it |
| `MfaEnrollmentDto` | `secret` | The account itself, during enrolment only | The server |
| `RecoveryCodesDto` | `recoveryCodes` | The account itself, once when created | The server |
| `CreateStaffDto` | `email` | — | `roles.platform.manage` |

## Customers: addresses and orders

| Schema | Fields | Read by | Written by |
|---|---|---|---|
| `AddressDto` | `contactName`, `contactPhone`, `courierNotes`, `location` | The customer who owns it | See the next line |
| `CreateAddressDto`, `UpdateAddressDto` | `contactName`, `contactPhone`, `courierNotes`, `location` | — | The customer who owns it |
| `LocationDto` | `lat` (and `lng`) | As the address it belongs to | As the address |
| `OrderAddressDto` | `contactName`, `contactPhone`, `courierNotes`, `location` | The customer of the order; `orders.read`, audited | Nobody: a copy taken when the order is placed |
| `OrderLocationDto` | `lat` (and `lng`) | As `OrderAddressDto` | Nobody |
| `StaffOrderDto` | `customerId` | `orders.read`, audited | Nobody |
| `StaffClaimDto` | `customerId` | `payments.read` | Nobody |
| `CustomerDirectoryRowDto` | `phoneMasked`, `emailMasked` | `users.read`, last digits only | Nobody |
| `DeliveryPinDto` | `pin` | The customer of the order, only in the answer that issued it | The server |
| `ReceiptSupportDto` | `phone`, `email` | The platform's support contact, on receipts | Branding settings |

**The store never gets the customer's contact.** The merchant's order views (`MerchantOrderDto`, `MerchantOrderDetailDto`) have items, notes, totals and history, but no customer name, phone or address. Reviews shown to merchants and to the public name no customer and no courier.

## Couriers

| Schema | Fields | Read by | Written by |
|---|---|---|---|
| `CourierDto` | `phone`, `location` | The courier; `couriers.manage` | `location` by the courier's app, `phone` through the account |
| `CourierLocationDto` | `lat` (and `lng`) | As `CourierDto` | The courier's app |
| `LocationFixDto` | `lat` (and `lng`) | — | The signed-in courier, for themself |
| `CourierDirectoryRowDto` | `phoneMasked` | `courier_cash.read` with `deliveries.manage` | Nobody |
| `CourierDirectoryProfileDto` | `phone` | `courier_cash.read` with `deliveries.manage`, audited | Nobody |
| `AssignableCourierDto` | `phone` | `deliveries.manage` | Nobody |
| `CourierContactDto` | `phone` (and the first name) | The customer of the order, only while the courier has it, and only where policy `delivery.contact` allows calls | Nobody |
| `CourierNominationDto` | `phone` | The merchant that nominated; masked until the person accepts | See the next line |
| `NominateCourierDto` | `phone` | — | The merchant's own team |
| `MerchantCourierDto` | `phone` | The merchant that employs the courier | Nobody |
| `CustomerContactDto` | `phone`, `addressLabel`, `addressDetails`, `courierNotes` | The assigned courier, only while the delivery is their current one | Nobody |
| `PointDto` | `lat` (and `lng`) | In an offer, the store only; the drop-off point once the courier has accepted | Nobody |
| `DeliveredDto` | `pin` | Never returned | The assigned courier; wrong codes are counted |
| `TrackingPositionDto` | `lat` (and `lng`) | The customer of the order: the courier's position, rounded, only while on the way | Nobody |
| `TrackingPointDto` | `lat` (and `lng`) | The customer of the order | Nobody |
| `RouteFromDto` | `lat` (and `lng`) | — | The signed-in courier, for themself; not stored |
| `CourierPositionDto` | `lat` (and `lng`) | Staff with `deliveries.manage` and `couriers.manage`, for couriers on duty | Nobody |
| `MapPlaceDto` | `lat` (and `lng`) | Any signed-in person: a public place found by the place search | Nobody |

An offer shows distances and the store, not the customer's name, phone or address.

## Merchants and stores

| Schema | Fields | Read by | Written by |
|---|---|---|---|
| `MerchantApplicationRequestDto` | `phone`, `location` | — | The applicant |
| `OwnMerchantApplicationDto` | `signInEmail` | The applicant | — |
| `MerchantApplicationSummaryDto` | `applicantPhone` | `merchants.manage` | Nobody |
| `MerchantApplicationDetailDto` | `applicantPhone`, `phone`, `location` | `merchants.manage` | Nobody |
| `MerchantDetailDto` | `contactEmail`, `contactPhone` | `merchants.manage` | See the next line |
| `CreateMerchantDto` | `contactEmail`, `contactPhone` | — | `merchants.manage` |
| `MemberDto` | `email` | Members of the merchant who may manage its team; `merchants.manage` | Nobody |
| `PendingInvitationDto` | `email` | `merchants.manage` | Nobody |
| `InvitationDto` | `email` | — | Members who may invite; `merchants.manage` |
| `InvitationIssuedDto` | `email` | Whoever sent the invitation | — |
| `StoreDto` | `phone`, `location` | Members with that branch; `merchants.manage` | See the next lines |
| `CreateStoreDto` | `phone`, `location` | — | `merchants.manage` |
| `MerchantStoreSettingsDto` | `phone` | — | Members who may change the branch |
| `StoreLocationDto` | `lat` (and `lng`) | As the store it belongs to | As the store |
| `StoreCoverageMapDto` | `location` | As `StoreLocationDto` | Nobody |
| `MapStoreDto` | `lat` (and `lng`) | Staff with `deliveries.manage` and `couriers.manage` | Nobody |
| `PublicStoreDto` | `location` | Everyone (L1). The store's phone is not public | — |
| `StaffWaitingOrderDto`, `StaffLaterOrderDto`, `StaffLateOrderDto` | `storePhone` | `orders.read` together with `merchants.manage` or `support.manage`; `null` for others | Nobody |

## Money

| Schema | Fields | Read by | Written by |
|---|---|---|---|
| `DestinationDetailsDto` | `accountNumber`, `iban`, `phone` | Never returned; stored encrypted | `payout_destinations.manage` |
| `DestinationDto` | `maskedDetails` | `settlements.read`: last four characters | The server |
| `PayoutDto` | `maskedDestination` | `settlements.read` | The server |
| `PartyPayoutDto` | `maskedDestination` | The courier or merchant who is paid | The server |

## Providers and platform settings

| Schema | Fields | Read by | Written by |
|---|---|---|---|
| `PaymentCreateDto`, `PaymentUpdateDto` | `credentials` | Never returned (`hasCredentials` only); stored encrypted | `payments.providers.manage` |
| `CreateProviderDto`, `UpdateProviderDto` | `credentials` | Never returned (`hasCredentials` only); stored encrypted | `communications.manage` |
| `TestSendDto` | `phone` | — | `communications.manage` |
| `BrandingSupportDto` | `phone`, `email` | Everyone (L1): the platform's own contact | `branding.manage` |
