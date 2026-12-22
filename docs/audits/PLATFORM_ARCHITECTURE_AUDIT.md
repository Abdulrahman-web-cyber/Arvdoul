# Architecture Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md`.

## What is coherent

- Firestore is the authoritative social graph and content store.
- Services are the only UI path to Firebase.
- Shared config owns levels, gifts, coin packages and messaging limits.
- Cloud Functions own moderation, counters, notifications, payouts and scheduled work.
- Supabase is a parallel backend with six financial/operational tables and edge functions.

## What is not coherent

- Two payment backends, two payout rails, two coin-to-cash models and two idempotency stores.
- A client-visible coin balance mirrored from Supabase while the Firebase ledger still moves coins.
- Some services are both statically and dynamically imported, so splitting fails.
- Editor and transport vendors dominate the bundle.
- Retention, reconciliation and ads have code paths with different notions of authoritative data.

## Architecture direction

One money model, one payout rail, one webhook receiver set, one authoritative balance projection, and one measured shard-read design. Do not add a third backend path to solve a defect in either of the two current paths.
