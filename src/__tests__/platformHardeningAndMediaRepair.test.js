/**
 * Platform-Wide Hardening, Dual-Backend Coordination & 22-Bucket Media Repair Tests
 */
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

function makeMemoryFsReader(docs = {}) {
  return {
    async getDoc(docPath) {
      return Object.prototype.hasOwnProperty.call(docs, docPath) ? docs[docPath] : null;
    },
    async exists(docPath) {
      return Boolean(Object.prototype.hasOwnProperty.call(docs, docPath) && docs[docPath] !== null);
    },
  };
}

function makeMockStorageClient() {
  const files = new Map();
  const calls = [];
  return {
    files,
    calls,
    async uploadObject(bucket, storagePath, buffer, options = {}) {
      calls.push({ op: 'upload', bucket, storagePath, options });
      files.set(`${bucket}/${storagePath}`, { buffer, options });
      return { path: storagePath, size: buffer.length };
    },
    async createSignedUrl(bucket, storagePath, expiresIn = 300) {
      calls.push({ op: 'sign', bucket, storagePath, expiresIn });
      return { signedUrl: `https://signed.supabase.local/${bucket}/${storagePath}?exp=${expiresIn}` };
    },
    getPublicUrl(bucket, storagePath) {
      return `https://public.supabase.local/${bucket}/${storagePath}`;
    },
    async removeObject(bucket, storagePath) {
      calls.push({ op: 'remove', bucket, storagePath });
      files.delete(`${bucket}/${storagePath}`);
      return { deleted: true };
    },
    async getObjectMetadata(bucket, storagePath) {
      return files.has(`${bucket}/${storagePath}`) ? { size: files.get(`${bucket}/${storagePath}`).buffer.length } : null;
    },
    async objectExists(bucket, storagePath) {
      return files.has(`${bucket}/${storagePath}`);
    },
    async listObjects(bucket, prefix = '', limit = 50) {
      calls.push({ op: 'list', bucket, prefix, limit });
      return [];
    },
    async upsertMediaAsset(record) {
      calls.push({ op: 'upsertMediaAsset', record });
      return { ok: true };
    },
    async getMediaAsset(bucket, storagePath) {
      calls.push({ op: 'getMediaAsset', bucket, storagePath });
      if (bucket === 'post-images' && storagePath === 'author1/indexed-asset.jpg') {
        return { entity_id: 'post-private-1', owner_uid: 'author1', status: 'ready' };
      }
      return null;
    },
    async confirmMediaAsset(bucket, storagePath, patch) {
      calls.push({ op: 'confirmMediaAsset', bucket, storagePath, patch });
      return { ok: true };
    },
    async markMediaAssetDeleted(bucket, storagePath) {
      calls.push({ op: 'markMediaAssetDeleted', bucket, storagePath });
      return { ok: true };
    },
    async enqueueOutboxEvent(event) {
      calls.push({ op: 'enqueueOutboxEvent', event });
      return { ok: true };
    },
  };
}

async function startTestApp(router) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/media', router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    request(method, reqPath, { headers = {}, body } = {}) {
      return new Promise((resolve, reject) => {
        const url = new URL(`${baseUrl}${reqPath}`);
        const payload = body !== undefined ? JSON.stringify(body) : null;
        const req = http.request(
          {
            hostname: url.hostname,
            port: url.port,
            path: url.pathname + url.search,
            method,
            headers: {
              ...headers,
              ...(payload
                ? {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload),
                  }
                : {}),
            },
          },
          (res) => {
            let text = '';
            res.on('data', (chunk) => {
              text += chunk;
            });
            res.on('end', () => {
              let json = null;
              try {
                json = text ? JSON.parse(text) : null;
              } catch {
                json = null;
              }
              resolve({ status: res.statusCode, json, text });
            });
          }
        );
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('1. Configuration Validators (Client & Server)', () => {
  test('client runtimeConfig produces non-secret diagnostic summary', async () => {
    const { getPlatformConfigReport } = await import('../config/runtimeConfig.js');
    const report = getPlatformConfigReport();

    expect(report).toHaveProperty('firebase');
    expect(report).toHaveProperty('supabaseMedia');
    expect(report).toHaveProperty('ads');
    expect(['configured', 'partial', 'unconfigured']).toContain(report.firebase.status);
    expect(['configured', 'partial', 'unconfigured']).toContain(report.supabaseMedia.status);
    expect(JSON.stringify(report)).not.toContain('sb_secret_');
  });

  test('server configValidator reports missing secrets cleanly without leaking values', async () => {
    const { validateServerConfig } = await import('../../server/configValidator.mjs');
    const secretVal = 'sb_secret_super_sensitive_token_12345';
    const report = validateServerConfig({
      env: {
        FIREBASE_PROJECT_ID: 'arvdoul-8057b',
        SUPABASE_URL: 'https://pnwyyaqgmghlwkyxrgsu.supabase.co',
        SUPABASE_SECRET_KEY: secretVal,
        ALLOWED_ORIGINS: 'https://arvdoul-8057b.web.app',
        OUTBOX_CRON_SECRET: 'cron_secret_xyz',
      },
      cwd: ROOT,
    });

    expect(report.ready).toBe(true);
    expect(report.supabase.status).toBe('configured');
    expect(report.allowedOriginsConfigured).toBe(true);
    expect(report.outboxWorkerSecretConfigured).toBe(true);
    expect(JSON.stringify(report)).not.toContain(secretVal);
    expect(JSON.stringify(report)).not.toContain('cron_secret_xyz');
  });
});

describe('2. Media Authorization, Account Status Enforcement & Read Bypasses', () => {
  test('banned, suspended, and deleted accounts are denied upload/read/delete', async () => {
    const {
      authorizeUploadRequest,
      authorizeReadRequest,
      authorizeDeleteRequest,
    } = await import('../../server/mediaAuth.mjs');

    for (const status of ['banned', 'suspended', 'deleted']) {
      const fsReader = makeMemoryFsReader({
        'users/u_bad': { accountStatus: status },
      });
      const caller = { uid: 'u_bad', claims: { email_verified: true } };

      await expect(
        authorizeUploadRequest({
          caller,
          bucketHint: 'posts',
          rawPath: 'posts/u_bad/pic.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024,
          fsReader,
        })
      ).rejects.toMatchObject({ status: 403, code: 'storage/unauthorized' });

      await expect(
        authorizeReadRequest({
          caller,
          bucketHint: 'stories',
          rawPath: 'stories/u_bad/vibe.jpg',
          fsReader,
        })
      ).rejects.toMatchObject({ status: 403, code: 'storage/unauthorized' });

      await expect(
        authorizeDeleteRequest({
          caller,
          bucketHint: 'posts',
          rawPath: 'posts/u_bad/pic.jpg',
          fsReader,
        })
      ).rejects.toMatchObject({ status: 403, code: 'storage/unauthorized' });
    }
  });

  test('post-images/post-videos/sparks-media fail closed without postId or assetRecord entity_id', async () => {
    const { authorizeReadRequest } = await import('../../server/mediaAuth.mjs');

    const fsReader = makeMemoryFsReader({
      'users/viewer1': { accountStatus: 'active' },
      'users/author1': { isPrivate: true, accountStatus: 'active' },
      'posts/post-private-1': {
        authorId: 'author1',
        authorIsPrivate: true,
        status: 'published',
        visibility: 'followers',
        isDeleted: false,
      },
    });
    const caller = { uid: 'viewer1', claims: { email_verified: true } };

    // Missing postId and missing assetRecord -> must deny rather than fall back to open read
    await expect(
      authorizeReadRequest({
        caller,
        bucketHint: 'post-images',
        rawPath: 'post-images/author1/photo.jpg',
        fsReader,
      })
    ).rejects.toMatchObject({ status: 403 });

    // Even when assetRecord supplies entity_id, non-follower of private post is denied
    await expect(
      authorizeReadRequest({
        caller,
        bucketHint: 'post-images',
        rawPath: 'post-images/author1/indexed-asset.jpg',
        storageClient: makeMockStorageClient(),
        fsReader,
      })
    ).rejects.toMatchObject({ status: 403 });
  });

  test('private communities media requires membership and fails closed without communityId', async () => {
    const { authorizeReadRequest } = await import('../../server/mediaAuth.mjs');

    const fsReader = makeMemoryFsReader({
      'users/outsider': { accountStatus: 'active' },
      'users/member1': { accountStatus: 'active' },
      'communities/comm-secret': { visibility: 'secret', privacy: 'private', members: ['member1'] },
    });
    const storageClient = makeMockStorageClient();
    storageClient.getMediaAsset = async () => ({ entity_id: 'comm-secret', owner_uid: 'u_owner' });

    await expect(
      authorizeReadRequest({
        caller: { uid: 'outsider', claims: { email_verified: true } },
        bucketHint: 'communities',
        rawPath: 'communities/u_owner/banner.jpg',
        fsReader,
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      authorizeReadRequest({
        caller: { uid: 'outsider', claims: { email_verified: true } },
        bucketHint: 'communities',
        rawPath: 'communities/u_owner/banner.jpg',
        assetRecord: { entity_id: 'comm-secret' },
        fsReader,
      })
    ).rejects.toMatchObject({ status: 403 });

    const ok = await authorizeReadRequest({
      caller: { uid: 'member1', claims: { email_verified: true } },
      bucketHint: 'communities',
      rawPath: 'communities/u_owner/banner.jpg',
      assetRecord: { entity_id: 'comm-secret' },
      fsReader,
    });
    expect(ok.allowed).toBe(true);
  });
});

describe('2b. Unproven safety queries fail closed', () => {
  test('a query helper with no Admin credentials does not fall back to canonical ids', async () => {
    const { checkBidirectionalBlock } = await import('../../server/mediaAuth.mjs');
    const reader = {
      async query() { return null; },
      async exists() { return false; },
    };
    await expect(checkBidirectionalBlock(reader, 'a', 'b')).resolves.toBe(true);
  });
});

describe('3. Media Gateway Routes (/health, /confirm, /list, Outbox Delete Fallback)', () => {
  test('exposes /health, /confirm, /list, and enqueues outbox on storage remove failure', async () => {
    const { createMediaRouter } = await import('../../server/mediaRoutes.mjs');
    const storageClient = makeMockStorageClient();
    const docs = {
      'users/user1': { accountStatus: 'active' },
    };

    storageClient.isConfigured = () => true;
    storageClient.deleteObject = async (bucket, objectKey) => storageClient.removeObject(bucket, objectKey);

    const router = createMediaRouter({
      verifyTokenClaims: async () => ({ uid: 'user1', email_verified: true }),
      getAdminFirestore: async () => ({
        doc: (docPath) => ({
          get: async () => ({
            exists: Object.prototype.hasOwnProperty.call(docs, docPath),
            data: () => docs[docPath] || null,
          }),
        }),
      }),
      storageClient,
    });

    const srv = await startTestApp(router);
    try {
      const healthRes = await srv.request('GET', '/api/media/health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.json.configured).toBe(true);
      expect(healthRes.json.buckets.total).toBe(22);

      await storageClient.uploadObject('posts', 'user1/sample.jpg', Buffer.from('sample-image'));

      const confirmRes = await srv.request('POST', '/api/media/confirm', {
        headers: { Authorization: 'Bearer tok' },
        body: {
          bucket: 'posts',
          path: 'posts/user1/sample.jpg',
          entityId: 'post-99',
          status: 'ready',
        },
      });
      expect(confirmRes.status).toBe(200);
      expect(confirmRes.json.success).toBe(true);
      expect(storageClient.calls.some((c) => c.op === 'confirmMediaAsset')).toBe(true);

      const listRes = await srv.request('POST', '/api/media/list', {
        headers: { Authorization: 'Bearer tok' },
        body: { path: 'posts/user1/' },
      });
      expect(listRes.status).toBe(200);

      // Force deleteObject failure to verify compensating outbox event enqueue
      storageClient.deleteObject = async () => {
        throw new Error('upstream storage transient error');
      };
      const delRes = await srv.request('DELETE', '/api/media/object', {
        headers: { Authorization: 'Bearer tok' },
        body: { bucket: 'posts', path: 'posts/user1/sample.jpg' },
      });
      expect(delRes.status).toBe(500);
      expect(
        storageClient.calls.some(
          (c) => c.op === 'enqueueOutboxEvent' && c.event.eventType === 'media.object.delete'
        )
      ).toBe(true);
    } finally {
      await srv.close();
    }
  });
});

describe('4. Client Media Gateway Resilience & 50 MiB Limits', () => {
  test('SPA HTML fallback rejects cleanly with storage/backend-unconfigured and no unhandled rejection', async () => {
    const {
      resolveMediaUrl,
      invalidateCachedMediaUrl,
      checkMediaGatewayHealth,
    } = await import('../services/supabaseMediaClient.js');

    const prevWindow = global.window;
    const prevFetch = global.fetch;
    try {
      global.window = {
        _arvdoul_auth: {
          currentUser: { uid: 'u1', getIdToken: async () => 'fake-id-token' },
        },
        location: { origin: 'https://arvdoul-8057b.web.app' },
      };
      global.fetch = async (url) => {
        if (String(url).includes('/api/media/health')) {
          return new Response('<!doctype html><html><body>SPA</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      };

      const health = await checkMediaGatewayHealth();
      expect(health.healthy).toBe(false);
      expect(health.code).toBe('storage/backend-unconfigured');

      invalidateCachedMediaUrl('stories/u1/test.mp4');
      await expect(resolveMediaUrl('stories/u1/test.mp4')).rejects.toMatchObject({
        code: 'storage/backend-unconfigured',
      });
    } finally {
      global.window = prevWindow;
      global.fetch = prevFetch;
    }
  });

  test('50 MiB object ceiling is aligned across Vibe contracts, StoryService, and StorageService, with zero Firebase fallback', async () => {
    const { VIBE_LIMITS } = await import('../config/vibeContracts.js');
    expect(VIBE_LIMITS.VIDEO_MAX_BYTES).toBe(50 * 1024 * 1024);

    const storySrc = fs.readFileSync(path.join(ROOT, 'src/services/storyService.js'), 'utf8');
    expect(storySrc).toContain('MAX_VIDEO_SIZE_MB: 50');

    const storageSrc = fs.readFileSync(path.join(ROOT, 'src/services/storageService.js'), 'utf8');
    expect(storageSrc).toContain('MAX_FILE_SIZE: 50 * 1024 * 1024');
    expect(storageSrc).not.toContain('uploadToFirebaseFallback');
    expect(storageSrc).not.toContain('isSupabaseUnconfiguredError');
    expect(storageSrc).not.toContain('mapPathForFirebaseFallback');

    const { getStorageService } = await import('../services/storageService.js');
    const secSvc = getStorageService().securityService;
    const categoryTypes = secSvc.getAllowedFileTypes(['IMAGES', 'VIDEO', 'AUDIO', 'DOCUMENTS', 'ARCHIVES']);
    expect(categoryTypes).toContain('image/jpeg');
    expect(categoryTypes).toContain('video/mp4');
    expect(categoryTypes).toContain('application/pdf');

    const explicitMimeTypes = secSvc.getAllowedFileTypes(['image/png', 'application/pdf']);
    expect(explicitMimeTypes).toEqual(['image/png', 'application/pdf']);
  });
});

describe('5. Cache Isolation & Cross-Region Discovery Hydration', () => {
  test('sweepStaleWarmCaches evicts departing account admin and user warm caches while preserving active user', async () => {
    const {
      LOCAL_ADMIN_WARM_PREFIX,
      LOCAL_FEED_WARM_PREFIX,
      sweepStaleWarmCaches,
    } = await import('../utils/localContentCache.js');

    const store = new Map();
    const mockStorage = {
      get length() {
        return store.size;
      },
      key(i) {
        return Array.from(store.keys())[i] || null;
      },
      getItem(k) {
        return store.has(k) ? store.get(k) : null;
      },
      setItem(k, v) {
        store.set(k, String(v));
      },
      removeItem(k) {
        store.delete(k);
      },
    };

    const envelope = JSON.stringify({ ts: Date.now(), data: { ok: true } });
    mockStorage.setItem(`${LOCAL_ADMIN_WARM_PREFIX}userA`, envelope);
    mockStorage.setItem(`${LOCAL_ADMIN_WARM_PREFIX}userB`, envelope);
    mockStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}userA_home`, envelope);
    mockStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}userB_home`, envelope);

    const prevDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    try {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: mockStorage,
      });
      sweepStaleWarmCaches({ currentUid: 'userB' });
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(window, 'localStorage', prevDescriptor);
      }
    }

    expect(mockStorage.getItem(`${LOCAL_ADMIN_WARM_PREFIX}userA`)).toBeNull();
    expect(mockStorage.getItem(`${LOCAL_FEED_WARM_PREFIX}userA_home`)).toBeNull();
    expect(mockStorage.getItem(`${LOCAL_ADMIN_WARM_PREFIX}userB`)).not.toBeNull();
    expect(mockStorage.getItem(`${LOCAL_FEED_WARM_PREFIX}userB_home`)).not.toBeNull();
  });

  test('searchService hydrates profile_info/details before matching so cross-region users match by city/country', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/services/searchService.js'), 'utf8');
    const idxHydrateFn = src.indexOf('const hydrateMissingProfileInfo');
    const idxPreCountHydrate = src.indexOf('await hydrateMissingProfileInfo(Array.from(docMap.values()));', idxHydrateFn);
    const idxScan = src.indexOf('scan = await scanDirectoryPage(', idxHydrateFn);
    expect(idxPreCountHydrate).toBeGreaterThan(-1);
    expect(idxScan).toBeGreaterThan(idxPreCountHydrate);

    const userSvcSrc = fs.readFileSync(path.join(ROOT, 'src/services/userService.js'), 'utf8');
    expect(userSvcSrc).toContain('t.length >= 2');
  });
});

describe('6. Edge Functions, WebSocket Auth, Verification & Admin Observability', () => {
  test('Supabase Edge Functions enforce origin CORS, Firestore restriction checks, and lifecycle sweeps', () => {
    const sharedAuth = fs.readFileSync(
      path.join(ROOT, 'supabase/functions/_shared/firebaseAuth.ts'),
      'utf8'
    );
    expect(sharedAuth).toContain('buildCorsHeaders');
    expect(sharedAuth).not.toContain("'Access-Control-Allow-Origin': '*'");

    const mediaLifecycle = fs.readFileSync(
      path.join(ROOT, 'supabase/functions/media-lifecycle/index.ts'),
      'utf8'
    );
    expect(mediaLifecycle).toContain('checkFirestoreAccountRestricted');
    expect(mediaLifecycle).toContain('cleanup_expired_temp');

    const outboxWorker = fs.readFileSync(
      path.join(ROOT, 'supabase/functions/outbox-worker/index.ts'),
      'utf8'
    );
    expect(outboxWorker).toContain("'temp.expired.cleanup'");
    expect(outboxWorker).toContain("'vibe.expired.cleanup'");
    expect(outboxWorker).toContain("'account.delete'");
    expect(outboxWorker).toContain('push_device_tokens');
  });

  test('server.ts exposes configValidation health and rejects deleted accounts in WebSocket auth', () => {
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
    expect(serverSrc).toContain('validateServerConfig');
    expect(serverSrc).toContain('configValidation');
    expect(serverSrc).toContain("accountStatus === 'deleted'");
    expect(serverSrc).toContain('displayName: authz.displayName');
  });

  test('verification document upload, admin private preview, and health diagnostics are wired end-to-end', () => {
    const modalSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/profile/ProfileVerificationModal.jsx'),
      'utf8'
    );
    expect(modalSrc).toContain('uploadVerificationDocument');
    expect(modalSrc).toContain('rollbackUpload');

    const adminVerifSrc = fs.readFileSync(
      path.join(ROOT, 'src/screens/Admin/AdminVerificationScreen.jsx'),
      'utf8'
    );
    expect(adminVerifSrc).toContain('resolveMediaUrl');

    const adminModSrc = fs.readFileSync(
      path.join(ROOT, 'src/screens/Admin/AdminModerationQueueScreen.jsx'),
      'utf8'
    );
    expect(adminModSrc).toContain('resolveMediaUrl');

    const healthSrc = fs.readFileSync(
      path.join(ROOT, 'src/screens/Admin/AdminSystemHealthScreen.jsx'),
      'utf8'
    );
    expect(healthSrc).toContain('storageService.checkHealth()');
  });
});

describe('7. Honest Upload Progress & Image Pipeline Performance', () => {
  test('CreateImage eliminates synthetic fallback timeout progress and probes dropped files with magic normalization', () => {
    const createImageSrc = fs.readFileSync(
      path.join(ROOT, 'src/screens/CreatePost/CreateImage.jsx'),
      'utf8'
    );
    expect(createImageSrc).not.toContain('fallbackTimeout');
    expect(createImageSrc).not.toContain('Math.min(95, Math.max(6');
    expect(createImageSrc).toContain('normalizeImageFileWithMagic');
    expect(createImageSrc).toContain('isSupportedImageFileAsync');
  });

  test('uploadComposerMedia emits live intermediate batch progress and uploads image + thumbnail concurrently', async () => {
    const { uploadComposerMedia } = await import('../screens/CreatePost/postMediaPipeline.js');
    const batchUpdates = [];
    const itemUpdates = [];
    const fakeService = {
      async uploadFileWithProgress(file, storagePath, opts = {}) {
        opts.onProgress?.({ progress: 25, bytesTransferred: 25, totalBytes: 100, phase: 'uploading' });
        await new Promise((r) => setTimeout(r, 5));
        opts.onProgress?.({ progress: 70, bytesTransferred: 70, totalBytes: 100, phase: 'uploading' });
        await new Promise((r) => setTimeout(r, 5));
        opts.onProgress?.({ progress: 100, bytesTransferred: 100, totalBytes: 100, phase: 'completed' });
        return {
          downloadURL: `https://example.supabase.co/storage/v1/object/public/posts/u1/${file.name}`,
          path: storagePath,
          size: file.size || 100,
        };
      },
    };

    const items = [
      {
        id: 'img_1',
        type: 'image',
        name: 'a.jpg',
        file: new Blob(['aaa'], { type: 'image/jpeg' }),
        thumbnail: 'https://example.supabase.co/storage/v1/object/public/posts/u1/t_a.jpg',
      },
      {
        id: 'img_2',
        type: 'image',
        name: 'b.jpg',
        file: new Blob(['bbb'], { type: 'image/jpeg' }),
        thumbnail: 'https://example.supabase.co/storage/v1/object/public/posts/u1/t_b.jpg',
      },
    ];

    const out = await uploadComposerMedia(items, {
      uid: 'u1',
      storageService: fakeService,
      onItemProgress: (id, pct) => itemUpdates.push({ id, pct }),
      onBatchProgress: (pct) => batchUpdates.push(pct),
    });

    expect(out).toHaveLength(2);
    expect(batchUpdates.some((pct) => pct > 0 && pct < 100)).toBe(true);
    expect(batchUpdates[batchUpdates.length - 1]).toBe(100);
    expect(itemUpdates.some((u) => u.pct === 25 || u.pct === 70)).toBe(true);
  });

  test('uploadComposerMedia skips secondary thumbnail upload for CreateImage pre-uploaded images without custom thumbnails', async () => {
    const { uploadComposerMedia } = await import('../screens/CreatePost/postMediaPipeline.js');
    let uploadCalls = 0;
    const fakeService = {
      async uploadFileWithProgress() {
        uploadCalls += 1;
        return {
          downloadURL: 'https://example.supabase.co/storage/v1/object/public/posts/u1/unexpected.jpg',
          path: 'posts/u1/unexpected.jpg',
          size: 50,
        };
      },
    };

    const out = await uploadComposerMedia(
      [
        {
          id: 'img_pre',
          type: 'image',
          name: 'photo.jpg',
          url: 'https://example.supabase.co/storage/v1/object/public/posts/u1/photo.jpg',
          storagePath: 'posts/u1/photo.jpg',
          width: 1200,
          height: 900,
        },
      ],
      {
        uid: 'u1',
        storageService: fakeService,
      }
    );

    expect(uploadCalls).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0].url).toBe('https://example.supabase.co/storage/v1/object/public/posts/u1/photo.jpg');
    expect(out[0].thumbnail).toBe('https://example.supabase.co/storage/v1/object/public/posts/u1/photo.jpg');
  });

  test('CreateImage dispatches media before async dimension probing, uses pendingUploadTrigger, and handles _blob fallback', () => {
    const createImageSrc = fs.readFileSync(
      path.join(ROOT, 'src/screens/CreatePost/CreateImage.jsx'),
      'utf8'
    );
    expect(createImageSrc).toContain("allowedTypes: 'IMAGES'");
    expect(createImageSrc).toContain('pendingUploadTrigger');
    expect(createImageSrc).toContain('probeDimensionsInBackground');
    expect(createImageSrc).toContain('_blob');

    const idxDispatch = createImageSrc.indexOf("dispatch({ type: 'ADD_MEDIA_ITEMS'");
    const idxProbeCall = createImageSrc.indexOf('probeDimensionsInBackground(item)', idxDispatch);
    expect(idxDispatch).toBeGreaterThan(-1);
    expect(idxProbeCall).toBeGreaterThan(idxDispatch);
  });

  test('authorizeUploadRequest skips admin lookup for self-scoped posts upload and latches broken Admin Firestore', async () => {
    const { authorizeUploadRequest, createFirestoreReader } = await import('../../server/mediaAuth.mjs');

    const requestedPaths = [];
    const trackingReader = {
      async getDoc(docPath) {
        requestedPaths.push(`getDoc:${docPath}`);
        if (docPath === 'users/u1') return { accountStatus: 'active', isPrivate: false };
        return null;
      },
      async exists(docPath) {
        requestedPaths.push(`exists:${docPath}`);
        return false;
      },
    };

    const result = await authorizeUploadRequest({
      caller: { uid: 'u1', claims: { email_verified: true } },
      bucketHint: 'posts',
      rawPath: 'posts/u1/fast-photo.jpg',
      mimeType: 'image/jpeg',
      fileSize: 2048,
      fsReader: trackingReader,
      storageClient: makeMockStorageClient(),
    });

    expect(result.allowed).toBe(true);
    expect(requestedPaths.some((p) => p.includes('admins/'))).toBe(false);
    expect(result.allowed).toBe(true);
    expect(requestedPaths.some((p) => p.includes('admins/'))).toBe(false);

    await expect(
      authorizeUploadRequest({
        caller: { uid: 'ghost', claims: { email_verified: true } },
        bucketHint: 'posts',
        rawPath: 'posts/ghost/orphan.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1024,
        fsReader: { async getDoc() { return null; }, async exists() { return false; } },
      })
    ).rejects.toMatchObject({ status: 403, code: 'storage/unauthorized' });

    let adminCalls = 0;
    let unavailableCount = 0;
    const brokenAdminFs = {
      doc() {
        return {
          async get() {
            adminCalls += 1;
            const err = new Error('Could not load the default credentials.');
            throw err;
          },
        };
      },
    };
    const prevFetch = global.fetch;
    try {
      global.fetch = async () =>
        new Response(
          JSON.stringify({
            fields: { accountStatus: { stringValue: 'active' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      const reader = createFirestoreReader({
        adminFirestore: brokenAdminFs,
        projectId: 'arvdoul-8057b',
        idToken: 'fake-token',
        onAdminUnavailable: () => {
          unavailableCount += 1;
        },
      });
      await reader.getDoc('users/u1');
      await reader.getDoc('users/u1');
      expect(adminCalls).toBe(1);
      expect(unavailableCount).toBe(1);
    } finally {
      global.fetch = prevFetch;
    }
  });
});

