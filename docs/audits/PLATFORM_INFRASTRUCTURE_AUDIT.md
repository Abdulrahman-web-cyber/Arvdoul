# Database, Storage, Background Processing and Infrastructure Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md`.

## Databases

- Firestore rules are broad and default-deny. Composite-index coverage is guarded.
- `counter_shards` deliberately denies `list`; batched `documentId() in` reads cannot be introduced without changing that security boundary.
- Supabase RLS is service-role only for financial tables. Schema compatibility was not guarded before this pass and three money paths were broken.

## Storage

- Owner paths are aligned with rules.
- Account deletion does not purge Storage objects.
- `temp/{uid}` accepts large arbitrary MIME and has no real 24-hour deletion.

## Background processing

- Pub/Sub jobs are bounded and reset cursors.
- Push queue retention now has a real `expireAt`.
- Rate-limit shard cleanup now deletes children.
- Live-room transport sweep and live signaling exist.
- The Firebase `releaseCreatorEarnings` scheduler is a hard dependency for gateway creator payouts.

## Infrastructure and observability

- Health and metrics endpoints exist; the metrics endpoint is token-gated and returns 503 when unset.
- Alert rules are guarded against metrics no emitter produces.
- Prometheus/Alertmanager configuration is present.
- No load test against a real deployment was run in this pass.

## Deployment facts still required

Apply migrations, deploy rules/indexes/functions, configure App Check, verify Stripe event subscriptions and API version, verify the earnings scheduler, and run the discovery/post backfills.
