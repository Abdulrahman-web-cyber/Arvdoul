/**
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';

const read = (relativePath) => fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');

describe('Supabase Hybrid Media Auth, Routes & Client Integration', () => {
  let mediaAuth;
  let mediaRoutes;
  let supabaseStorage;
  let supabaseMediaClient;

  beforeAll(async () => {
    mediaAuth = await import('../../server/mediaAuth.mjs');
    mediaRoutes = await import('../../server/mediaRoutes.mjs');
    supabaseStorage = await import('../../server/supabaseStorage.mjs');
    supabaseMediaClient = await import('../services/supabaseMediaClient.js');
  });

  function makeFakeFsReader(docs = {}) {
    return {
      async getDoc(docPath) {
        return Object.prototype.hasOwnProperty.call(docs, docPath) ? docs[docPath] : null;
      },
      async exists(docPath) {
        return Boolean(Object.prototype.hasOwnProperty.call(docs, docPath) && docs[docPath] !== null);
      },
    };
  }

  function makeMockStorageClient({ existing = new Set() } = {}) {
    return {
      isConfigured: () => true,
      getPublicUrl: (bucket, key) => `https://example.supabase.co/storage/v1/object/public/${bucket}/${key}`,
      objectExists: async (bucket, key) => existing.has(`${bucket}/${key}`),
      getObjectMetadata: async (bucket, key) => ({
        metadata: { size: 1024, mimetype: 'image/jpeg' },
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        path: `${bucket}/${key}`,
      }),
      createSignedUploadUrl: async ({ bucket, objectKey }) => ({
        signedUploadUrl: `https://example.supabase.co/storage/v1/object/upload/sign/${bucket}/${objectKey}?token=up-tok`,
        token: 'up-tok',
        bucket,
        objectKey,
        path: `${bucket}/${objectKey}`,
        isPublic: supabaseStorage.PUBLIC_BUCKETS.has(bucket),
        publicUrl: supabaseStorage.PUBLIC_BUCKETS.has(bucket)
          ? `https://example.supabase.co/storage/v1/object/public/${bucket}/${objectKey}`
          : null,
      }),
      createSignedUrl: async ({ bucket, objectKey, expiresIn = 900 }) => ({
        signedUrl: `https://example.supabase.co/storage/v1/object/sign/${bucket}/${objectKey}?token=dl-tok`,
        expiresIn,
        expiresAt: Date.now() + expiresIn * 1000,
        bucket,
        objectKey,
        path: `${bucket}/${objectKey}`,
      }),
      deleteObject: async (bucket, objectKey) => ({ deleted: true, notFound: false, path: `${bucket}/${objectKey}` }),
      listObjects: async () => [
        { name: 'old_temp.jpg', created_at: '2020-01-01T00:00:00.000Z' },
        { name: 'fresh_temp.jpg', created_at: new Date().toISOString() },
      ],
    };
  }

  function encodeJwtWithExp(expSec) {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url');
    return `${header}.${payload}.sig`;
  }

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

  test('verifies session claims matching storage.rules trust rules', () => {
    expect(mediaAuth.isVerifiedSessionClaims(null)).toBe(false);
    expect(mediaAuth.isVerifiedSessionClaims({ email_verified: false, firebase: { sign_in_provider: 'password' } })).toBe(false);
    expect(mediaAuth.isVerifiedSessionClaims({ email_verified: true, firebase: { sign_in_provider: 'password' } })).toBe(true);
    expect(mediaAuth.isVerifiedSessionClaims({ email_verified: false, firebase: { sign_in_provider: 'google.com' } })).toBe(true);
    expect(mediaAuth.isVerifiedSessionClaims({ phone_number: '+15551234567' })).toBe(true);
  });

  test('verifies Firebase RS256 ID token against X.509 cert', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      aud: 'arvdoul-test',
      iss: 'https://securetoken.google.com/arvdoul-test',
      sub: 'user_abc',
      exp: now + 300,
      iat: now - 10,
      email_verified: true,
    })).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${payload}`);
    const sig = signer.sign(privateKey, 'base64url');
    const token = `${header}.${payload}.${sig}`;

    // Verify manually using Node crypto parity check with invalid cert mocked via fetch
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      headers: { get: () => 'max-age=300' },
      json: async () => ({ 'test-kid': publicKey.export({ type: 'spki', format: 'pem' }) }),
    });
    try {
      const claims = await mediaAuth.verifyFirebaseIdTokenViaGoogleCerts(token, 'arvdoul-test');
      expect(claims?.uid).toBe('user_abc');
      const wrongProject = await mediaAuth.verifyFirebaseIdTokenViaGoogleCerts(token, 'other-project');
      expect(wrongProject).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('decodes Firestore REST document values accurately for Spark-plan fallback', () => {
    const decoded = mediaAuth.decodeFirestoreRestDocument({
      fields: {
        isPrivate: { booleanValue: true },
        participants: { arrayValue: { values: [{ stringValue: 'u1' }, { stringValue: 'u2' }] } },
        nested: { mapValue: { fields: { count: { integerValue: '42' } } } },
      },
    });
    expect(decoded).toEqual({
      isPrivate: true,
      participants: ['u1', 'u2'],
      nested: { count: 42 },
    });
  });

  test('blocks path traversal, encoded traversal, dangerous MIME/extensions, and oversize uploads', () => {
    expect(() => mediaAuth.parseAndValidateMediaPath('avatars/../other/a.jpg')).toThrow(/traversal/i);
    expect(() => mediaAuth.parseAndValidateMediaPath('avatars/%2e%2e/a.jpg')).toThrow(/traversal/i);
    expect(() => mediaAuth.parseAndValidateMediaPath('avatars\\u1\\a.jpg')).toThrow(/invalid/i);
    expect(() => mediaAuth.parseAndValidateMediaPath('avatars/u1//a.jpg')).toThrow(/empty/i);
    expect(() => mediaAuth.parseAndValidateMediaPath('unknown_bucket/u1/a.jpg')).toThrow(/unsupported/i);

    expect(() =>
      mediaAuth.validateUploadConstraints({
        bucket: 'avatars',
        objectKey: 'u1/avatar.svg',
        mimeType: 'image/svg+xml',
        fileSize: 1024,
        fileName: 'avatar.svg',
      })
    ).toThrow(/forbidden/i);

    expect(() =>
      mediaAuth.validateUploadConstraints({
        bucket: 'posts',
        objectKey: 'u1/payload.js',
        mimeType: 'application/javascript',
        fileSize: 100,
        fileName: 'payload.js',
      })
    ).toThrow(/forbidden/i);

    expect(() =>
      mediaAuth.validateUploadConstraints({
        bucket: 'avatars',
        objectKey: 'u1/huge.png',
        mimeType: 'image/png',
        fileSize: 15 * 1024 * 1024,
        fileName: 'huge.png',
      })
    ).toThrow(/exceeds/i);
  });

  test('isolates private profile & non-public post uploads into private Supabase buckets and prevents overwrites', async () => {
    const fsReader = makeFakeFsReader({
      'users/u1': { isPrivate: true },
      'users/u2': { isPrivate: false },
    });
    const storageClient = makeMockStorageClient({ existing: new Set(['post-images/u1/dup.jpg']) });

    const privateRes = await mediaAuth.authorizeUploadRequest({
      caller: { uid: 'u1', claims: { email_verified: true } },
      fsReader,
      storageClient,
      rawPath: 'posts/u1/fresh.jpg',
      mimeType: 'image/jpeg',
      fileSize: 2048,
      visibility: 'public',
    });
    expect(privateRes.targetBucket).toBe('post-images');
    expect(privateRes.isPublic).toBe(false);

    const restrictedVideoRes = await mediaAuth.authorizeUploadRequest({
      caller: { uid: 'u2', claims: { email_verified: true } },
      fsReader,
      storageClient,
      rawPath: 'videos/u2/clip.mp4',
      mimeType: 'video/mp4',
      fileSize: 4096,
      visibility: 'followers',
    });
    expect(restrictedVideoRes.targetBucket).toBe('post-videos');
    expect(restrictedVideoRes.isPublic).toBe(false);

    await expect(
      mediaAuth.authorizeUploadRequest({
        caller: { uid: 'u1', claims: { email_verified: true } },
        fsReader,
        storageClient,
        rawPath: 'posts/u1/dup.jpg',
        mimeType: 'image/jpeg',
        fileSize: 2048,
        replace: false,
      })
    ).rejects.toMatchObject({ status: 409, code: 'storage/object-already-exists' });
  });

  test('enforces ownership, conversation membership, blocks, restricts, and story expiry on read/delete', async () => {
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const pastIso = new Date(Date.now() - 3600_000).toISOString();
    const fsReader = makeFakeFsReader({
      'conversations/c1': { type: 'direct', participants: ['u1', 'u2'] },
      'conversations/c_blocked': { type: 'direct', participants: ['u1', 'u3'] },
      'blocks/u3_u1': { blockerId: 'u3', blockedId: 'u1' },
      'conversations/c1/messages/m1': { senderId: 'u2' },
      'stories/s_followers': { userId: 'u2', visibility: 'followers', expiresAt: futureIso, isDeleted: false },
      'stories/s_expired': { userId: 'u2', visibility: 'public', expiresAt: pastIso, isDeleted: false },
      'follows/u1_u2': { followerId: 'u1', followingId: 'u2' },
    });

    // Conversation attachment: participant u1 allowed on c1, non-participant u9 denied, blocked u1 denied on c_blocked
    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u1', claims: { email_verified: true } }, fsReader, rawPath: 'messages/c1/m1.jpg' })
    ).resolves.toMatchObject({ allowed: true, bucket: 'messages' });

    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u9', claims: { email_verified: true } }, fsReader, rawPath: 'messages/c1/m1.jpg' })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u1', claims: { email_verified: true } }, fsReader, rawPath: 'messages/c_blocked/m2.jpg' })
    ).rejects.toMatchObject({ status: 403 });

    // Only message sender u2 (not u1) can delete u2's message attachment
    await expect(
      mediaAuth.authorizeDeleteRequest({ caller: { uid: 'u1', claims: { email_verified: true } }, fsReader, rawPath: 'messages/c1/m1.jpg' })
    ).rejects.toMatchObject({ status: 403 });

    // Stories: follower u1 allowed on followers story, denied on private and expired stories
    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u1', claims: { email_verified: true } }, fsReader, rawPath: 'stories/u2/audience/s_followers/vibe.jpg' })
    ).resolves.toMatchObject({ allowed: true });

    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u9', claims: { email_verified: true } }, fsReader, rawPath: 'stories/u2/audience/s_followers/vibe.jpg' })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u1', claims: { email_verified: true } }, fsReader, rawPath: 'stories/u2/private/s_priv/vibe.jpg' })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      mediaAuth.authorizeReadRequest({ caller: { uid: 'u1', claims: { email_verified: true } }, fsReader, rawPath: 'stories/u2/audience/s_expired/vibe.jpg' })
    ).rejects.toMatchObject({ status: 403 });
  });

  test('Express /api/media/* and /api/link-preview enforce token verification and SSRF protections', async () => {
    const app = express();
    app.use(express.json());
    const verifyTokenClaims = async (tok) => {
      if (tok === 'valid-u1') return { uid: 'u1', email_verified: true };
      if (tok === 'unverified-u2') return { uid: 'u2', email_verified: false, firebase: { sign_in_provider: 'password' } };
      return null;
    };
    const storageClient = makeMockStorageClient();
    const getAdminFirestore = async () => ({
      doc: (docPath) => ({
        get: async () => ({
          exists: docPath === 'users/u1' || docPath === 'users/u2',
          data: () => ({ accountStatus: 'active' }),
        }),
      }),
      collection: () => ({
        where() { return this; },
        limit() { return this; },
        get: async () => ({ docs: [] }),
      }),
    });
    app.use('/api/media', mediaRoutes.createMediaRouter({ verifyTokenClaims, storageClient, getAdminFirestore }));
    app.post('/api/link-preview', (req, res) => mediaRoutes.handleLinkPreviewRequest(req, res, verifyTokenClaims));

    const noAuth = await requestApp(app, 'POST', '/api/media/upload-url', {
      body: { path: 'avatars/u1/pic.jpg', mimeType: 'image/jpeg', fileSize: 100 },
    });
    expect(noAuth.status).toBe(401);

    const unverified = await requestApp(app, 'POST', '/api/media/upload-url', {
      token: 'unverified-u2',
      body: { path: 'avatars/u2/pic.jpg', mimeType: 'image/jpeg', fileSize: 100 },
    });
    expect(unverified.status).toBe(403);

    const crossUser = await requestApp(app, 'POST', '/api/media/upload-url', {
      token: 'valid-u1',
      body: { path: 'avatars/u2/pic.jpg', mimeType: 'image/jpeg', fileSize: 100 },
    });
    expect(crossUser.status).toBe(403);

    const validUpload = await requestApp(app, 'POST', '/api/media/upload-url', {
      token: 'valid-u1',
      body: { path: 'avatars/u1/pic.jpg', mimeType: 'image/jpeg', fileSize: 1024 },
    });
    expect(validUpload.status).toBe(200);
    expect(validUpload.json.signedUploadUrl).toContain('up-tok');
    expect(validUpload.json.isPublic).toBe(true);

    const batchSigned = await requestApp(app, 'POST', '/api/media/signed-urls', {
      token: 'valid-u1',
      body: { items: [{ path: 'temp/u1/draft.jpg' }, { path: 'temp/u2/secret.jpg' }] },
    });
    expect(batchSigned.status).toBe(200);
    expect(batchSigned.json.results[0].url).toContain('dl-tok');
    expect(batchSigned.json.results[1].url).toBeNull();

    const cleanupRes = await requestApp(app, 'POST', '/api/media/cleanup-temp', {
      token: 'valid-u1',
      body: { maxAgeMs: 60_000 },
    });
    expect(cleanupRes.status).toBe(200);
    expect(cleanupRes.json.deleted).toEqual(['temp/u1/old_temp.jpg']);

    const ssrfLocal = await requestApp(app, 'POST', '/api/link-preview', {
      token: 'valid-u1',
      body: { url: 'http://127.0.0.1:8080/admin' },
    });
    expect(ssrfLocal.status).toBe(403);

    const ssrfMetadata = await requestApp(app, 'POST', '/api/link-preview', {
      token: 'valid-u1',
      body: { url: 'http://169.254.169.254/latest/meta-data/' },
    });
    expect(ssrfMetadata.status).toBe(403);
  });

  test('client supabaseMediaClient detects expiring JWTs, skips legacy Firebase URLs, and isolates offline queues per owner', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const expiringUrl = `https://pnwyyaqgmghlwkyxrgsu.supabase.co/storage/v1/object/sign/stories/u1/a.jpg?token=${encodeJwtWithExp(nowSec + 30)}`;
    const freshUrl = `https://pnwyyaqgmghlwkyxrgsu.supabase.co/storage/v1/object/sign/stories/u1/a.jpg?token=${encodeJwtWithExp(nowSec + 1800)}`;

    expect(supabaseMediaClient.isSignedUrlExpiringSoon(expiringUrl)).toBe(true);
    expect(supabaseMediaClient.isSignedUrlExpiringSoon(freshUrl)).toBe(false);

    const legacyFirebase = 'https://firebasestorage.googleapis.com/v0/b/arvdoul-8057b/o/avatars%2Fu1?alt=media';
    expect(supabaseMediaClient.extractSupabaseStoragePath(legacyFirebase)).toBeNull();
    await expect(supabaseMediaClient.resolveMediaUrl(legacyFirebase)).resolves.toBe(legacyFirebase);

    // Owner-scoped offline queue isolation & purge
    await supabaseMediaClient.enqueueOfflineMediaUpload({
      file: new Blob(['hello'], { type: 'image/jpeg' }),
      path: 'posts/u1/offline1.jpg',
      ownerUid: 'u1',
    });
    await supabaseMediaClient.enqueueOfflineMediaUpload({
      file: new Blob(['world'], { type: 'image/jpeg' }),
      path: 'posts/u2/offline2.jpg',
      ownerUid: 'u2',
    });

    await supabaseMediaClient.purgeOfflineMediaQueueForOwner('u1');
    const flushU1 = await supabaseMediaClient.flushOfflineMediaQueue('u1');
    expect(flushU1.processed).toBe(0);
    await supabaseMediaClient.purgeOfflineMediaQueueForOwner('u2');
  });

  test('POST /api/media/confirm resolves private signed URL in one roundtrip and uploadMediaToSupabase keeps progress < 100 until confirm finishes', async () => {
    const app = express();
    app.use(express.json());
    const verifyTokenClaims = async (tok) => (tok === 'valid-u1' ? { uid: 'u1', email_verified: true } : null);
    const storageClient = makeMockStorageClient({ existing: new Set(['stories/u1/vibe.jpg']) });
    const calledRoutes = [];
    app.use((req, _res, next) => {
      calledRoutes.push(`${req.method} ${req.path}`);
      next();
    });
    app.use('/api/media', mediaRoutes.createMediaRouter({ verifyTokenClaims, storageClient }));
    app.put('/mock-signed-put', (_req, res) => res.status(200).send('ok'));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    try {
      const confirmRes = await fetch(`${baseUrl}/api/media/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-u1',
        },
        body: JSON.stringify({
          path: 'stories/u1/vibe.jpg',
          mimeType: 'image/jpeg',
          fileSize: 64,
          returnSignedUrl: true,
        }),
      });
      const confirmJson = await confirmRes.json();
      expect(confirmRes.status).toBe(200);
      expect(confirmJson.isPublic).toBe(false);
      expect(confirmJson.signedUrl).toContain('dl-tok');
      expect(confirmJson.url).toBe(confirmJson.signedUrl);

      calledRoutes.length = 0;
      const progressEvents = [];
      let confirmObserved = false;

      globalThis.window = {
        _arvdoul_auth: {
          currentUser: { uid: 'u1', getIdToken: async () => 'valid-u1' },
        },
      };
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.startsWith('/api/media/')) {
          if (u === '/api/media/upload-url') {
            return {
              ok: true,
              status: 200,
              headers: { get: () => 'application/json' },
              text: async () =>
                JSON.stringify({
                  success: true,
                  signedUploadUrl: `${baseUrl}/mock-signed-put`,
                  bucket: 'stories',
                  objectKey: 'u1/vibe.jpg',
                  path: 'stories/u1/vibe.jpg',
                  isPublic: false,
                  publicUrl: null,
                }),
            };
          }
          if (u === '/api/media/confirm') {
            // Confirm that progress has NOT jumped to 100 before /confirm returns
            expect(progressEvents.every((e) => e.progress < 100 && e.state !== 'success')).toBe(true);
            confirmObserved = true;
            return {
              ok: true,
              status: 200,
              headers: { get: () => 'application/json' },
              text: async () =>
                JSON.stringify({
                  success: true,
                  path: 'stories/u1/vibe.jpg',
                  isPublic: false,
                  signedUrl: 'https://example.supabase.co/storage/v1/object/sign/stories/u1/vibe.jpg?token=one-trip',
                  url: 'https://example.supabase.co/storage/v1/object/sign/stories/u1/vibe.jpg?token=one-trip',
                  expiresAt: Date.now() + 900_000,
                }),
            };
          }
        }
        return prevFetch(url, init);
      };

      const fakeFile = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])], { type: 'image/jpeg' });
      const uploadRes = await supabaseMediaClient.uploadMediaToSupabase(fakeFile, 'stories/u1/vibe.jpg', {
        maxRetries: 1,
        onProgress: (snap) => progressEvents.push(snap),
      });

      expect(confirmObserved).toBe(true);
      expect(uploadRes.downloadURL).toContain('token=one-trip');
      // Only 1 confirm call resolved the private signed URL; zero extra /api/media/signed-url calls
      expect(progressEvents.map((e) => e.phase)).toEqual(['authorizing', 'confirming', 'completed']);
      expect(progressEvents.map((e) => e.progress)).toEqual([4, 93, 100]);
      expect(progressEvents[progressEvents.length - 1].state).toBe('success');
      for (let i = 1; i < progressEvents.length; i += 1) {
        expect(progressEvents[i].progress).toBeGreaterThanOrEqual(progressEvents[i - 1].progress);
      }
    } finally {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('Supabase secret key is never embedded in client, server source, Edge Functions, or .env.example', () => {
    const root = process.cwd();
    const targets = [
      path.join(root, '.env.example'),
      path.join(root, 'server.ts'),
      path.join(root, 'server/mediaAuth.mjs'),
      path.join(root, 'server/mediaRoutes.mjs'),
      path.join(root, 'server/supabaseStorage.mjs'),
      path.join(root, 'src/services/supabaseMediaClient.js'),
      path.join(root, 'src/services/storageService.js'),
      path.join(root, 'supabase/functions/media-gateway/index.ts'),
      path.join(root, 'supabase/functions/media-lifecycle/index.ts'),
      path.join(root, 'supabase/functions/outbox-worker/index.ts'),
      path.join(root, 'supabase/functions/_shared/firebaseAuth.ts'),
    ];
    for (const file of targets) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/sb_secret_[A-Za-z0-9_-]{8,}/);
      expect(content).not.toContain('VITE_SUPABASE_SECRET_KEY');
    }
  });

  test('direct media gateway requests include Firebase App Check attestation', () => {
    const source = read('src/services/supabaseMediaClient.js');
    expect(source).toContain('getFirebaseAppCheckToken');
    expect(source).toContain("headers['X-Firebase-AppCheck']");
  });

  test('buildMediaEndpoint strips /api/media prefix when targeting Supabase Edge media-gateway', () => {
    expect(
      supabaseMediaClient.buildMediaEndpoint('/api/media/upload-url', 'https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/media-gateway')
    ).toBe('https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/media-gateway/upload-url');
    expect(
      supabaseMediaClient.buildMediaEndpoint('/api/media/metadata?path=avatars%2Fu1%2Fa.jpg', 'https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/media-gateway')
    ).toBe('https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/media-gateway/metadata?path=avatars%2Fu1%2Fa.jpg');
    expect(
      supabaseMediaClient.buildMediaEndpoint('/api/media/upload-url', 'https://gateway.arvdoul.com')
    ).toBe('https://gateway.arvdoul.com/api/media/upload-url');
    expect(
      supabaseMediaClient.buildMediaEndpoint('/api/media/upload-url', '')
    ).toBe('/api/media/upload-url');
  });

  test('media-gateway Edge Function enforces Firebase token verification, traversal/SVG guards, and all media endpoints', () => {
    const gwSrc = fs.readFileSync(path.join(process.cwd(), 'supabase/functions/media-gateway/index.ts'), 'utf8');
    expect(gwSrc).toContain('verifyFirebaseIdToken');
    expect(gwSrc).toContain('isVerifiedSessionClaims');
    expect(gwSrc).toContain('DANGEROUS_MIMES');
    expect(gwSrc).toContain('DANGEROUS_EXTENSIONS');
    expect(gwSrc).toContain('resolvePrivateBucketRoute');
    for (const route of ['/health', '/upload-url', '/confirm', '/signed-url', '/signed-urls', '/metadata', '/list', '/object', '/batch-delete', '/cleanup-temp']) {
      expect(gwSrc).toContain(`'${route}'`);
    }
    const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
    expect(serverSrc).toContain('Access-Control-Allow-Origin');
    expect(serverSrc).toContain('arvdoul-8057b.web.app');
  });
});
