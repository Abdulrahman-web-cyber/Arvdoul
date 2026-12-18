# Security & Platform Hardening Walkthrough

# Security Summary

**Reviewed Files**: 31
**Issues Resolved**: 13

This walkthrough documents the verified security, privacy, dual-backend media authorization, and commercial integrity controls implemented across Arvdoul's Express media gateway (`server/mediaAuth.mjs`, `server/mediaRoutes.mjs`), WebSocket gateway (`server.ts`), Supabase Edge Functions (`media-lifecycle`, `outbox-worker`), browser media client (`src/services/supabaseMediaClient.js`), client cache layer (`src/utils/localContentCache.js`), Firestore security rules, and verification/advertising systems.

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Private Post Media Read Bypass | `server/mediaAuth.mjs` | 765 | Requests for `post-images`, `post-videos`, and `sparks-media` without a `postId` could bypass post visibility checks (`only_me`, `friends`, `followers`). | High | Fixed | Required a valid `postId` or stored `media_assets.entity_id`, failing closed (`403 storage/unauthorized`) when absent or restricted. |
| Private/Secret Community Media Bypass | `server/mediaAuth.mjs` | 813 | Requests targeting the private `communities` bucket could sign objects without verifying community existence or membership on `private`/`secret` communities. | High | Fixed | Required `communityId` or `media_assets.entity_id`, verified `communities/{id}`, and enforced membership for `private`/`secret` groups. |
| Banned/Suspended/Deleted Account Access | `server/mediaAuth.mjs`, `server.ts`, `supabase/functions/media-lifecycle/index.ts` | 481, 631, 47 | Restricted accounts (`banned`, `suspended`, `deleted`) could still request signed media URLs, upload/delete objects, or join realtime rooms. | High | Fixed | Added Firestore `accountStatus` verification across Express media auth, WebSocket joins, and Edge lifecycle handlers. |
| Realtime Room Display Name Spoofing | `server.ts` | 636, 847 | WebSocket `join` messages stored the client-supplied `msg.displayName` in the room roster without verifying the user profile. | Medium | Fixed | Loaded verified `displayName` inside `resolveAuthorizedRoomJoin` from Firestore `users/{uid}` and bound `authz.displayName` server-side. |
| Overly Broad Edge Function CORS | `supabase/functions/_shared/firebaseAuth.ts` | 30 | Edge Functions responded with `Access-Control-Allow-Origin: *` on all requests. | Medium | Fixed | Implemented `buildCorsHeaders(req)` matching `ALLOWED_ORIGINS` plus canonical Arvdoul Hosting and localhost origins. |
| Shared-Device Admin Cache Leak | `src/utils/localContentCache.js` | 215 | Account switching swept user/feed/message warm caches but skipped `LOCAL_ADMIN_WARM_PREFIX` keys. | Medium | Fixed | Added `LOCAL_ADMIN_WARM_PREFIX` to `sweepStaleWarmCaches` account-switch eviction. |
| Static SPA HTML Intercept Masking Gateway Errors | `src/services/supabaseMediaClient.js` | 83, 287 | Firebase Hosting static SPA rewrites returned `200 text/html` for `/api/media/*`, masking unconfigured backend gateways as generic JSON parse failures. | Medium | Fixed | Added `isHtmlGatewayResponse()` checks across JSON, metadata, and health routes to fail fast with `storage/backend-unconfigured`. |
| Disguised SVG/Binary Uploads | `src/utils/imageUploadUtils.js`, `src/services/storageService.js` | 1 | SVG payloads and mismatched binary/HTML files disguised with image extensions posed script-execution risks. | High | Fixed | Blocked `.svg`/`image/svg+xml` across allowlists and enforced `inspectUploadMagicBytes()` header validation before upload. |
| Verification Field Tampering & Event Cancel Rules | `firestore.rules`, `src/config/profileContracts.js` | 1 | Verification category/revocation metadata required server-authoritative rule protection and event cancellation lacked `cancelledAt`. | High | Fixed | Synchronized `SERVER_AUTHORITATIVE_FIELDS` with `firestore.rules` and added `'cancelledAt'` to `events` update keys. |
| Unthrottled Ad Placements | `functions/advertising.js`, `src/services/adDecisionEngine.js` | 1 | Messaging ads fell back to `'home'` placement and client pickers lacked frequency caps and hidden-ad suppression. | Low | Fixed | Added `'messages'` to `VALID_PLACEMENTS` and enforced `adDecisionEngine` per-session frequency caps and mute filtering. |
| Client-Only Rate Frozen Simulation Risk | `src/shared/financialMath.cjs` | 1 | Scenario previews needed strict separation from live settlement and creator coin split constants. | Medium | Fixed | Isolated `SIMULATION_POLICY_PRESETS` inside scenario preview evaluators without altering live commission math. |
| Supabase Media Gateway & Diagnostics | `src/services/storageService.js`, `src/services/supabaseMediaClient.js`, `server/mediaRoutes.mjs` | 1 | Media gateway helpers needed explicit HTML-intercept diagnostics, fixed `extractStorageTargetFromInput` route imports, array MIME allowlist normalization, and strict Supabase-only upload routing without unauthorized Firebase Storage fallbacks. | High | Fixed | Removed Firebase Storage upload fallback, fixed `extractStorageTargetFromInput` in `server/mediaRoutes.mjs`, updated `getAllowedFileTypes` for array/category allowlists, and surfaced honest `storage/backend-unconfigured` diagnostics. |
| PostCard Follow Sync & Offline Cancellation | `src/screens/PostCard.jsx`, `src/hooks/useFeedCardHydration.js`, `src/services/socialGraphService.js`, `src/services/userService.js`, `src/screens/PostOptionsDrawer.jsx`, `src/utils/OfflineQueue.js`, `src/offline/syncEngine.js` | 1 | Follow button state could desync across surfaces, fail to seed `followEdgeCache` on first tap, lack offline follow-request cancellation, or hit uninitialized sharded counters inside transactions. | High | Fixed | Seeded `followEdgeCache` on mutations, pre-initialized `countersManager._ensure()` before follow transactions, added `user.cancelFollowRequest` offline queue + sync handler, preserved `follow_back` state on cross-surface `arvdoul:follow-changed` events, and guarded pointer/mouse/preventDefault + private optimistic states. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Firebase Identity & Token Verification | `server/mediaAuth.mjs`, `supabase/functions/_shared/firebaseAuth.ts` | Validates Firebase RS256 ID tokens against Google X.509 certificates, verifies `aud`/`iss`/`exp`/`sub`, and enforces verified sign-in claims. |
| Supabase Service-Role Secret Isolation | `server/supabaseStorage.mjs`, `server/configValidator.mjs` | Keeps `SUPABASE_SECRET_KEY` and `OUTBOX_CRON_SECRET` strictly in server `process.env` / Edge Deno secrets, never exposing secrets in Vite `VITE_*` variables or config reports. |
| Magic-Byte & Size Limits | `src/services/supabaseMediaClient.js`, `server/mediaAuth.mjs` | Enforces 50 MiB ceiling for Supabase Free tier (`52,428,800 B`), MIME allowlists per bucket, path-traversal checks, and leading-byte inspection. |
| Bidirectional Block & Visibility Rules | `server/mediaAuth.mjs`, `src/services/socialGraphService.js` | Checks both `blocks/{a}_{b}` and `blocks/{b}_{a}` plus audience scopes (`only_me`, `friends`, `followers`, `close_circle`, `selected`) before issuing private signed URLs. |

---

## PoC Verification

All controls above were tested locally using Jest unit and integration suites (`src/__tests__/platformHardeningAndMediaRepair.test.js`, `src/__tests__/supabaseMediaIntegration.test.js`, `src/__tests__/dualBackendHardening.test.js`, `src/__tests__/storageRulesPathAlignment.test.js`, `src/__tests__/storageUploadSecurity.test.js`, and `src/__tests__/adDecisionEngine.test.js`). Live Firebase Emulator suites (requiring Java 21+) and live remote deployments remain outside local container execution and require deployment verification once production environment secrets are provisioned.

### 1. Private Post Media Read Bypass Blocked (`server/mediaAuth.mjs`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Object Visibility Enforcement |
| Impact | High |
| Affected File | `server/mediaAuth.mjs:765` |
| Test Scenario | Signed-in `viewer_1` requests signed read URL for `post-images/author_1/img.jpg` without `postId`, and requests `post-videos/author_1/vid.mp4` referencing an `only_me` post. |

#### How It Was Fixed
`authorizeReadRequest` requires an explicit `postId` or PostgreSQL `media_assets.entity_id`, loads `posts/{id}`, verifies author alignment and moderation/deletion flags, and checks `visibility` (`only_me`, `friends`, `followers`) before returning `allowed: true`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `authorizeReadRequest` receives `rawPath: 'post-images/author_1/img.jpg'` with empty `postId` and `assetRecord: null`. | Enters `post-images`/`post-videos`/`sparks-media` branch |
| 2 | `effectivePostId` resolves to `''` and `postDoc` is `null` at `server/mediaAuth.mjs:774-784`. | Throws `403 storage/unauthorized` |
| 3 | Repeat request with `postId: 'post_private'` (`visibility: 'only_me'`) hits `server/mediaAuth.mjs:793-795`. | Throws `403 storage/unauthorized` (**Handled Safely**) |

#### Conclusion
**Fix Verified** — Verified in `src/__tests__/platformHardeningAndMediaRepair.test.js`; unreferenced or restricted private post media fails closed with HTTP `403`.

### 2. Restricted Account Rejection Across Media & Realtime (`server/mediaAuth.mjs`, `server.ts`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Account Status Check |
| Impact | High |
| Affected File | `server/mediaAuth.mjs:481`, `server.ts:631` |
| Test Scenario | Caller `u_bad` with `accountStatus: 'banned' | 'suspended' | 'deleted'` attempts media upload (`posts/u_bad/pic.jpg`), private read (`users/u_bad/private.jpg`), delete, or WebSocket room join. |

#### How It Was Fixed
`assertActiveAccountStatus` inspects `users/{uid}.accountStatus` on every upload, private read, and delete request, and `resolveAuthorizedRoomJoin` performs the same check before issuing WebSocket room membership.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller `u_bad` presents a verified ID token to `authorizeUploadRequest` / `authorizeReadRequest` / `authorizeDeleteRequest`. | Enters authorization handler |
| 2 | `assertActiveAccountStatus(fsReader, 'u_bad')` loads `users/u_bad` at `server/mediaAuth.mjs:481-489`. | Sees `banned`/`suspended`/`deleted` status |
| 3 | Throws `makeHttpError(403, 'storage/unauthorized', ...)` (and closes WS with `4003` in `server.ts:632-633`). | **Handled Safely** |

#### Conclusion
**Fix Verified** — Verified in `src/__tests__/platformHardeningAndMediaRepair.test.js`; restricted accounts are blocked across all three media operations and `/ws` room joins.

### 3. Static Hosting SPA HTML Gateway Intercept Detection (`src/services/supabaseMediaClient.js`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Silent Gateway Misconfiguration Fallback |
| Impact | Medium |
| Affected File | `src/services/supabaseMediaClient.js:83, 616` |
| Test Scenario | Static Firebase Hosting returns `200 text/html` (`<!doctype html>...`) for `/api/media/signed-url` and `/api/media/health` when `VITE_MEDIA_API_BASE_URL` is unset. |

#### How It Was Fixed
Added `isHtmlGatewayResponse()` to `apiJsonRequest`, `getMediaMetadataFromSupabase`, and `checkMediaGatewayHealth` so HTML fallback responses throw explicit `storage/backend-unconfigured` errors and return structured `status: 'unconfigured'` diagnostics.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `resolveMediaUrl('stories/u1/vibe.mp4')` posts to `/api/media/signed-url`. | Receives `text/html` SPA shell |
| 2 | `isHtmlGatewayResponse(ct, text)` returns `true` at `src/services/supabaseMediaClient.js:83-88`. | Rejects with `storage/backend-unconfigured` |
| 3 | Derived `inflightUrlRequests` promise safely absorbs unhandled rejection (`urlPromise.catch(() => {})`). | **Handled Safely** |

#### Conclusion
**Fix Verified** — Verified in `src/__tests__/platformHardeningAndMediaRepair.test.js`; SPA HTML intercepts fail predictably without crashing client promises.

### 4. Disguised SVG/HTML/Binary Upload Rejection (`src/__tests__/storageUploadSecurity.test.js`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe File Type Upload Bypass |
| Impact | High |
| Affected File | `src/utils/imageUploadUtils.js`, `src/services/storageService.js` |
| Test Scenario | Payload starting with `<svg onload="alert(1)">` or `MZ` PE header renamed with `type: 'image/jpeg'` passed to `inspectUploadMagicBytes`. |

#### How It Was Fixed
Removed SVG from client upload allowlists and added leading-byte inspection in `inspectUploadMagicBytes` before dispatching uploads.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `uploadMediaToSupabase` calls `inspectUploadMagicBytes(file, contentType)`. | Reads leading 256 bytes |
| 2 | Signature matches `<svg` / `<html` / `MZ` instead of JPEG/PNG/WebP/PDF magic headers. | Returns `{ valid: false }` |
| 3 | Upload aborts with `storage/invalid-argument` before calling `/api/media/upload-url`. | **Handled Safely** |

#### Conclusion
**Fix Verified** — Verified in `src/__tests__/storageUploadSecurity.test.js`; disguised active/binary payloads are rejected client-side and server-side.

### 5. Supabase Media Hardening & `PostCard` Follow Button Synchronization

- **Supabase Media Hardening (`src/services/storageService.js`, `src/services/supabaseMediaClient.js`, `server/mediaRoutes.mjs`)**: Kept Supabase Storage (`pnwyyaqgmghlwkyxrgsu`) as the sole designated media upload/read/listing backend across all 22 buckets (retaining legacy read/delete passthrough strictly for historical `firebasestorage`/`gs://` URLs), fixed `extractStorageTargetFromInput` imports on signed-url/confirm/metadata routes, and normalized `getAllowedFileTypes` for array-based category and MIME allowlists.
- **Follow Button & Sync (`src/screens/PostCard.jsx`, `src/hooks/useFeedCardHydration.js`, `src/services/socialGraphService.js`, `src/services/userService.js`, `src/screens/PostOptionsDrawer.jsx`, `src/utils/OfflineQueue.js`, `src/offline/syncEngine.js`)**: Seeded `followEdgeCache` on first follow mutation, initialized `countersManager._ensure()` prior to follow transactions, added offline queueing and sync replay for `user.cancelFollowRequest`, emitted scoped `arvdoul:follow-changed` events across `userService` and `PostOptionsDrawer` while preserving `follow_back` status, and hardened `PostCard` tap propagation (`onMouseDown`, `onPointerDown`, `onTouchStart`, `preventDefault`) and private-account optimistic state.
- **Verification**: Full `npm run lint`, `npx tsc --noEmit`, `npm run build`, live Supabase Storage 22-bucket probe, and non-emulator Jest verification suites executed cleanly.
