# Platform Reliability Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md` (N1006-N1014).

## Fixed

- Push-queue and system-load retention writers now stamp the `expireAt` field the sweeper queries.
- Rate-limit cleanup deletes the `shards` subcollection with each parent, so Firestore cannot leave orphans.

## Open

- Inbox snapshots duplicate the live subscription with a full reload on focus/read events.
- Chat reaction polling and its per-message fallback create constant background reads.
- Memory rate windows in `server.ts` grow until eviction pressure.
- Supabase rate limiting fails open on an RPC error.
- Stripe webhook duplication and API-version drift can silently double-credit or stop renewals.
- The pushed queue retention change needs live observation after deploy.

## Healthy

Cursor aggregators reset on short pages, isolate per-document failures, and are bounded. Notification writes are transactional and idempotent. Deletion tasks are durable and drained by a scheduled consumer.
