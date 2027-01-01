# Revenue and Profitability Model

Status 2026-12-30. This document separates **what the code actually does** from
**assumptions**. No earned revenue exists and no verified provider rates are
recorded, so no profitability figure here is a forecast.

## 1. Revenue rails — actual implementation state (from code)

Source of truth: `src/shared/featureFlagRegistry.cjs` defaults + `src/shared/levelConfig.cjs`.

| Rail | Flag | Default | Reality |
| --- | --- | --- | --- |
| Gifts & tips | `monetization.gifts_and_tips` | **ON** | Moves **coins** between users; not cash |
| Coin purchases / subscriptions | `monetization.coin_purchases` | **OFF** | Kill switch — no way to buy coins by default |
| Creator payouts | `monetization.creator_payouts` | **OFF** | No cash-out by default |
| Feed ads | `feed.ads` | OFF | — |
| Ad campaign delivery | `ads.campaign_delivery` | OFF | — |
| AdSense web | `ads.adsense_web` | OFF | — |
| Sponsored search | `search.sponsored_ads` | OFF | — |
| Pay-per-view | `monetization.pay_per_view` | OFF | — |
| Marketplace | `monetization.marketplace` | OFF | — |
| Paid events | `monetization.paid_events` | OFF | — |
| Brand collabs | `monetization.brand_collabs` | OFF | — |

**Consequence:** with the default configuration there is **no live paid rail**.
The economy is closed: gifts move coins, but coins cannot be purchased and
cannot be paid out, so the platform currently earns **$0** by default. Turning on
revenue is a deliberate, owner-authorised flag + provider change (Phase 3).

## 2. Price table (code constants — authoritative)

`COINS_PER_DOLLAR = 200` → 1 coin = $0.005 redeemable value.

Computed by `node scripts/revenue-margins.mjs` (never hand-done). Fee is an
**assumption** (Stripe US card 2.9% + $0.30) — verify before treating as cost.

| Package | Price | Coins | Redeemable | Gross spread | Fee (assumed) | Net after fee |
| --- | --- | --- | --- | --- | --- | --- |
| coins_100 | $0.99 | 100 | $0.50 | $0.49 | $0.33 | **$0.16** |
| coins_500 | $4.79 | 500 | $2.50 | $2.29 | $0.44 | **$1.85** |
| coins_1200 | $9.99 | 1200 | $6.00 | $3.99 | $0.59 | **$3.40** |
| coins_2500 | $19.99 | 2500 | $12.50 | $7.49 | $0.88 | **$6.61** |
| coins_5000 | $39.99 | 5000 | $25.00 | $14.99 | $1.46 | **$13.53** |

| Tier | Price/mo | Coins/mo | Redeemable | Gross spread | Fee (assumed) | Net after fee |
| --- | --- | --- | --- | --- | --- | --- |
| basic | $4.99 | 400 | $2.00 | $2.99 | $0.44 | **$2.55** |
| pro | $9.99 | 1200 | $6.00 | $3.99 | $0.59 | **$3.40** |
| premium | $19.99 | 3000 | $15.00 | $4.99 | $0.88 | **$4.11** |

These are **net after payment fees only**. Subtract creator obligations,
refunds, chargebacks, tax and infrastructure to reach contribution, and only
then profit. The engine accepts those percentages (`--creator-pct`,
`--refund-pct`, `--chargeback-pct`, `--tax-pct`, `--infra-cents`).

Notes:
- Subscription grants are deliberately worth **less** than the cash price
  (pinned in code) so a subscriber cannot cash out more than they paid —
  preventing arbitrage. Keep this invariant; do not raise `coinsPerMonth` past
  `priceUsdCents` worth.
- Small packages are **fee-inefficient** (the fixed $0.30 dominates); the margin
  ordering is an argument for a minimum top-up or bundling.
- These spreads **exclude infrastructure**, creator payouts, refunds and
  chargebacks; real contribution is lower (see the engine).

## 3. Profitability / break-even engine

`scripts/unit-economics.mjs` computes per-DAU revenue, cost, contribution and
break-even from `docs/economics/unit-economics.json`. It **refuses** to print
totals until every rate is `verified:true` with a source (same discipline as the
infra cost model). Today it refuses (15 unverified rates) — intentionally.

Break-even logic: `breakEvenDau = fixedMonthly / contributionPerDau`; `null`
when contribution per DAU is negative (the honest "unprofitable at any scale"
answer).

## 4. Financial-integrity obligations before real money

- Coin ledger reconciliation (`auditCoinBalanceDrift`) has **no Supabase
  replacement** — drift would go undetected. Must be implemented before enabling
  purchases.
- Refunds/chargebacks: Stripe reversal code exists but is not verified end-to-end.
- Creator payouts: flag off; payout/tax policy undefined.

## 5. What must be decided (owner)

Business model, Firebase/Supabase budget ceiling, payment provider + KYC,
creator payout policy, refund policy, and which rails to enable at launch. Until
those exist, profitability cannot be modelled — only the machinery to model it.
