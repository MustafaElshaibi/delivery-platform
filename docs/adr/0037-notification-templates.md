# ADR-0037: Versioned notification templates and rollback

- **Status:** Accepted (T-NOTIFY-002, 2026-12-11). Reversible engineering choices; no owner decision is needed.
- **Builds on:** [ADR-0015](0015-in-app-notifications.md) (in-app records), [ADR-0026](0026-communication-providers.md) (providers, email and SMS), [ADR-0027](0027-step-up-authentication.md) (step-up).
- **Next:** T-NOTIFY-003 (push) uses the PUSH channel rules defined here.

## Context

The text of every message was in code: the email layouts, the SMS code line, and, for in-app and push, the clients' own wording. Operations needs to change wording per language, country and market without a release, and must never be able to leak a code or an amount onto a locked phone screen.

## Decisions

1. **The registry is code.** `notifications/domain/template-registry.ts` lists every key (the in-app types, the emails and the sign-in code), the channels it is sent on, and an allowlist of variables. Each variable has a `sensitive` flag (personal data, an auth code or token, money), may be `optional`, and may be `required` (a code message without `{{code}}` is refused). Administrators write text only: they can never add a key, a channel or a variable.
2. **Two append-only tables.** `notification_templates` is one slot: key, channel, locale (`ar`/`en`) and scope (`GLOBAL`, `COUNTRY` with a country code, or `MARKET` with a market id). It is never changed or deleted. `notification_template_versions` holds the text with status `DRAFT`, `PUBLISHED` or `ARCHIVED`.
   - Partial unique indexes allow at most one `PUBLISHED` and at most one `DRAFT` version per slot.
   - A trigger freezes content: a draft can be edited, published or archived; a published version can only be archived; an archived one never changes; deletes are refused. Only the WhatsApp approval fields stay writable, because that approval is decided outside the platform.
3. **Publish, archive and rollback serialize on the slot.** Each takes `SELECT … FOR UPDATE` on the template row, so concurrent calls queue and end with exactly one published version. The partial unique index is the backstop, and a violation is reported as 409 `TEMPLATE_CHANGED`.
4. **Rollback publishes a copy.** Rolling back to version N archives the live version and publishes a new version with N's text (`source_version = N`). History is never rewritten, the audit trail shows who restored what, and the copy passes through the same validation as any publication. The alternative of re-publishing the old row was rejected because it would mutate an archived version and break the immutability trigger.
5. **Logic-less rendering.** The only construct is `{{identifier}}`. Any other `{{` or `}}` is a syntax error, so `{{#each x}}`, `{{> p}}`, `{{a.b}}` and `{{{x}}}` cannot run. Variable names are looked up in a `Map` built from the registry (never `obj[name]`), so `{{constructor}}` and `{{__proto__}}` are just unknown variables. Substitution is one pass: a value that contains `{{…}}` is never expanded. Titles are one line (CR and LF are stripped). Email text is escaped for HTML as a whole, text and values alike.
6. **Checks happen at save, at publish and at render.** A draft is refused (400 `TEMPLATE_INVALID`, with one `field`/`issue` per problem) for an unknown or non-allowlisted variable, block syntax, a missing required variable, a missing or forbidden title, or text over the channel limit. Publishing re-checks against the current registry. Rendering re-checks, so a row that somehow breaks the rules (written by hand) is skipped and the next candidate, and finally the built-in text, is used.
7. **Lock-screen safety.** A PUSH template may not use a `sensitive` variable, at save and again at render. No push key declares one today, so push can show only references and codes of reasons. Channel limits: push title 65 and body 178 characters; in-app 100 and 500; email 150 and 5000; SMS 320; WhatsApp 1024.
8. **Resolution: language first, then scope.** For each language in the order requested, the market's default, `ar`, `en`, the most specific scope applies: market, then country, then global. A reader therefore gets text in a language they can read before getting a more local text in another language. The first candidate that renders with the available values wins. If none does, the caller uses its built-in text, so behaviour is unchanged until something is published. The console shows built-in text as "built-in".
9. **WhatsApp has two gates.** Alongside the internal status, a version carries `whatsapp_approval` (`NOT_SUBMITTED`, `PENDING`, `APPROVED`, `REJECTED`) and the provider's template name. Resolution for WhatsApp needs `PUBLISHED` and `APPROVED`. A rollback copy keeps the original's approval, because the text is identical. No WhatsApp adapter exists yet, so nothing is sent.
10. **Permissions (reversible).** `notifications.templates.read` and `.manage` go to OPS_ADMIN and SUPER_ADMIN, like `operations.failed_jobs` (T-NOTIFY-006). `notifications.templates.publish` goes to SUPER_ADMIN only, like `communications.manage` (T-NOTIFY-007), because publishing changes what customers read. Publish, archive and rollback also need step-up (`@RequireRecentAuth`, ADR-0027). Every change writes an audit row with the key, slot and version, never the text.

## How the senders use it

- **SMS code.** `MessageRouter` renders `auth.otp` once per message, with the destination's country and (for a single-market country) market, and passes the text to every provider of the chain, so a fallback sends the same words. Without a published template the adapters send `codeText` as before.
- **Email.** `EmailTemplateText` resolves each language separately. A language with a published template replaces its half of the bilingual email; the other half stays built-in. Layout, brand names and the support line are unchanged.
- **In-app.** The list endpoint adds an optional `text` (`{ar, en}` of `{title, body}`) when a global in-app template covers the type; without one the field is absent and the apps render their own wording. The Flutter apps do not read `text` yet. Market scope does not apply here because a notification record does not say which market it belongs to.
- **Push** will use `TemplateResolver.render({ channel: 'PUSH' })` in T-NOTIFY-003; the sensitive-variable refusal is already enforced there.

## Consequences

- A template lookup never fails a message: any problem is logged (key and reason, no values) and the built-in text is used.
- Email subjects and in-app titles can still carry any non-sensitive variable; only the lock-screen channel is restricted. Marking more variables `sensitive` in the registry is a one-line change.
- Template slots accumulate, as the audit trail does; nothing is deleted.
