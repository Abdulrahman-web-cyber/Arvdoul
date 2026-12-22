# Cost Model

**Status:** model, not a bill. Every rate is an input in `scripts/costModel.cjs`; replace the defaults with current provider invoices before using a number in a budget or a board deck.

## Run

```bash
node scripts/costModel.cjs --dau 1000000 --arpu 1.2
```

The output is JSON: `monthly` totals and `breakdownUsd` by line item.

## Inputs

| Input | Default | Meaning |
|---|---:|---|
| `dau` | 1,000,000 | Daily active users |
| `arpuUsd` | 1.20 | Monthly revenue per DAU |
| `readsPerDauDay` | 250 | Firestore document reads per DAU per day |
| `writesPerDauDay` | 40 | Firestore writes per DAU per day |
| `deletesPerDauDay` | 2 | Firestore deletes per DAU per day |
| `firestoreGiBPerDau` | 0.00002 | Stored Firestore GiB per DAU |
| `firestoreEgressGiBPerDauDay` | 0.0005 | Firestore egress GiB per DAU per day |
| `mediaGiBPerDau` | 0.0005 | Object-storage GiB per DAU |
| `mediaEgressGiBPerDauDay` | 0.002 | Media egress GiB per DAU per day |
| `hostingEgressGiBPerDauDay` | 0.0008 | Hosting egress GiB per DAU per day |
| `edgeInvocationsPerDauDay` | 12 | Supabase Edge invocations per DAU per day |
| `edgeGbSecondsPerDauDay` | 0.02 | Edge GB-seconds per DAU per day |
| `paidConversion` | 0.03 | Share of DAU that pays in a month |
| `stripePercent` | 0.029 | Payment processor percentage |
| `stripeFixedUsd` | 0.30 | Payment processor fixed fee per charge |
| `aiRequestsPerDauDay` | 0.2 | AI requests per DAU per day |
| `aiCostPerRequestUsd` | 0.002 | Blended AI cost per request |
| `fixedMonthlyUsd` | 5000 | Fixed monthly platform/ops cost |

Provider rates are also inputs (`firestoreReadPer100k`, `firestoreWritePer100k`, `objectStoragePerGiB`, etc.).

## What the model excludes

- Creator payouts, refunds, chargebacks and fraud losses.
- Support, moderation, trust & safety and legal.
- Tax, VAT/GST and payment-tax filing.
- Multi-region replication, DR and egress between regions.
- App store fees (30%/15%) for IAP.
- Ad sales cost and unsold inventory.

A gross-margin number from this model is therefore an **upper bound**.

## Worked example (defaults, 1M DAU, $1.20 ARPU)

| Line | USD/month |
|---|---:|
| Gross revenue | 1,200,000 |
| Firestore reads | 4,500 |
| Firestore writes | 2,160 |
| Firestore deletes | 12 |
| Firestore storage | 3 |
| Firestore egress | 1,799 |
| Media storage | 11 |
| Media egress | 5,400 |
| Hosting | 3,599 |
| Edge invocations | 720 |
| Edge compute | 14 |
| Supabase platform | 25 |
| Supabase DB | 2 |
| Supabase egress | 5,378 |
| Payment fees | 43,800 |
| AI | 12,000 |
| Fixed | 5,000 |
| **Total cost** | **~84,423** |
| **Gross margin** | **~1,115,578 (93%)** |
| **Cost per DAU** | **~$0.084/month** |

These are model outputs. They are not a measurement of Arvdoul.

## How to make it real

1. Export the last full month of Firestore/Supabase/Stripe/Hosting invoices.
2. Replace every rate and activity input with the invoice and usage values.
3. Compare the model’s total with the invoice total; investigate any variance above 10%.
4. Store the monthly snapshot and alert on cost-per-DAU growth above the SLO.
5. Add creator payout, refund and chargeback lines before calculating contribution margin.

## Guardrails

- A new unbounded Firestore read, listener or runtime dependency is a billing change. `firebaseCostGuard.test.js` must stay green; the baseline may only shrink.
- Do not present a truncated sample as a total. Use exact aggregates (`count()`, SQL `SUM`) or label the result as a sample.
- Do not claim “sustainable” from this model. Claim it only from a reconciled P&L with all cost lines.
