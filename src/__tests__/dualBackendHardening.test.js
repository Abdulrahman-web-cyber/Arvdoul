/**
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

async function requestApp(app, method, reqPath, { token, body } = {}) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Dual-Backend Hardening & Production Contracts', () => {
  test('Supabase SQL migration defines strict RLS, 50 MiB limit, and safe function search_path', () => {
    const sql = read('supabase/migrations/20261217000001_arvdoul_dual_backend_core.sql').toLowerCase();
    const tables = [
      'media_assets',
      'cross_backend_outbox',
      'cross_backend_inbox',
      'notification_dispatch_queue',
      'push_device_tokens',
      'account_lifecycle_jobs',
    ];
    for (const table of tables) {
      expect(sql).toContain(`create table if not exists public.${table}`);
      expect(sql).toContain(`alter table public.${table} enable row level security`);
      expect(sql).toContain(`create policy ${table}_service_role`);
      expect(sql).toContain(`on public.${table}`);
    }
    expect(sql).toMatch(/revoke all on table[\s\S]+public\.media_assets[\s\S]+from public, anon, authenticated/);
    expect(sql).toContain('byte_size >= 0 and byte_size <= 52428800');
    expect(sql).toContain('set search_path = public, pg_temp');
  });

  test('Supabase Edge Functions verify Firebase RS256 ID tokens without embedded secrets', () => {
    const authHelper = read('supabase/functions/_shared/firebaseAuth.ts');
    const lifecycleFn = read('supabase/functions/media-lifecycle/index.ts');
    const workerFn = read('supabase/functions/outbox-worker/index.ts');

    expect(authHelper).toContain('securetoken@system.gserviceaccount.com');
    expect(authHelper).toContain('arvdoul-8057b');
    expect(authHelper).toContain('isVerifiedSessionClaims');
    expect(authHelper).toContain('constantTimeEqual');

    expect(lifecycleFn).toContain('verifyFirebaseIdToken');
    expect(lifecycleFn).toContain('50 * 1024 * 1024');
    expect(lifecycleFn).toContain('cross_backend_outbox');

    expect(workerFn).toContain('constantTimeEqual');
    expect(workerFn).toContain('cross_backend_inbox');
    expect(workerFn).toContain('/storage/v1/object/');

    for (const src of [authHelper, lifecycleFn, workerFn]) {
      expect(src).not.toMatch(/sb_secret_[A-Za-z0-9_-]{8,}/);
    }
  });

  test('Firebase RTDB rules lock down root and validate typing payloads cleanly', () => {
    const dbRules = JSON.parse(read('database.rules.json'));
    const firebaseCfg = JSON.parse(read('firebase.json'));

    expect(dbRules.rules['.read']).toBe(false);
    expect(dbRules.rules['.write']).toBe(false);
    const typingUserRule = dbRules.rules.typing.$conversationId.$userId['.write'];
    expect(typingUserRule).toContain('auth != null');
    expect(typingUserRule).toContain('auth.uid == $userId');
    expect(typingUserRule).toContain('isTyping');
    expect(typingUserRule).toContain('timestamp');

    expect(firebaseCfg.database?.rules).toBe('database.rules.json');
    expect(firebaseCfg.emulators?.database?.port).toBe(9000);
  });

  test('Express SSRF blocks CGNAT/reserved IPs, sanitizes preview images, and Spark WS uses Firestore reader', async () => {
    const mediaRoutes = await import('../../server/mediaRoutes.mjs');
    const mediaAuth = await import('../../server/mediaAuth.mjs');
    const supabaseStorage = await import('../../server/supabaseStorage.mjs');
    const serverSrc = read('server.ts');

    const app = express();
    app.use(express.json());
    const verifyTokenClaims = async (tok) => (tok === 'valid-u1' ? { uid: 'u1', email_verified: true } : null);
    app.post('/api/link-preview', (req, res) => mediaRoutes.handleLinkPreviewRequest(req, res, verifyTokenClaims));

    const cgnatRes = await requestApp(app, 'POST', '/api/link-preview', {
      token: 'valid-u1',
      body: { url: 'http://100.64.0.1/internal' },
    });
    expect(cgnatRes.status).toBe(403);

    const reservedRes = await requestApp(app, 'POST', '/api/link-preview', {
      token: 'valid-u1',
      body: { url: 'http://198.51.100.10/meta' },
    });
    expect(reservedRes.status).toBe(403);

    expect(mediaRoutes.safePreviewImage('javascript:alert(1)', 'https://example.com')).toBe('');
    expect(mediaRoutes.safePreviewImage('data:image/svg+xml,<svg/>', 'https://example.com')).toBe('');
    expect(mediaRoutes.safePreviewImage('https://user:pass@example.com/a.jpg', 'https://example.com')).toBe('');
    expect(mediaRoutes.safePreviewImage('http://127.0.0.1/a.jpg', 'https://example.com')).toBe('');
    expect(mediaRoutes.safePreviewImage('/og/cover.jpg', 'https://arvdoul.com')).toBe('https://arvdoul.com/og/cover.jpg');

    // Legacy story fallback enforces private-account follower check
    const fsReader = {
      async getDoc(p) {
        if (p === 'users/priv_owner') return { isPrivate: true };
        return null;
      },
      async exists(p) {
        return p === 'follows/follower_u_priv_owner';
      },
    };
    await expect(
      mediaAuth.authorizeReadRequest({
        caller: { uid: 'stranger', claims: { email_verified: true } },
        fsReader,
        rawPath: 'stories/priv_owner/legacy.jpg',
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      mediaAuth.authorizeReadRequest({
        caller: { uid: 'follower_u', claims: { email_verified: true } },
        fsReader,
        rawPath: 'stories/priv_owner/legacy.jpg',
      })
    ).resolves.toMatchObject({ allowed: true });

    // SUPABASE_SERVICE_ROLE_KEY fallback works in server/supabaseStorage.mjs
    const prevSecret = process.env.SUPABASE_SECRET_KEY;
    const prevRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevUrl = process.env.SUPABASE_URL;
    try {
      delete process.env.SUPABASE_SECRET_KEY;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'role-fallback-value';
      process.env.SUPABASE_URL = 'https://pnwyyaqgmghlwkyxrgsu.supabase.co';
      expect(supabaseStorage.getSupabaseConfig().configured).toBe(true);
    } finally {
      if (prevSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
      else process.env.SUPABASE_SECRET_KEY = prevSecret;
      if (prevRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevRole;
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
    }

    // server.ts wires createFirestoreReader for Spark-plan WS verification
    expect(serverSrc).toContain('createServerFirestoreReader');
    expect(serverSrc).toContain('resolveAuthorizedRoomJoin(roomId, verifiedUid, verifiedAuthToken)');
  });

  test('Account-switch cleanup, VideoEditor UID scoping, and 50 MiB client ceilings align', async () => {
    const authCtxSrc = read('src/context/AuthContext.jsx');
    const videoEditorSrc = read('src/screens/VideoEditor/VideoEditorScreen.jsx');
    const createPostConsts = await import('../screens/CreatePost/createPostConstants.js');
    const storageSvcSrc = read('src/services/storageService.js');
    const supabaseMediaClient = await import('../services/supabaseMediaClient.js');

    expect(authCtxSrc).toContain('purgeVideoProjectsForOwner');
    expect(authCtxSrc).toContain('purgeVibeDraftsForOwner');
    expect(authCtxSrc).toContain('purgeAudioProjectsForOwner');
    expect(authCtxSrc).toContain('clearMediaUrlCache');
    expect(authCtxSrc).toContain('purgeDepartingAccountQueues(departingSwitchUid)');

    expect(videoEditorSrc).toContain('resolveActiveProjectOwnerUid');
    expect(videoEditorSrc).toContain('arvdoul:session-clear');

    expect(createPostConsts.MAX_FILE_SIZE_BYTES).toBe(50 * 1024 * 1024);
    expect(createPostConsts.MEDIA_LIMITS.maxFileSizeMB).toBe(50);
    expect(createPostConsts.MEDIA_LIMITS.maxAudioSizeMB).toBe(50);
    expect(storageSvcSrc).toContain('MAX_FILE_SIZE: 50 * 1024 * 1024');
    expect(supabaseMediaClient.SUPABASE_MAX_OBJECT_BYTES).toBe(50 * 1024 * 1024);

    await expect(
      supabaseMediaClient.uploadMediaToSupabase(
        { size: 51 * 1024 * 1024, type: 'video/mp4', name: 'oversize.mp4' },
        'videos/u1/oversize.mp4',
        { skipMagicCheck: true }
      )
    ).rejects.toMatchObject({ code: 'storage/quota-exceeded' });
  });

  test('outbox-worker verifies Vault secret, recovers stale locks, paginates deletes, and uses valid notification status', () => {
    const workerSrc = read('supabase/functions/outbox-worker/index.ts');
    const lifecycleSrc = read('supabase/functions/media-lifecycle/index.ts');

    // The worker verifies a dedicated Vault secret through a service-role-only RPC.
    expect(workerSrc).toContain("'arvdoul_verify_outbox_cron_secret'");
    expect(workerSrc).toContain('constantTimeEqual(headerSecret, serviceKey)');
    expect(workerSrc).not.toContain("Deno.env.get('OUTBOX_CRON_SECRET')");
    expect(workerSrc).toContain('locked_at.is.null');
    expect(workerSrc).toContain('deleteUserMediaAssetsPaginated');
    expect(workerSrc).toContain("status: fullyCleaned ? 'completed' : 'partial'");
    expect(workerSrc).toContain(".in('status', ['sent', 'skipped'])");
    expect(workerSrc).not.toContain("'dispatched'");

    // media-lifecycle fails closed when account status lookup is unavailable
    expect(lifecycleSrc).toContain('accountCheck.unavailable');
    expect(lifecycleSrc).toContain('storage/unavailable');
    expect(lifecycleSrc).toContain('ALLOWED_VISIBILITIES');
  });

  test('Express /api/media/confirm enforces verified session, propagates transient objectExists errors, and DELETE reports outboxQueued', async () => {
    const mediaRoutes = await import('../../server/mediaRoutes.mjs');
    const app = express();
    app.use(express.json());
    const verifyTokenClaims = async (tok) => {
      if (tok === 'verified-u1') return { uid: 'u1', email_verified: true };
      if (tok === 'unverified-u2') return { uid: 'u2', email_verified: false, firebase: { sign_in_provider: 'password' } };
      return null;
    };
    const storageClient = {
      isConfigured: () => true,
      objectExists: async () => {
        const err = new Error('Storage existence check failed (503)');
        err.status = 502;
        err.code = 'storage/unavailable';
        throw err;
      },
      deleteObject: async () => {
        const err = new Error('Upstream storage outage');
        err.status = 503;
        err.code = 'storage/delete-failed';
        throw err;
      },
      markMediaAssetDeleted: async () => true,
      enqueueOutboxEvent: async () => false,
    };
    app.use('/api/media', mediaRoutes.createMediaRouter({ verifyTokenClaims, storageClient }));

    const unverifiedRes = await requestApp(app, 'POST', '/api/media/confirm', {
      token: 'unverified-u2',
      body: { path: 'stories/u2/a.jpg' },
    });
    expect(unverifiedRes.status).toBe(403);

    const transientRes = await requestApp(app, 'POST', '/api/media/confirm', {
      token: 'verified-u1',
      body: { path: 'stories/u1/a.jpg' },
    });
    expect(transientRes.status).toBe(502);

    const deleteFailRes = await requestApp(app, 'DELETE', '/api/media/object', {
      token: 'verified-u1',
      body: { path: 'stories/u1/a.jpg' },
    });
    expect(deleteFailRes.status).toBe(503);
    expect(deleteFailRes.json.success).toBe(false);
    expect(deleteFailRes.json.outboxQueued).toBe(false);
    expect(deleteFailRes.json.pendingRetry).toBe(false);
  });

  test('Phase 1 hardening: RTDB typing channel, legacy story rules, SW origin check, CORS allowlist, and health 503', async () => {
    const dbRules = JSON.parse(read('database.rules.json'));
    const storageRules = read('storage.rules');
    const fcmSw = read('public/firebase-messaging-sw.js');
    const serverSrc = read('server.ts');
    const fbAuthTs = read('supabase/functions/_shared/firebaseAuth.ts');
    const mediaAuth = await import('../../server/mediaAuth.mjs');

    // RTDB typing requires unguessable tc_<32 hex> channel ID on both read and write
    expect(dbRules.rules.typing.$conversationId['.read']).toContain('matches(/^tc_[a-f0-9]{32}$/)');
    expect(dbRules.rules.typing.$conversationId.$userId['.write']).toContain('matches(/^tc_[a-f0-9]{32}$/)');

    // Legacy 2-segment story path refuses new writes
    expect(storageRules).toMatch(/match\s+\/stories\/\{userId\}\/\{fileName\}\s*\{[\s\S]*?allow write:\s*if false;/);

    // FCM SW checks event.origin before handling SHOW_NOTIFICATION
    expect(fcmSw).toContain('if (event.origin && event.origin !== self.location.origin) return;');

    // Broad *.run.app wildcard removed from Express, Edge Function, and AdSense allowlists
    const adsenseCfgSrc = read('src/config/adsenseConfig.js');
    const messagingSrc = read('src/services/messagesService.js');
    expect(serverSrc).not.toContain("host.endsWith('.run.app')");
    expect(fbAuthTs).not.toContain("host.endsWith('.run.app')");
    expect(adsenseCfgSrc).not.toContain("hostname.endsWith('.run.app')");
    expect(serverSrc).toContain('res.status(healthy ? 200 : 503)');

    // Typing capability channel rotates on member removal and clears on session cache reset
    expect(messagingSrc).toContain('this.typingChannelCache?.clear()');
    expect(messagingSrc).toContain('{ typingChannelId: rotated }');

    // Linked legacy story record enforces per-story expiry and visibility
    const linkedFsReader = {
      async getDoc(p) {
        if (p === 'stories/s_expired') {
          return { userId: 'owner_u', visibility: 'public', expiresAt: Date.now() - 60_000 };
        }
        return null;
      },
      async exists() {
        return false;
      },
    };
    await expect(
      mediaAuth.authorizeReadRequest({
        caller: { uid: 'viewer_u', claims: { email_verified: true } },
        fsReader: linkedFsReader,
        rawPath: 'stories/owner_u/old.jpg',
        assetRecord: { entity_id: 's_expired' },
      })
    ).rejects.toMatchObject({ status: 403 });
  });
});
