# Design system

> **Status:** package and preview **[Implemented]**; the look is **[Pending D-068]**. No app uses it yet: the four clients look as before until the rollout tasks (T-DESIGN-002 to 005).

`packages/design-system` (`@dp/design-system`) holds the look of all four clients.

| File | Purpose |
|---|---|
| `tokens/tokens.json` | The only place where a colour, size or duration is written |
| `css/tokens.css`, `css/tailwind.css` | Generated: CSS variables (`--ws-*`, light and dark) and a Tailwind 4 theme (`bg-surface`, `rounded-card`) |
| `packages/mobile-core/lib/src/design/wassel_tokens.dart` | Generated: the same values for Flutter (`package:dp_mobile_core/design.dart`) |
| `css/fonts.css`, `css/components.css` | Self-hosted fonts; component classes (`ws-btn`, `ws-store`, `ws-track`…) |
| `assets/sprite.svg` | Brand mark, icons (`i-*`), placeholder pictures (`p-*`) |
| `preview/preview.html` | The preview page |

```bash
pnpm --filter @dp/design-system generate   # after editing tokens.json
pnpm --filter @dp/design-system build      # dist/index.html, opens without a server
pnpm --filter @dp/design-system test       # contrast, stale outputs, raw colours, left/right
```

## Rules

- **Colour by job.** Use semantic names (`primary`, `success`, `text-muted`), never a ramp step or a hex value. `accent` (honey) is for offers and the rating star only.
- **The dashboard's brand colour wins.** `primary` reads `--brand-primary` (T-BRAND-002) and falls back to cobalt. Dark mode reads `--brand-primary-dark`, which the branding policy does not have yet. The contrast tests cover the default palette, not a colour typed in the dashboard.
- **The arch (`ws-pane`) means a place to go into:** a service, a store, an empty screen's way out. Do not use it for buttons, people or plain cards.
- **State in words.** A badge always has a label; colour supports it. Mark state with real attributes (`aria-pressed`, `aria-current`, `disabled`); the styles read them.
- **Arabic first.** Logical properties only. Directional icons take `ws-flip`. Codes stay left to right. Money and times in tabular digits.
- **Touch targets** are 44 px or more; text contrast is 4.5:1 or more in both themes; reduced motion stops all animation.
- **One primary button** per view.

## Identity

- Cobalt, because the large delivery apps in the region already use orange, yellow, green and red.
- Service colours follow stained-glass windows. Only restaurants and groceries exist (`StoreKind`); the pharmacy, sweets and parcel colours are reserved.
- The mark is the shadda of وصّل, which also reads as a w. It is a proposal, not the approved logo (T-BRAND-003).
- Fonts: Alexandria (headings, prices) and IBM Plex Sans Arabic (text), both SIL OFL 1.1, both with Arabic and Latin.

## Where it came from

- **Figma file** "Talabat Mobile UI Design System, Starter Kit (ICA Lab 03, GIU)": a student lab kit with 3 colours, 6 Poppins styles, a sitemap and 3 wireframes; no components, no Arabic. Used: the information architecture and wireframe structure. Not used: talabat's colour, logo, font or artwork, and the restaurants' logos and photos.
- **talabat's sites** (UAE home, corporate, UAE partner page), read as page text on 2026-12-22. Their pages were not seen rendered: they block automated browsers.
- Press reports for the subscription and advertising figures, through search summaries.

## talabat compared with Wassel

| Feature | Wassel today | Proposal |
|---|---|---|
| Search and filters | `GET /stores?q=` and products `q` exist; no search in the customer app | Search tab, then cuisine tags and filters |
| Bottom bar | Actions in the top bar | Home, Search, Orders, Account |
| Store logo and cover | Product photos only | Two store images |
| Reorder, favourites | None | Reorder re-checks price and stock |
| Merchant sign-up | Staff create merchants; couriers can apply | Public application reviewed by Operations |
| Merchant sales summary | Orders and statements | Daily sales, top items, rejections |
| Offers, subscription, promoted stores, tips, more services, wallet and points | None | Owner decision first (D-068): each changes money or scope |
