# Design system

> **Status:** package and preview **[Implemented]**; the look is **[Approved, D-073a]**, the logo is the bag **[Approved, D-073d]**. The customer and courier apps (T-DESIGN-002, 003, not yet seen on a phone) the merchant portal (T-DESIGN-004) and the admin console (T-DESIGN-005) use it.

`packages/design-system` (`@dp/design-system`) holds the look of all four clients.

| File                                                     | Purpose                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `tokens/tokens.json`                                     | The only place where a colour, size or duration is written                                                |
| `css/tokens.css`, `css/tailwind.css`                     | Generated: CSS variables (`--ws-*`, light and dark) and a Tailwind 4 theme (`bg-surface`, `rounded-card`) |
| `packages/mobile-core/lib/src/design/wassel_tokens.dart` | Generated: the same values for Flutter (`package:dp_mobile_core/design.dart`)                             |
| `css/fonts.css`, `css/components.css`                    | Self-hosted font; component classes (`ws-btn`, `ws-store`, `ws-track`…)                                   |
| `assets/sprite.svg`                                      | Brand mark, icons (`i-*`)                                                                                 |
| `assets/brand/`                                          | Logos and app icons as SVG and PNG, for print, stores and reports (T-BRAND-004)                           |
| `assets/map-icons.json`                                  | Shapes on map pins (scooter, car, restaurant, grocery, home…), for the consoles and the apps               |
| `preview/preview.html` | The preview page; its food drawings are its own (not for the apps) |

```bash
pnpm --filter @dp/design-system generate   # after editing tokens.json
pnpm --filter @dp/design-system brand      # after changing the logo: files in assets/brand and the logo of reports
pnpm --filter @dp/design-system build      # dist/index.html, opens without a server
pnpm --filter @dp/design-system test       # contrast, stale outputs, raw colours, left/right
```

## Rules

- **Colour by job.** Use semantic names (`primary`, `success`, `text-muted`), never a ramp step or a hex value. `accent` (honey) is for offers and the rating star only.
- **The dashboard's brand colour wins.** `primary` reads `--brand-primary` (T-BRAND-002) and falls back to deep orange `#D13B00`; the bright header (`#FF5A00`) follows the dashboard colour too, once one is set. Dark mode reads `--brand-primary-dark`, which the branding policy does not have yet. The contrast tests cover the default palette, not a colour typed in the dashboard.
- **Two oranges, two jobs.** Bright `#FF5A00` (`header`) is for large areas; white on it reaches only 3.1:1, so it carries icons and text of 19 px bold or more. Deep `#D13B00` (`primary`) is for buttons and links (4.8:1).
- **The tile (`ws-tile`) starts everything people can go into:** a service, a store, a dish. Photos fill it; cut-out pictures (`data-cutout`) sit on its warm ground.
- **Round what is pressed, square off what is read.** Buttons, search and chips are pills; cards and tiles are 20 px; fields 14 px.
- **State in words.** A badge always has a label; colour supports it. Mark state with real attributes (`aria-pressed`, `aria-current`, `disabled`); the styles read them.
- **Arabic first.** Logical properties only. Directional icons take `ws-flip`. Codes stay left to right. Money and times in tabular digits.
- **Touch targets** are 44 px or more; text contrast is 4.5:1 or more in both themes; reduced motion stops all animation.
- **One primary button** per view.

## Identity

- Warm orange, burgundy and cream, close to talabat, at the owner's request of 2026-12-23. This replaces the first proposal (cobalt with arched tiles), which the owner rejected.
- Wassel keeps its own name, mark and font. talabat's logo, wordmark, typeface and artwork are not used. The colour is close to a competitor's, so a trademark check is advised before launch (D-073a).
- Logo: the bag with the road wordmark, chosen by the owner on 2026-12-23 (D-073d) from the five proposals in `assets/logos.svg`. A trademark check is still needed before it is printed or published.
- Font: Readex Pro (SIL OFL 1.1), one family for Arabic and Latin.

## In the Flutter apps

- `WasselTheme.light(branding)` and `.dark(branding)` build the Material theme; `context.palette` has the colours Material has no role for (header, tiles, success, warning).
- **Courier app:** `WasselTheme.light(branding, ClientApp.courier)` has a burgundy header and honey accents instead of orange, so the two apps are never confused (T-BRAND-003). For the same reason it follows the dashboard's accent colour, not the primary one, and its logo carries the word "Courier".
- Shared pieces without text of their own (`Panel`, `Notice`, `StatusPill`, `IconTile`, `ActionBar`, `HeaderBand`, `EmptyPanel`) are in `src/design/wassel_widgets.dart`.
- **Dashboard colour:** an app keeps this palette while the branding has Wassel's own primary colour (`#D13B00`) or the teal a platform started with before the design system (`#0F766E`), which nobody chose. Any other colour replaces `primary` and the header, in readable shades. The courier app does the same with the accent colour.
- `WasselLogo` and `WasselMark` draw the logo. The drawing is a copy of `assets/logos.svg`: change both. Each app writes the name out once the dashboard renames the app.
- Readex Pro is bundled in `packages/mobile-core/fonts` with its licence, so no font is downloaded.
- `StoreLogo` and `StoreCover` (customer app) show a store's own pictures (T-MERCHANT-008). Without a logo, or when it does not load, the icon tile of its kind stands in; without a cover the store is a row, not an empty photo. Logos are square on white, covers 2:1.

### Motion (T-DESIGN-007)

`src/design/wassel_motion.dart` in mobile-core. Something moves to say what changed or what is happening, once, in under half a second. The exceptions are the search hint, the banners, the light on the road of a running order and the outline while loading.

- Everything asks `motionAllowed(context)`: with less motion on, or a screen reader, it stands still with the same content.
- `Appear` (enters once), `PopOn` (a value changed), `Skeleton` and `ListSkeleton` (loading), `Rotating` (hints in turn, one text for a screen reader), `RoadRide` (the scooter on the header), `JourneyTrack` (the stops of an order), `Celebration` (an order was sent or arrived while looking on), `Ripples` (looking for offers; rests after a few rounds, because a courier's phone stays open for hours).
- `KindArt` (customer app) draws each kind of store in code. A kind it does not know gets a shop front.

### Depth and touch (T-DESIGN-008)

`src/design/wassel_depth.dart` in mobile-core, under the same `motionAllowed` rule. Painted in code: no 3D file, no graphics package.

- `Bag3D`: the bag of the logo as a solid that turns by hand and comes back. Empty cart, no favourites, and an order just sent or delivered. It stands still at rest.
- `KeyTile`: a tile with an edge that goes down under the finger (kinds of store). `KindArt` has a side in shade.
- `Tilt`: a card leans towards the finger (offers). `CoverTurn`: a banner turns as it passes.
- `RollingText`: digits roll to a new amount or count. A screen reader gets the whole text. Text with Arabic letters changes at once, because letters rolled one by one would lose their joined shapes.
- `MorphButton`: the button becomes a spinner, then a tick (add to cart). The tick is shown only after the server took the item.
- `SlidingNavBar`: the bottom bar of both apps, with one marker that slides. `Burst`: sparks when a store is marked as favourite.

Add depth where something is pressed or finished, not to text, lists or forms.

## In both consoles (T-WEB-023, T-MERCHANT-012)

These files are copies in both consoles; change both.

- **Answers (`lib/outcome.ts`, `components/toaster.tsx`):** every action that changes something ends in a note at the edge of the page, good or bad, unless the page already shows its own message. `meta: { quiet: true }` keeps a request silent. Text of a refused form never shows raw server JSON (`said`).
- **Loading:** `<Loading shape="table|cards|figures" />` draws the shape of what comes. A line at the top runs while a page is being opened.
- **Wide tables on a phone (`lib/table-cards.ts`):** under 768 px a table that does not fit becomes a card per row, with the column's name beside each value. Nothing to do on a page.
- **Figures:** `rolling.tsx` rolls digits; `.ws-ring` is a share of a whole; `column-chart.tsx` can stack the parts of each column.

## In the merchant portal

- **Menu (T-MERCHANT-012):** `lib/branch-sections.ts` holds every page of a branch and of the merchant, with the capability that shows it. The sidebar, the narrow rail on a tablet, the bottom bar on a phone and the tabs all read it.

- `src/styles.css` imports the tokens, the Tailwind theme and the component classes; `<body class="ws">` switches them on. Shared parts are in `src/components`: `ui.tsx`, `icon.tsx` (the sprite, as a separate file), `dialog.tsx` (native `<dialog>`: a drawer or a box) and `auth-page.tsx`.
- **Theme:** `<html data-theme>` is the dashboard's default theme. `system` follows the device.
- **Colour:** `src/lib/brand-colours.ts` returns nothing for the platform default, so Wassel orange stays. Any other colour is moved to a shade with 4.5:1 contrast in each theme and set as `--brand-primary` and `--brand-primary-dark`.
- **Width:** pages are at most 72rem wide. A page with `data-wide` on its root (the order board) uses the whole window.
- **Dates in Arabic:** put them in a plain `<bdi>`. `dir="ltr"` breaks their order, because the browser's Arabic format has its own direction marks. Amounts and codes do need `dir="ltr"`.

## In the admin console

- Built like the merchant portal; `dialog.tsx`, `icon.tsx`, `auth-page.tsx` and `brand-colours.ts` are copies, so change both.
- **Links:** `src/lib/menu.ts` holds every link of the menu and of finance, its group and the permissions that show it. Add new pages there: the menu, the quick finder and the title of the browser tab all read it. Daily work comes first; the groups that are set up once (`folded`) stay closed until opened or until they hold the current page.
- **Waiting work:** `src/lib/staff-work.ts` says where each kind of work is done and with which filters. The API decides what counts and for whom. The number stands beside a link, never inside it, so the link keeps the name of its page.
- **Filters:** what is not personal goes in the address (support). Everything else, and any typed name or phone, uses `useKeptState`: Back finds it, a fresh visit does not, and it never reaches the address or the browser's storage.
- **Choosing:** never ask for an internal id. `components/choices.tsx` has a field for merchants, branches, couriers, accounts, deliveries, orders, countries and ledger accounts, and `ListField` for a list the page already has. The list opens without typing. A new kind needs a route under `GET /admin/choices` with the permission of the pages that use it.
- **Reports:** a report is a `DocumentContent` built by the API; `ReportButton` shows it and offers the files. Its look comes only from the policy `platform.report_design`.
- **One market:** pages about a market use `useMarketChoice`, which takes the only market when there is one.
- **Failures:** a lost connection shows above every page (`ConnectionBanner`) with another try. An empty list is shown only when the API answered; test `query.data`, not `!query.isPending`.
- **Timers:** a request sent by a timer renews the session, so a timer outside the live pages runs only while someone uses the page (`useAttended`); otherwise the 30 minute idle sign-out (D-002c) would never come.
- **Status colours:** `src/lib/status-tone.ts` decides the colour of a status code: green is settled, yellow waits for a person, red failed, blue is under way, and anything else stays plain. Use `StatusTag` instead of choosing a colour on a page.
- **Red buttons** only on the step that does it, in the form that asks for the reason. In lists the same action is an outlined button.

- **Branding (T-BRAND-004):** shows the colours and pictures the apps really use, and offers the platform's logo and icon files. Contact details stay empty until staff fill them in.
- **Overview (T-WEB-023):** what waits for a person first, then the week of the busiest market the person may see. Every figure links to the page where something can be done.

## Charts

- `column-chart.tsx` (merchant portal) draws one series as columns in the primary colour, in the reading direction. No chart package. Two series of different size are two charts, never two scales.
- A pointer or the arrow keys show a column's exact value, and "Show the numbers" gives the same figures as a table.
- A change is green or red by whether it is good for the reader, with its sign: fewer lost orders are green.

## Where it came from

- **Figma file** "Talabat Mobile UI Design System, Starter Kit (ICA Lab 03, GIU)": the three wireframes (home, food delivery, store page) set the screen structure. Its pictures and brand logos are not used: they have no known owner or licence.
- **talabat's sites** (UAE home, corporate, UAE partner page), read on 2026-12-22 and 23: colours `#FF5A00`, `#D13B00`, `#411517`, `#F4EDE3`, taken from their page source; and the store card (wide photo, time and delivery fee on it, logo tile over the corner), from the app picture on their home page.
- Press reports for the subscription and advertising figures, through search summaries.

- **A post about animation libraries** (@maxinspo on X, 29 December 2026), sent by the owner; the next section says what was taken.

## Animation libraries looked at (T-DESIGN-008)

The post names nine free libraries; only the first part of its text could be read, the others come from its video and from articles, so the list may be incomplete. Licences are as articles and package pages state them. Check them again before taking any code.

| Library | Licence | What Wassel does |
| --- | --- | --- |
| affectUI | MIT, with a paid part | Ideas only: tilting cards, button that becomes a tick |
| React Bits | MIT + Commons Clause | Ideas only: card and cover movement |
| Magic UI | Free part and a paid part | Ideas only: sparks, ring |
| NumberFlow | MIT | Own `rolling.tsx` and `RollingText`; right-to-left is a known limit of the library |
| Sonner (not in the post) | MIT | Own toaster, which also hears failed requests by itself |
| Liquid Glass React | MIT | Not used: text on glass is harder to read, and blur is slow on cheap phones |
| Motion, Animate UI, dnd kit | Open source | Not used: CSS is enough, and nothing here is dragged |

- **All are for React.** They cannot run in the Flutter apps, so everything there had to be written in Dart.
- **No package was added** to the consoles either: the strict security policy (no inline scripts), Arabic and the size of the pages were easier to keep with a few small files of our own. No code was copied.

## talabat compared with Wassel

| Feature                                                                       | Wassel today                                                           | Proposal                                                  |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------- |
| Search and filters                                                            | Customer app: stores and products at the address, a store's own menu, open now and 4 stars and more (T-CATALOG-006, T-DESIGN-006, T-MOBILE-010) | Cuisine tags |
| Bottom bar                                                                    | Home, Search, Orders, Account (T-DESIGN-002) | Built |
| Store logo and cover                                                          | Both, set by the merchant (T-MERCHANT-008) | Built |
| Reorder, favourites                                                           | Both (T-MOBILE-011) | Built |
| Order updates with times, items and filters in the order list | Customer app (T-DESIGN-007) | Built |
| Offers shown on the home | Offers near you, and a tag on store cards (T-DESIGN-007) | Built |
| The courier's name, a call and messages | On the order while a courier has it (T-DELIVERY-015, D-172) | Built |
| Promised arrival time, adding items or changing the address after ordering | None | Owner decision first: promise and order rules |
| Merchant sign-up                                                              | Application in the customer app, reviewed by staff (T-MERCHANT-009) | Built |
| Merchant sales summary | Sales page per branch: daily sales, best products, busy hours, rejections (T-MERCHANT-011) | Built |
| Offers, subscription, promoted stores, tips, more services, wallet and points | None                                                                   | Owner decision first (D-073): each changes money or scope |
