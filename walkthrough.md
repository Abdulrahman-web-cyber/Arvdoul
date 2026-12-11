# Security & Platform Hardening Walkthrough

# Security Summary

This walkthrough documents the verified security, privacy, and commercial integrity controls implemented across Arvdoul's storage pipeline, Firestore security rules, social advertising engine, Sparks creator showcase, verification taxonomy, and Financial Command Center simulation model.

## Controls Implemented & Verified

1. **Client-Side Upload Validation & Magic-Byte Signature Verification**
   - **Files**: `src/utils/imageUploadUtils.js`, `src/services/storageService.js`, `storage.rules`
   - **Fix**: Removed `image/svg+xml` from client image allowlists (`isSupportedImageFile` and `STORAGE_CONFIG.SECURITY.ALLOWED_FILE_TYPES.IMAGES`) and blocked `.svg` / `image/svg+xml` inside `storageService.securityService.scanForMalware` to match `storage.rules`, eliminating active script execution vectors from uploaded SVG assets.
   - **Magic-Byte Inspection**: Added `inspectUploadMagicBytes(file, claimedMime)` on the upload path (`uploadFile` and `uploadFileWithProgress`) reading the leading 256 bytes of `File`/`Blob` payloads to reject disguised HTML, SVG, XML-SVG, PHP scripts, and PE (`MZ`) / ELF binaries even when renamed with `.jpg`, `.png`, `.webp`, or `.pdf` extensions, while enforcing header alignment for JPEG, PNG, GIF, WebP, BMP, HEIC/AVIF (`ftyp`), and `%PDF-`.

2. **Server-Authoritative Verification Metadata & Event Lifecycle Rules**
   - **Files**: `firestore.rules`, `src/config/profileContracts.js`, `functions/admin.js`
   - **Fix**: Added `verifiedType`, `verifiedCategory`, `verifiedAt`, `verifiedBy`, `verificationRevokedAt`, and `verificationRevokedBy` to both `firestore.rules#touchesServerAuthoritativeFields()` / `users` create prohibitions and `SERVER_AUTHORITATIVE_FIELDS` in `src/config/profileContracts.js` (maintaining 1:1 parity enforced by `profilePiiBoundary.test.js`). Clients can no longer self-assign or forge verification categories or revocation timestamps.
   - **Event Cancellation Fix**: Added `'cancelledAt'` to `match /events/{eventId}` `allow update` `affectedKeys().hasOnly([...])` in `firestore.rules`, resolving `permission-denied` failures when hosts cancel/delete events via `eventService.deleteEvent`.
   - **Audit Logging**: `applyVerificationDecision` in `functions/admin.js` validates admin authority via `assertAdmin`, handles `'approved' | 'rejected' | 'revoked'`, maps account categories to canonical `verifiedType` (`creator`, `business`, `organization`, `public_figure`), clears verification badges on revocation, and records immutable `CREATOR_VERIFICATION_*` entries in `moderation_logs`.

3. **Advertising Placement & Delivery Hardening**
   - **Files**: `functions/advertising.js`, `src/services/adDecisionEngine.js`, `src/services/messagesService.js`, `src/services/feedService.js`, `src/services/searchService.js`, `src/components/Ads/SponsoredPostCard.jsx`
   - **Fix**: Added `'messages'` to `VALID_PLACEMENTS` in `functions/advertising.js` so messaging campaigns retain dedicated placement identity instead of silently falling back to `'home'`. Replaced broken array-check and field-mapping bugs in Messaging and Home feed ad fetchers with a unified `adDecisionEngine` that enforces per-session frequency caps (`MAX_SESSION_IMPRESSIONS_PER_CAMPAIGN = 3`), viewer-hidden ad filtering (`readHiddenAdIds` / `hideAdForViewer`), and single-fire impression deduplication (`recordAdImpressionOnce`).

4. **Commercial Rate Freeze & Simulation Isolation**
   - **Files**: `src/shared/financialMath.cjs`, `src/screens/Admin/AdminEconomyScreen.jsx`
   - **Fix**: Preserved live production commission rates (`80/20` coin settlement, up to `35/65` creator ad pool), payout hold windows, and balances untouched. Added read-only `SIMULATION_POLICY_PRESETS` (`live` vs `directive_proposal` `70/30` and `45/55`) strictly inside `simulateFinancialScenarios` and the Admin Scenario Simulator tab.

---

## PoC Verification

All security controls above have deterministic automated proof-of-concept regression tests executed via Jest:

1. **PoC 1 — Disguised SVG/HTML/Binary Upload Rejection (`src/__tests__/storageUploadSecurity.test.js`)**
   - **Scenario A**: Attempting to validate an `image/svg+xml` file or `.svg` payload through `isSupportedImageFile` and `securityService.scanForMalware` returns `false` / `{ clean: false }`.
   - **Scenario B**: Crafting a malicious `<svg onload="alert(1)">` or `<html><script>...</script></html>` payload disguised with `type: 'image/jpeg'` or a PE `MZ` binary disguised as `.png` fails `inspectUploadMagicBytes` with `valid: false` before upload begins.
   - **Scenario C**: Authentic JPEG (`FF D8 FF`), PNG (`89 50 4E 47`), WebP (`RIFF....WEBP`), and `%PDF-` headers pass verification (`valid: true`).

2. **PoC 2 — Server-Authoritative Verification Fields & Rules Parity (`src/__tests__/profilePiiBoundary.test.js`, `src/__tests__/serverAuthoritativeFieldsRules.test.js`, `src/__tests__/verificationCategories.test.js`)**
   - Verifies 100% static parity between `firestore.rules` `touchesServerAuthoritativeFields()` and `SERVER_AUTHORITATIVE_FIELDS` in `src/config/profileContracts.js`, confirms `users` create rules block verification fields, confirms `events` update rules permit `cancelledAt`, and verifies `projectProfileForViewer` masks category metadata (`verifiedType: null`, `verifiedCategory: ''`) when a viewer is blocked or the target is unverified.

3. **PoC 3 — Cross-Placement Ad Frequency Cap & Hidden Ad Suppression (`src/__tests__/adDecisionEngine.test.js`)**
   - Verifies `selectAdForPlacement` handles `{ success, ads }` campaign responses across `'messages'`, `'home'`, and `'search'`, deduplicates repeated impressions for the same slot, blocks further selection once `MAX_SESSION_IMPRESSIONS_PER_CAMPAIGN` (3) is reached, and excludes ads marked hidden by `hideAdForViewer`.

4. **Note on Live Emulator & Production Providers**
   - Static rules parity and service unit PoCs ran and passed locally via Jest. Live Firebase Emulator runtime execution requires Java 21+ (not available in the local container), and external payment/ad/video/search SDKs remain unverified against live credentials.
