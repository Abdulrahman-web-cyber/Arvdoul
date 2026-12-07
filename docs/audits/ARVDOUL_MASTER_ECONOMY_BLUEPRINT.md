# ARVDOUL — Master Economy, Monetization, Creator Business, Advertising & Global Profitability Blueprint

Status: target-state blueprint. Implemented capability is listed in §2; every
other section is a design proposal that still needs schema, rules, server code
and tests. Baseline: `origin/main` @ `45ad43c`.

## 1. Mission

Arvdoul is a social platform and a digital nation. Its economy must let a
creator earn a living, let a business buy attention honestly, and let the
platform fund moderation, infrastructure and growth without inventing money.

1. **One authoritative ledger.** Every coin and cent is created, transferred or
   destroyed by a server-side double-entry transaction.
2. **Revenue is measured, not asserted.** A dashboard may only show a figure a
   durable row or bounded aggregate can reproduce.
3. **Global by construction.** Pricing, payouts, tax and content rules are
   region-aware from the first schema.

## 2. What exists today (verified)

| Capability | Canonical source | State |
| --- | --- | --- |
| Coin packages and prices | `src/shared/levelConfig.cjs` `COIN_PACKAGES` | Implemented |
| Coin purchase | `functions/monetization.js#purchaseCoins` | Implemented; Stripe-verified |
| Subscription tiers and monthly grant | `SUBSCRIPTION_TIERS`, `stripeWebhook` | Implemented |
| Rewarded ads | `watchAd`, `AD_REWARD_COINS` | Implemented; server daily cap |
| Gifts | `GIFT_CATALOG` / `GIFT_VALUES` | Implemented; recipient policy enforced |
| Paid post boost | `BOOST_DAILY_RATE_COINS`, `boostPost` | Implemented |
| Paid Sparks | `purchaseVideoAccess` | Implemented |
| Creator earnings and withdrawal | `creatorEarningsService`, `requestWithdrawal` | Implemented |
| Cash revenue ledger | `platform_revenue` (N690/N696) | Implemented; coin purchases and invoices |
| Creator analytics | `getUserLiveAnalytics`, `getPostAnalytics` | Implemented |
| XP and levels | `levelConfig.cjs`, `functions/xpAward.js` | Implemented; server-authoritative |

Gaps this blueprint closes: no fee/tax/refund netting, no creator hold or
statement, no platform take on gifts, no ad auction or measurement, no regional
pricing, no cohort LTV/CAC or contribution-margin model.

## 3. Principles

- Coins are a closed-loop utility token, not transferable peer-to-peer and not
  interest-bearing.
- Two ledgers, one reconciliation: coin utility and fiat cash.
- Server prices, client previews. A price literal outside the canonical config
  is a bug.
- Revenue is recognized on delivery, not on charge. Unused coins are a
  liability, not revenue.
- A creator keeps the majority of a direct payment; the platform take funds
  payment cost, moderation, distribution and fraud loss.
- Local pricing must be transparent, rules-based and never punitive.

## 4. Money model

- `coin_liability = sum(unspent coins) × coin_usd_value`
- `net_revenue = gross − tax − stripe_fee − refunds − chargebacks`
- `contribution = net_revenue − creator_share − infra − moderation − ad_delivery`
- `margin_% = contribution / net_revenue`

Proposed take rates, owned by `REVENUE_SHARE_BPS` in the shared config:

| Stream | Creator | Platform |
| --- | --- | --- |
| Gift / tip | 70% | 30% |
| Paid Spark / PPV | 80% | 20% |
| Creator subscription | 85% | 15% |
| Boost / ad | 0% | 100% |
| Marketplace | 90% | 10% |
| Event ticket | 92% | 8% |
| Community membership | 85% | 15% |

Creator payout lifecycle: `pending → cleared (hold) → available → requested →
processing → paid`, with `reversed` on chargeback. Holds exist because a
chargeback can arrive after delivery. A failed payout releases the lock. A
chargeback debits available, then pending, then creates a negative balance that
future earnings offset. The creator sees a line-by-line statement.

## 5. Revenue streams

1. **Coins.** Keep the canonical package table. Add region price books with a
   bounded PPP multiplier (e.g. 0.45–1.15). The server resolves the price from
   the verified billing country; the client never chooses a price.
2. **Subscriptions.** Plus/Pro/Creator/Business, monthly coins, ad-free feed,
   higher limits, analytics depth, badge, priority support, seats. Stripe
   Billing with proration, dunning, grace period and server-side entitlement
   checks. Recognize monthly grant over the month.
3. **Gifts and tips.** Price from `GIFT_VALUES`; split creator/platform in the
   same transaction. Add a profile tip jar with the same policy gate.
4. **Paid content.** One unlock record per viewer per item, server price,
   server entitlement, server refund policy. Creator credit after settlement.
5. **Advertising.** See §6; the largest scalable line because it does not
   require the user to spend their own money.
6. **Business tools.** Seats, scheduled posts, approval workflow, team inbox,
   analytics export, paid community tiers, event ticketing, API/embed quotas.

## 6. Advertising system

Inventory: feed sponsored post, Sparks pre-roll/mid-roll, story interstitial,
search promoted result, community/event promoted card. Off-platform
placements wait until measurement exists.

Auction, server-side only:

```
eligible = active && budget_remaining > 0 && targeting matches
        && frequency_cap not exceeded && content policy passes
rank = bid_cpm × pCTR × pCVR × quality_score
```

`pCTR`/`pCVR` start as calibrated priors, never invented precision. Quality
penalizes reports, hides, blocks and fast scrolls. A campaign cannot target a
protected class or a blocked/muted relationship.

Pricing and pacing: CPM default, CPC, CPA for approved advertisers; daily
budget pacing; a server frequency cap (e.g. 3/day/campaign); invalid traffic
filtered before billing.

Measurement contract: `ad_impression` (served, viewable ≥1 s and ≥50% pixels,
billed), `ad_click` (server-validated redirect), `ad_conversion` (postback).
Each event carries `campaignId`, `creativeId`, `placement`, `viewerHash`,
`servedAt`, `billedCents`. The advertiser dashboard reconciles spend to Stripe
invoices. Invalid traffic is refunded by a negative adjustment, never by
editing history.

Brand safety: block/mute/report removes the ad for that viewer immediately;
creative passes policy review before activation; repeated violations pause the
campaign.

## 7. Global pricing and payments

- Store money as integer minor units plus an ISO currency code.
- Display in the user's currency; settle in the platform currency.
- Never sum across currencies without an FX snapshot (`fx_rate`, `fx_at`).
- PPP applies to consumer prices, never to creator payouts; publish the rule.
- Rails: cards/wallets through Stripe, local methods through PaymentIntent,
  payouts through Stripe Connect. An unavailable rail renders "not available in
  your region", never a fake success.
- Tax is calculated by the provider and stored on the revenue row; `net_cents`
  excludes tax. Creators remain responsible for their income tax; the platform
  issues the legally required statements.

## 8. Ledger and accounting architecture

| Collection | Purpose | Writer |
| --- | --- | --- |
| `platform_revenue` | settled cash events | server only |
| `coin_transactions` | immutable coin ledger | server only |
| `creator_ledger` | earn/hold/release/reversal lines | server only |
| `payouts` | request, rail, status | server only |
| `ad_campaigns` | campaign, budget, targeting | advertiser callable |
| `ad_events` | impression/click/conversion facts | server only |
| `ad_invoices` | advertiser billing | server only |
| `promotions` | server price/bonus campaigns | admin callable |
| `tax_records` | tax lines | server only |

Double-entry examples: gift = user coins −X, creator pending +X×share,
platform revenue +X×(1−share); purchase = cash +gross, tax liability +tax, coin
liability +coins×value; payout = creator available −X, cash −X, fee +fee. An
entry is never updated; corrections are reversing entries.

Reconciliation: daily coin ledger vs balance; daily revenue vs Stripe balance
transactions; weekly creator pending vs delivered orders and eligible hold
release; monthly recognition, tax report and statements. Every job is bounded,
cursor-paged, idempotent and audited.

## 9. Creator business

Lifecycle: applicant → verified → rising → established → partner, gated by
`LEVEL_GATES` and real metrics, never a purchased flag.

Dashboard: earnings today/7d/30d/lifetime/pending/available/paid; views, watch
time, completion, follows, gift revenue per item; new vs returning audience,
top regions, active hours (aggregated, never exposing an individual); next
payout, method, statement download. Every number has a source and freshness;
unavailable renders as unavailable.

Tools: tip jar, paid DMs, subscriber-only posts, paid Sparks, event tickets,
bundles and memberships with server proration. Price A/B tests are server
experiments with a disclosed policy, never a dark pattern.

Payout policy: minimum from `MIN_WITHDRAWAL_COINS`; gifts hold 7 days, PPV 30
days, ads 30 days after month close; new-creator reserve for 90 days;
chargeback debt offsets future earnings; the creator can see why a payout is on
hold.

## 10. Growth and profitability

Funnel: installed → signed up → activated → retained D7/D30 → monetized →
repeat purchaser → creator → payout.

Metrics: ARPU, ARPPU, LTV = ARPPU × gross margin / churn, CAC by channel,
LTV/CAC ≥ 3, payback months, creator payout ratio, ad fill rate, eCPM, viewable
rate, invalid-traffic rate, contribution margin per stream. Costs: infra per
MAU, moderation per 1k posts/report, payment cost as % of gross, ad delivery per
1k impressions. A stream negative for two quarters is paused or repriced with
the decision recorded.

## 11. Fraud, risk and compliance

Server-authoritative balances, XP, levels and entitlements; idempotency keys on
every money callable and webhook; velocity limits on gifts, tips, payouts and ad
rewards; device and payment-instrument risk for payouts; sanctions and KYC
screening before the first payout above a threshold; age gating for paid
content; refunds and chargebacks as new entries; admin audit for every money
mutation; jurisdiction-specific financial retention.

## 12. Roadmap

- **Phase 0 (0–4 weeks):** netting fields on `platform_revenue`
  (`taxCents`, `stripeFeeCents`, `refundedCents`, `status`), `creator_ledger`,
  reconciliation jobs, `REVENUE_SHARE_BPS`, gift/tip/PPV split, creator
  statement, tests.
- **Phase 1 (1–3 months):** payout lifecycle, holds, reserve, Connect rails,
  creator dashboard, paid DMs, subscriber content, tip jar, tax records.
- **Phase 2 (2–5 months):** campaign schema, review, server auction, pacing,
  frequency cap, ad events, invalid-traffic filter, advertiser dashboard,
  invoicing, brand safety.
- **Phase 3 (3–8 months):** region price books, local rails, FX snapshots,
  multi-currency, tax engine, published PPP policy.
- **Phase 4 (6–12 months):** business seats, API/embed quotas, digital-goods
  marketplace, cohort LTV/CAC and contribution-margin review.

## 13. Governance

A pricing change needs a rationale, migration note and test. A take-rate change
needs creator notice and a grandfather period. An ad-policy change needs trust &
safety and legal review. A payout-rule change needs a reconciliation dry run.
Every financial dashboard links to its source and freshness.

## 14. Success criteria

1. Every settled payment traces from Stripe to revenue, coin ledger, creator
   ledger and payout.
2. A creator can explain every cent from a statement.
3. An advertiser can reconcile spend to impressions and invoice.
4. A refund or chargeback is a new entry, never an edit.
5. Every price and share is read from one canonical config.
6. Contribution margin is reportable per stream and region.
7. No dashboard shows a number without a source and freshness timestamp.
