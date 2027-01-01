# Arvdoul Frontend Master Blueprint

_Last updated: 2026-12-23. This is a living execution document, not a completion certificate._

## 1. Scope and evidence standard

This blueprint covers the rendered frontend: application shell, public and authenticated routes,
screens, layouts, shared components, overlays, editors, viewers, forms, states and user journeys.

Evidence is graded:

| Status | Meaning |
| --- | --- |
| `assessed` | Source, route and dependencies were inspected; no visual or functional verification claim is made. |
| `assessed-redirect` | The route is a deliberate alias or redirect to a canonical route. |
| `designed` | Layout, states, responsive behavior and acceptance criteria are specified. |
| `in-implementation` | Code is being changed against the specification. |
| `implemented` | Source is complete and tests cover the contract. |
| `functionally-verified` | The real workflow was exercised with authoritative data and failure paths. |
| `visually-verified` | Rendered mobile/tablet/desktop, dark/light output was inspected. |
| `complete` | All applicable acceptance criteria and evidence are recorded. |

Source inspection alone never promotes an item past `assessed`.

## 2. Authoritative inventories

- `docs/frontend/frontend-route-inventory.json` — every live `<Route path>` in
  `src/routes/AppRoutes.jsx`, generated from the AST. It excludes commented-out legacy routes.
- `docs/frontend/frontend-component-inventory.json` — every `.js`/`.jsx` module under
  `src/screens`, `src/components` and `src/layouts`, classified as screen, layout, component or overlay.

Two hard-failing guards keep the inventories honest:

- `src/__tests__/frontendInventoryCoverageGuard.test.js` — a new route without an inventory row fails.
- `src/__tests__/frontendComponentInventoryGuard.test.js` — a new screen/component/overlay file
  without an inventory row fails.

Current measured coverage:

| Inventory | Count |
| --- | ---: |
| Live routes | 178 |
| Protected routes | 98 |
| Public routes | 25 |
| Admin routes | 12 |
| Redirect/alias routes | 43 |
| Screen modules | 163 |
| Shared component modules | 78 |
| Overlay modules | 34 |
| Layout modules | 1 |

Route groups:

| Feature | Routes |
| --- | ---: |
| Profile, passport, progression | 50 |
| Auth and account lifecycle | 13 |
| Admin | 12 |
| Chat and calls | 9 |
| Finance, wallet, marketplace | 9 |
| System and utility | 9 |
| Creation and editors | 8 |
| Ads and AI | 7 |
| Live and Spaces | 7 |
| Sparks | 6 |
| Vibes and stories | 6 |
| Public/legal | 6 |
| Communities | 4 |
| Events | 4 |
| Discovery | 4 |
| Home and posts | 2 |
| Misc aliases | 22 |

## 2.1 Regenerating the inventories

The two JSON inventories are generated — do not hand-edit the file lists.

```bash
npm run sync:frontend-inventory
```

`scripts/sync-frontend-inventory.mjs` reads `src/routes/AppRoutes.jsx` through the Babel AST,
preserves every authored `status` / `feature` / `layout`, and appends a new row when a route
or component module appears. A new route fails `frontendInventoryCoverageGuard` until the
row exists; after sync it starts as `assessed` and still needs rendered evidence before any
stronger status. Component modules are scanned under `src/screens`, `src/components` and
`src/layouts`.

## 3. Application architecture as implemented

- Entry: `src/main.jsx` → `src/app/App.jsx` / `src/app/AppBootstrap.jsx`.
- Router: `src/routes/AppRoutes.jsx`, with lazy route modules through
  `src/utils/lazyWithRetry.js`.
- Shell: `src/layouts/MainLayout.jsx` owns the app frame, skip link, route scroll reset,
  global deep-link listener, top bar, bottom navigation and desktop rail.
- Navigation: `BottomNav` has the seven product destinations:
  Home, Sparks, Chat, Create, Profile, Vibes, Alerts. `DesktopNavRail` expands this to
  Search, Communities, Spaces, Rankings, AI Studio, Wallet and Admin.
- Theme: `ThemeContext` + `src/design-system/tokens.js` / `tokens.css` / `tokens.json`.
- State: Zustand stores under `src/store`, scoped by uid where the data is viewer-specific.
- Data: service singletons under `src/services`; UI does not import `firebase/*` directly.
- Media: `LazyImage`, `VideoCard`/`VideoFeed`, `HlsVideo`, image crop/editor modules,
  AudioEditor graph and Web Audio modules.
- Accessibility floor: skip link, route announcements, focus-visible styling and the
  AST accessibility guards in the `guards` CI job.
- Performance floor: route-level lazy chunks, optional-chunk boundaries, local warm caches,
  bounded list rendering and `firebaseCostGuard`.

## 4. Aether Liquid design decisions

The canonical palette is already defined in `src/design-system/tokens.js`:

- brand: `#982CE8 → #4F19ED → #0833CF`;
- dark canvas `#010220`, dark elevated `#030633`, dark glass `#0B0F45`;
- light canvas `#E7E6FD`, light glass `#D5D7FC`;
- semantic surfaces `canvas`, `canvas-elevated`, `surface-raised`, `surface-inset`,
  `surface-input`, `surface-selected`, `surface-hover`, `surface-pressed`;
- typography: Inter for UI, JetBrains Mono for numeric/code roles;
- zero glow policy; restrained borders and blur.

Rules:

1. New UI reads `BRAND_GRADIENT`, `brandCanvasBackground`, `brandRgba` or CSS `--arv-*` tokens.
2. No new hardcoded brand hex or divergent purple/blue family.
3. No hardcoded app-surface hex for a themed surface. Use the semantic CSS variables.
4. Third-party brand colors (Twitter/Facebook/WhatsApp), canvas paint colors and photography
   overlays are the only allowed literal colors, and must be locally justified.
5. A component must not invent a parallel palette. `ImageEditor` still defines a few
   control-only colours (danger/warning/focus) locally; its text and surface roles now
   read the shared tokens. Migrate the remainder in the media workstream.

This pass migrated 29 component/screen files from hardcoded dark/light surface values to
semantic tokens. `src/__tests__/surfaceTokenDriftGuard.test.js` fails if those values return.

## 5. State model

Every screen specification must evaluate these states when applicable:

initial · first load · cached · background refresh · skeleton · empty · partial · success ·
validation error · network error · server error · offline · retrying · permission denied ·
session expired · restricted · unavailable · deleted · loading more · end of pagination ·
pending operation · optimistic · failed optimistic · rollback · upload progress · processing ·
upload failure · retry · disabled · rate limited · unsaved changes · session restoration.

Requirements:

- A loading state mirrors the expected layout; no bare spinner for a complex screen.
- A failed read is not an empty result; the error state must be reachable.
- A truncated list must say it is truncated and expose the real total where available.
- No fabricated balance, count, ranking, progress, AI response or payment success.
- Refresh keeps useful visible content and indicates background work.
- Destructive actions confirm; reversible actions offer undo where practical.

## 6. Screen workstreams and current status

| Workstream | Scope | Status |
| --- | --- | --- |
| Frontend architecture and inventory | routes, modules, guards, blueprint | implemented (inventory + guards); visual matrix pending |
| Design tokens and Aether Liquid | surfaces, typography, motion, theme | in-implementation (surface migration done; editor palettes remain) |
| Shared components | primitives, cards, overlays, feedback | assessed |
| Application shell and navigation | seven destinations, rails, top bar, deep links | assessed; public intro/login visually inspected |
| Home and social feed | post types, engagement, pagination, states | assessed |
| Search and discovery | users/posts/tags, filters, suggestions | assessed |
| Profile and Digital Passport | owner/public/preview, privacy, progression | assessed |
| Vibes and stories | rings, viewer, creation, archive | assessed |
| Sparks and video | feed, player, edits, upload, PPV | assessed |
| Chat and communication | inbox, threads, media, calls | assessed |
| Creation and media editing | composers, crop, video/audio editors | assessed |
| Communities, groups, events, Live/Spaces | membership, moderation, realtime | assessed |
| Creator Studio and Audio Studio | dashboards, tools, export | assessed |
| AI experiences | AI Studio, callable gateway, history | assessed |
| Wallet, coins, gifts, marketplace | balances, checkout, payouts | assessed |
| Notifications, moderation, admin | inbox, reports, admin tools | assessed |
| Settings, auth, account | settings, MFA, sessions, deletion | assessed |
| Performance, responsive, accessibility | budgets, virtualization, a11y | in-implementation (guards + token work) |
| Integration and regression | full suite, visual evidence | pending |

## 7. Known gaps that must not be hidden

1. **Visual verification is incomplete.** Only public intro, login and about were rendered in
   this pass. Authenticated screens require a Firebase test account or emulator seed data.
2. **34 overlays are inventoried but not individually state-tested.** Dialogs, sheets, drawers,
   menus and media modals need focus-trap, escape, scroll-lock, mobile keyboard and dark/light checks.
3. **ImageEditor keeps a small local control palette.** Its text, surface and canvas roles now
   read shared tokens, but danger/warning/focus values are still local. Migrate them or document
   each canvas-specific exception.
4. **Auth-state journeys are not exercised here.** Login/signup/OTP/MFA/recovery must be tested
   against a real Auth emulator or staging project before any are marked `functionally-verified`.
5. **Backend-dependent states remain external.** Stripe, Mux, Supabase, push delivery, AI provider
   and App Check enforcement need deployed credentials; the UI must show honest unavailable states.
6. **Route aliases need periodic pruning.** 43 redirects are deliberate, but each one must keep
   preserving its query/hash payload when it exists.
7. **Responsive evidence is not yet systematic.** There is no screenshot matrix for
   360/390/768/1024/1440 widths and dark/light theme combinations.

## 8. Execution plan

### Batch A — inventory and tokens (this pass)

- Generate route and module inventories.
- Add hard-failing coverage guards.
- Migrate repeated hardcoded surfaces to semantic tokens.
- Add the surface drift guard.
- Record the state model and known gaps.

### Batch B — application shell and public/auth surfaces

- Verify seven-destination navigation at 360, 390, 768, 1024 and 1440.
- Audit intro/login/signup/OTP/recovery for keyboard order, password visibility, error recovery,
  reduced motion and dark/light parity.
- Verify deep-link, back/forward and session-expiry recovery.

### Batch C — home, Sparks, Vibes

- Verify every post type and every player state: loading, buffering, error, autoplay blocked,
  muted, captions, upload, processing, retry.
- Verify story rings, seen/unseen/upload/failed, viewer gestures, progress and expiry.

### Batch D — chat, profile, discovery

- Verify inbox pagination, read receipts, typing, presence, attachments, failed sends and calls.
- Verify public/private/profile-preview projection and every privacy scope.
- Verify search empty/loading/error/permission states and real result ranking.

### Batch E — creation, studios, finance, admin

- Verify composers, media editors, upload queues, drafts and publish failure recovery.
- Verify wallet, gift, marketplace, payout and subscription states against real callables.
- Verify admin authorization, moderation mutations and audit evidence.

### Batch F — full regression and visual evidence

- Add screenshot coverage for all reachable routes.
- Run the full Jest suite, lint, build, bundle budget and Edge checks.
- Update each inventory row only with the evidence actually collected.

## 9. Verification commands

```bash
npm run lint
npm run build
npm run test
npm run check:edge
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false --runInBand \
  src/__tests__/frontendInventoryCoverageGuard.test.js \
  src/__tests__/frontendComponentInventoryGuard.test.js \
  src/__tests__/surfaceTokenDriftGuard.test.js
```

## 10. Change control

- Add the route row and component row in the same change as a new route or module.
- A route alias must carry its destination in `redirectTo`.
- A status promotion needs a test or a dated rendered-verification note.
- Do not delete a feature to make a checklist green. Retire it only with a migration decision.
