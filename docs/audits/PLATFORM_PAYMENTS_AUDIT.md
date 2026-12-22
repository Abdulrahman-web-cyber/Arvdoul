# Payments, Monetization and Payouts Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md` (N960-N984).

## Fixed in phase 1

- Invalid financial-ledger entry types on PPV, marketplace and boost.
- Invalid `stripe_rpc` provider on coin-purchase idempotency.
- Non-existent ad-campaign column in impression recording.
- Webhook acceptance of a client-supplied coin amount.
- Repeat ad refunds against the same spend.
- Free boost on an idempotent replay.
- Creator self-verification of tax status.
- Auto-verified ad accounts and funding of non-active accounts.
- Ad activation without current approval.

## Release blockers

1. Creator cash uses coin face value rather than the purchased allocation. A 100-coin gift can pay more cash than the purchase funded. This is a commission-policy change and needs an explicit decision.
2. Gateway purchases do not consume `coin_allocations`, so the legacy path can spend the same lot again.
3. Refund/chargeback clawback cannot resolve gateway purchases; Stripe Dispute objects carry no PaymentIntent metadata.
4. Two independent webhook receivers use different idempotency stores. Verify they do not both subscribe to the same events.
5. Ad billing is a non-atomic read-modify-write and is not linked to prepaid balances.
6. Coin purchase revenue and proration revenue are missing from `platform_revenue_entries`.
7. The two backends use different redemption rates and payout rails.
8. `pendingMinor -> availableMinor` has no Supabase implementation; verify the Firebase scheduler is running.

## Rule

Do not enable gateway money flows until a single allocation-backed ledger is the only way coins become creator cash.
