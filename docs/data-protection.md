# Data classification and protection

Which data the platform handles, its protection level (ASVS 14.1.1) and what each level requires (ASVS 14.1.2). **The levels are proposed by the engineering review and await the owner's confirmation** (D-098 in [`open-decisions.md`](open-decisions.md)). They are not legal advice.

A requirement says what must hold. "Gap" in the last table says where it does not hold yet.

## Classification

| Level | Data |
|---|---|
| **L4 Secret** | Passwords, one-time codes, delivery PINs, TOTP secrets, recovery codes; access, refresh, invitation and reset tokens, socket tickets, session cookies (access tokens are only encoded, so whoever holds one reads its claims); presigned URLs and hosted payment page links; encryption and signing keys, provider credentials, database and storage passwords; backup passphrases |
| **L3 Restricted personal and financial** | Payout bank details; identity and business documents of couriers and merchants; evidence photos and files (incidents, refunds, payouts, adjustments); delivery addresses and coordinates; courier location; phone numbers and email addresses |
| **L2 Confidential** | Names, order contents and history, support tickets and messages, reviews, merchant sales and statements, ledger and settlement records, audit rows, IP addresses in audit and session records, staff search terms |
| **L1 Public** | Published store and product information and pictures, platform branding, map tiles, the public configuration endpoints |

## Requirements for each level

| Topic | L4 Secret | L3 Restricted | L2 Confidential | L1 Public |
|---|---|---|---|---|
| In transit | TLS on every public connection | TLS | TLS | TLS |
| At rest in the database | Never in clear: a password hash, keyed or plain hash of a random value, or authenticated encryption ([`cryptography.md`](cryptography.md)) | Bank details encrypted by the application; other values may be clear inside the database, reachable only by the application's account | May be clear inside the database | — |
| Integrity | Authenticated encryption or signature | Files: type checked and SHA-256 recorded; financial rows immutable | Financial and audit rows immutable | Server-generated object names |
| Access | Only the code that verifies or uses it; never returned by the API after creation | Permission and ownership checked on every access; staff reads of documents and profiles audited | Permission and ownership checked | Anyone |
| Logs, traces, errors | Never | Never (ids only); redaction list extended with each new field | Ids and codes only; no free text | Allowed |
| URLs and browser storage | Never in a URL except a short-lived presigned or one-time link; never in browser storage except the sealed HttpOnly cookie | Not in URLs; not in browser storage | Not in browser storage | Allowed |
| Responses and caches | `no-store` | `no-store`; signed downloads at most 5 minutes | `no-store` | May be cached |
| Retention | Only as long as it is usable | A stated period, then purge | A stated period, or kept as a financial or audit record | — |
| Backups | Encrypted | Encrypted | Encrypted | Encrypted with the rest |
| Third parties and privacy techniques | None, apart from the provider a credential belongs to | Only what the job needs (an SMS provider gets the number and the text); image metadata, including GPS, removed on upload; positions shown rounded and only during a delivery | Payment and messaging providers get the minimum for the operation; no analytics or trackers | — |

## Where this does not hold yet

| Requirement | Gap |
|---|---|
| Retention of L3 and L2 | Periods exist for location pings, webhook payloads, notification data, message addresses and some audit rows ([`retention.md`](retention.md)). None is decided for documents, evidence, addresses, support tickets or reviews (D-023), and production purges wait for legal review |
| URLs (L3, L2) | Staff searches put names and phone numbers in `?q=`, and so in browser history; logs drop them |
| Browser and device (L3) | The courier app keeps the reference of its last incident report (delivery and store name) after sign-out, so photos can be added later (D-095) |
| At rest (L3) | No disk or database encryption is set up; only the fields listed in [`cryptography.md`](cryptography.md) are encrypted |
| Files (L3) | PDF documents are not scanned or rewritten |

The protections that exist are tested where [`security.md`](security.md) and [`security-review.md`](security-review.md) name the tests.
