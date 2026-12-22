# User Journey Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md`.

| Journey | Status | Notes |
| --- | --- | --- |
| Signup / login / MFA | Functional | Verified-email gate, MFA resolver and profile recreation path are present. Account deletion now removes auth by default. |
| Feed / For You | Functional but expensive | Ranking, boosts, hidden authors and diversity exist; cold reads are dominated by counter shard fan-out. |
| Profile / privacy | Improved | `profile_info` catch-all closed; projection and capability engine are the intended boundary. |
| Messaging / inbox | Functional but expensive | Realtime paging and unread shards exist; one unread query per conversation per snapshot remains. |
| Vibes / Sparks | Functional | Discovery, expiry and viewer-scoped state exist; playback re-renders and audience scans need work. |
| Live / Spaces | Functional on Firestore transport | WebSocket transport is opt-in and was the old dead path. |
| Gifts / tips / PPV | Not launch-safe | Gateway schema mismatch fixed, but allocation-backed creator cash is still missing. |
| Ads | Not launch-safe | Internal impression read fixed; billing is not atomic and is not tied to prepaid balance. |
| Creator payouts | Not launch-safe | Two rails and an unimplemented pending-to-available promotion on Supabase. |
| Account deletion | Improved, incomplete | Auth deletion fixed; Storage/Supabase media purge remains. |

"Functional" means the code path and guard evidence exist. It does not mean a production project has been deployed or provider-verified.
