# Platform Security Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md` (N985-N996).

## Fixed

- `profile_info` could be written through the generic user-subcollection grant, bypassing every bio/creator length limit. The catch-all now excludes it. Emulator-verified.
- Comment `reactionCounts` could be set to arbitrary totals by any signed-in user. It is now delta-bounded; arrays are capped. Emulator-verified.
- Account deletion kept the Firebase Auth credential by default. The credential is now deleted by default; a failure is reported honestly instead of claiming completion.

## Open critical/high

- Storage objects and Supabase media are not purged on account deletion.
- The `stories` list rule is weaker than `get` for expired/rejected/private-author content. A safe fix needs denormalized active/privacy fields and query constraints; adding a rule-only check would break discovery.
- Mention notifications trust client-supplied recipients/preview.
- App Check has no site key and is enforced on only some callables.
- Link preview has a DNS-rebinding TOCTOU window.
- `temp/` storage has no enforced 24-hour deletion.
- Typing state and message dedupe have weaker-than-intended ownership checks.
- Shared-secret comparisons should be constant-time.

## Verified controls

Firestore default deny, storage ownership paths, Stripe HMAC, notification allowlist, social-graph edge read shape, deletion offload and scheduled drain, and the rules emulator suite are real controls. Client-side WAF/CSRF/bot theatre must not return.
