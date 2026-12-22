# Platform Implementation Roadmap

Source: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md`.

## Phase 1 — completed in this pass

Financial schema compatibility, webhook coin validation, ad refund/verification/review gates, boost replay, tax self-certification, `profile_info` rule bypass, comment reaction bounds, auth deletion, author-badge hydration, retention expiry and rate-limit shard cleanup.

## Phase 2 — financial release gate

1. Choose and implement allocation-backed creator cash.
2. Consume allocations in all Supabase spend paths.
3. Add refund/chargeback clawback and resolve uid from the charge.
4. Unify or disjoint the Stripe webhook receivers.
5. Make ad billing atomic and server-priced.
6. Complete `platform_revenue_entries` and reconciliation scoping.
7. Verify Stripe API version, transfers capability and the earnings scheduler.

Gate: no gateway money flow may be enabled until a purchase cannot be converted to more cash than it funded.

## Phase 3 — privacy and correctness

1. Purge Storage and Supabase media on deletion.
2. Verify mention source events.
3. Denormalize story active/privacy fields and constrain discovery queries.
4. Close DNS rebinding.
5. Fix message dedupe ownership and typing scope.
6. Ship App Check and enforce all callables.

Gate: account deletion must leave no media; mention and notification sources must be server-proven.

## Phase 4 — performance

1. Reduce counter fields per surface and design an authorized batched shard read.
2. Cache inbox unread counts by conversation activity.
3. Single-flight Vibes audience scans by viewer.
4. Move playback progress out of React state.
5. Batch viewer/follow state for every list.
6. Remove ineffective dynamic imports and split editor/transport vendors.

Gate: measure cold feed, profile, inbox and Vibes reads before and after each change.

## Phase 5 — scale and operations

Atomic ad billing, reconciliation per backend, fail-closed rate limits, retention observation, load test against a real project, and documentation of every remaining deployment dependency.
