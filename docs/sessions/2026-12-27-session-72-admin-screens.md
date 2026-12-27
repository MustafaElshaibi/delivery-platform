# Session 72: admin functions that had no screen

2026-12-27, T-WEB-021. The API had these functions; the console did not.

## Built

- Merchant page, a branch's **Settings**: delivery mode and inventory mode (`merchants.manage`). Each is saved by itself, so a refusal names its setting. The page warns that counted stock starts at 0, which sells everything out until the store enters quantities.
- Merchant page, **Members**: remove, after a question. The API may ask for a fresh code first; the member then has to be removed again.
- **File storage** in Administration (`audit.read`): working, not reachable or not set up, and what that means.
- The branch buttons wrap, and the invitation form fits a phone.

## Not built here

- What a market still needs before opening: built in pull request 67.

## Checks

See the pull request. The API, merchant portal and mobile suites were not run again: nothing they use changed.
