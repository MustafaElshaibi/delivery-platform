# Session 59 (2026-12-25): accounting review step 6, tax and documents

Documents only. No code, account, posting rule, migration or setting changed.

## What happened

- Wrote [`accounting-review-step-6-tax.md`](../accounting-review-step-6-tax.md): money flows that could carry tax, principal or agent, documents, options if tax applies, 25 questions for the accountant, 5 for the owner and 7 for a lawyer. It is a draft by an AI assistant, not an approval.
- Recorded D-075 to D-078 as **open** in [`open-decisions.md`](../open-decisions.md) and linked the file from [`README.md`](../README.md).
- Account and rule names were checked against the registry compiled from source (23 accounts, 36 rules).

## Found

- The receipt number (six characters of the order id) has no uniqueness check; the chance of a repeat reaches about half at around 4,800 orders (D-078).
- A delivered cash order has no line-refund route and no refund entry (T-PAYMENT-009).

## Not verified

- No Yemeni legal text was opened: the session's network refused `yemen-nic.info`, `tax.gov.ye` and `wto.org`. Every tax point in section 0 comes from search summaries and needs the accountant and lawyer.
- The text of steps 1 to 5 is not in the repository, so step 6 was not checked against it.
- Application screens were not run; what documents exist was read from code and docs.

## Next

Give the accountant one file with steps 1 to 6 and their signed answers; then plan accounts and postings.
