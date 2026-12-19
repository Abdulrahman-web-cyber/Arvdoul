import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { createFirestoreReader, verifyFirebaseIdTokenViaGoogleCerts } from './server/mediaAuth.mjs';
import { createMediaRouter, handleLinkPreviewRequest } from './server/mediaRoutes.mjs';
import { createSupabaseStorageClient, getSupabaseConfig } from './server/supabaseStorage.mjs';
import { validateServerConfig } from './server/configValidator.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Load gitignored .env* files in Vite-standard precedence without overwriting explicit process.env vars
const __envMode = IS_PROD ? 'production' : 'development';
for (const envName of [`.env.${__envMode}.local`, '.env.local', `.env.${__envMode}`, '.env']) {
  try {
    const envPath = path.resolve(__dirname, envName);
    if (!fs.existsSync(envPath)) continue;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable local env files
  }
}

function resolveFirebaseProjectId(): string | undefined {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // Fall back to environment variables
  }
  return (
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT ||
    process.env.FIREBASE_PROJECT_ID ||
    undefined
  );
}

function resolveFirestoreDatabaseId(): string {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (typeof parsed?.firestoreDatabaseId === 'string' && parsed.firestoreDatabaseId.trim()) {
        return parsed.firestoreDatabaseId.trim();
      }
    }
  } catch {
    // Fall back to default
  }
  return process.env.FIREBASE_DATABASE_ID || '(default)';
}

type AdminServices = {
  auth: import('firebase-admin/auth').Auth;
  firestore: import('firebase-admin/firestore').Firestore;
};

let cachedAdminServices: AdminServices | null | undefined;
let adminFirestoreUnavailable = false;
let adminAuthUnavailable = false;

async function getAdminServices(): Promise<AdminServices | null> {
  if (cachedAdminServices === undefined) {
    try {
      const [{ getApps, initializeApp }, { getAuth }, { getFirestore }] = await Promise.all([
        import('firebase-admin/app'),
        import('firebase-admin/auth'),
        import('firebase-admin/firestore'),
      ]);
      const projectId = resolveFirebaseProjectId();
      if (!getApps().length) {
        initializeApp(projectId ? { projectId } : undefined);
      }
      cachedAdminServices = {
        auth: getAuth(),
        firestore: getFirestore(),
      };
    } catch {
      cachedAdminServices = null;
    }
  }
  return cachedAdminServices;
}

function createServerFirestoreReader(callerIdToken?: string, services?: AdminServices | null) {
  return createFirestoreReader({
    adminFirestore: adminFirestoreUnavailable ? null : services?.firestore || null,
    callerIdToken: callerIdToken || '',
    projectId: resolveFirebaseProjectId() || '',
    databaseId: resolveFirestoreDatabaseId(),
    onAdminUnavailable: () => {
      adminFirestoreUnavailable = true;
    },
  });
}

async function verifyFirebaseIdTokenClaims(token: string): Promise<Record<string, unknown> | null> {
  if (!token) return null;
  const projectId = resolveFirebaseProjectId();
  const services = adminAuthUnavailable ? null : await getAdminServices();
  if (services) {
    try {
      const decoded = await services.auth.verifyIdToken(token);
      if (decoded?.uid) return decoded as unknown as Record<string, unknown>;
    } catch (err) {
      const code = String((err as { code?: string })?.code || '').toLowerCase();
      if (
        code.startsWith('auth/') &&
        code !== 'auth/internal-error' &&
        !code.includes('network') &&
        !code.includes('credential')
      ) {
        return null;
      }
      adminAuthUnavailable = true;
    }
  }
  if (!projectId) return null;
  return verifyFirebaseIdTokenViaGoogleCerts(token, projectId);
}

async function verifyFirebaseIdToken(token: string): Promise<string | null> {
  const claims = await verifyFirebaseIdTokenClaims(token);
  return typeof claims?.uid === 'string' ? claims.uid : null;
}

const aiRateWindows = new Map<string, { count: number; resetAt: number }>();
const AI_RATE_LIMIT_MAX = 30;
const AI_RATE_LIMIT_WINDOW_MS = 60_000;

function checkAiRateLimit(uid: string): boolean {
  const now = Date.now();
  if (aiRateWindows.size > 5000) {
    for (const [k, v] of aiRateWindows.entries()) {
      if (now > v.resetAt) aiRateWindows.delete(k);
    }
  }
  const entry = aiRateWindows.get(uid);
  if (!entry || now > entry.resetAt) {
    aiRateWindows.set(uid, { count: 1, resetAt: now + AI_RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= AI_RATE_LIMIT_MAX) return false;
  entry.count += 1;
  return true;
}

async function requireAuthenticatedUser(req: Request, res: Response): Promise<string | null> {
  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Authentication required (missing Bearer ID token).', code: 'unauthenticated' });
    return null;
  }
  const uid = await verifyFirebaseIdToken(token);
  if (!uid) {
    res.status(401).json({ error: 'Invalid or expired Firebase ID token.', code: 'unauthenticated' });
    return null;
  }
  if (!checkAiRateLimit(uid)) {
    res.status(429).json({ error: 'AI rate limit exceeded. Please try again in a minute.', code: 'resource-exhausted' });
    return null;
  }
  return uid;
}

// Lazy shared Gemini client (never exposed to browser, User-Agent header set per telemetry spec)
let aiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

function parseGeminiError(err: unknown, fallbackMessage: string): { status: number; message: string; retryable: boolean } {
  const raw = err instanceof Error ? err.message : fallbackMessage;
  let status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 502;
  let message = raw || fallbackMessage;

  // @google/genai ApiError often serializes JSON into err.message
  if (message.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(message);
      const inner = parsed?.error || parsed;
      if (typeof inner?.code === 'number') status = inner.code;
      if (typeof inner?.message === 'string' && inner.message.trim()) {
        message = inner.message.trim();
      }
    } catch {
      // Keep original message if not valid JSON
    }
  }

  if (
    (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
    /operation was aborted|timed out/i.test(message)
  ) {
    status = 504;
    message = 'AI request timed out while waiting for Gemini.';
  }

  const retryable = status === 429 || status === 503 || status === 504 || /UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|timeout/i.test(message);
  const httpStatus = status >= 400 && status < 600 ? status : 502;
  return { status: httpStatus, message, retryable };
}

async function withGeminiRetry<T>(fn: (abortSignal: AbortSignal) => Promise<T>, maxRetries = 1): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(AbortSignal.timeout(15000));
    } catch (err) {
      lastErr = err;
      const { retryable } = parseGeminiError(err, 'Gemini request failed');
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 450 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

// Track live WebSocket media & signaling rooms
interface PeerEntry {
  peerId: string;
  userId: string;
  displayName: string;
  role: string;
  ws: WebSocket;
}

const rooms = new Map<string, Map<string, PeerEntry>>();

function broadcastToRoom(
  roomId: string,
  payload: unknown,
  excludePeerId?: string,
): void {
  const room = rooms.get(roomId);
  if (!room) return;
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const [peerId, peer] of room.entries()) {
    if (peerId === excludePeerId) continue;
    if (peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(serialized);
    }
  }
}

function getRoomRoster(roomId: string) {
  const room = rooms.get(roomId);
  if (!room) return [];
  return Array.from(room.values()).map((p) => ({
    peerId: p.peerId,
    userId: p.userId,
    displayName: p.displayName,
    role: p.role,
  }));
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  const defaultAllowedOrigins = new Set([
    'https://arvdoul-8057b.web.app',
    'https://arvdoul-8057b.firebaseapp.com',
    'https://arvdoul.com',
    'https://www.arvdoul.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'capacitor://localhost',
    'ionic://localhost',
  ]);
  for (const extra of String(process.env.ALLOWED_ORIGINS || '').split(',')) {
    const clean = extra.trim().replace(/\/+$/, '');
    if (clean) defaultAllowedOrigins.add(clean);
  }
  const isAllowedOrigin = (originHeader: string): boolean => {
    const normalized = String(originHeader || '').trim().replace(/\/+$/, '');
    if (!normalized) return false;
    if (defaultAllowedOrigins.has(normalized)) return true;
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      if (parsed.protocol === 'https:') {
        if (
          host === 'arvdoul.com' ||
          host.endsWith('.arvdoul.com') ||
          host === 'arvdoul-8057b.web.app' ||
          /^arvdoul-8057b--[a-z0-9-]+\.web\.app$/.test(host) ||
          /^ais-(?:dev|pre)-ewysuhfqac5junoz7v4opx-148964734599\.europe-west2\.run\.app$/.test(host)
        ) {
          return true;
        }
      }
      if (parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  app.use('/api', (req: Request, res: Response, next) => {
    const origin = String(req.headers.origin || '');
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // -------------------------------------------------------------------------
  // Health & runtime status
  // -------------------------------------------------------------------------
  app.get('/api/health', (_req: Request, res: Response) => {
    const supabaseCfg = getSupabaseConfig();
    const configValidation = validateServerConfig({ cwd: process.cwd() });
    const isProd = process.env.NODE_ENV === 'production';
    const outboxSecretConfigured = Boolean(
      process.env.OUTBOX_CRON_SECRET &&
      process.env.OUTBOX_CRON_SECRET.trim() &&
      process.env.OUTBOX_CRON_SECRET !== process.env.SUPABASE_SECRET_KEY &&
      process.env.OUTBOX_CRON_SECRET !== process.env.SUPABASE_SERVICE_ROLE_KEY
    );
    const healthy = configValidation.ok && (!isProd || supabaseCfg.configured);
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      components: {
        process: 'ok',
        config: configValidation.ok ? 'ok' : 'error',
        supabaseMedia: supabaseCfg.configured ? 'configured' : 'unconfigured',
        ai: process.env.GEMINI_API_KEY ? 'configured' : 'unconfigured',
        outboxCronSecret: outboxSecretConfigured ? 'configured' : 'unconfigured',
      },
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      supabaseMediaConfigured: supabaseCfg.configured,
      configValidation,
      wsRooms: rooms.size,
      timestamp: new Date().toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // Gemini Text / Co-Pilot endpoint (gemini-4-hydrogen)
  // Compatible with both structured studio requests and aiStudioService._callOpenAI
  // -------------------------------------------------------------------------
  app.post('/api/ai/generate', async (req: Request, res: Response) => {
    const uid = await requireAuthenticatedUser(req, res);
    if (!uid) return;
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini server API key is not configured.',
        code: 'ai_unconfigured',
      });
      return;
    }

    const body = req.body || {};
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 6000) : '';
    const systemPrompt =
      typeof body.systemPrompt === 'string'
        ? body.systemPrompt.trim().slice(0, 2500)
        : 'You are an expert creator co-pilot inside Arvdoul. Return crisp, high-signal, practical output without fluff.';
    const jsonMode = body.responseMimeType === 'application/json';

    if (!prompt) {
      res.status(400).json({ error: 'prompt is required' });
      return;
    }

    try {
      const thinkingLevel =
        body.modelTier === 'fast' ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM;
      const response = await withGeminiRetry((abortSignal) =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: prompt,
          config: {
            abortSignal,
            systemInstruction: systemPrompt,
            thinkingConfig: { thinkingLevel },
            ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      );

      const content = response.text || '';
      if (!content) {
        res.status(502).json({ error: 'Model returned empty content' });
        return;
      }

      const promptTokens = response.usageMetadata?.promptTokenCount ?? 0;
      const completionTokens = response.usageMetadata?.candidatesTokenCount ?? 0;

      res.json({
        content,
        model: 'gemini-4-hydrogen',
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
          cost: 0,
        },
        serverVerified: true,
      });
    } catch (err: unknown) {
      const parsed = parseGeminiError(err, 'Gemini request failed');
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini Audio Transcription endpoint (gemini-3.5-transcribe)
  // -------------------------------------------------------------------------
  app.post('/api/ai/transcribe', async (req: Request, res: Response) => {
    const uid = await requireAuthenticatedUser(req, res);
    if (!uid) return;
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({ error: 'Gemini server API key is not configured.' });
      return;
    }

    const { audioBase64, mimeType = 'audio/webm', instruction } = req.body || {};
    if (typeof audioBase64 !== 'string' || audioBase64.length < 16) {
      res.status(400).json({ error: 'Valid base64 audio payload is required' });
      return;
    }

    try {
      const promptText =
        typeof instruction === 'string' && instruction.trim()
          ? instruction.trim().slice(0, 500)
          : 'Transcribe this audio accurately and break it into short timed caption lines (one sentence or phrase per line). Return plain text lines.';

      const response = await withGeminiRetry((abortSignal) =>
        ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: String(mimeType),
                  data: audioBase64,
                },
              },
              { text: promptText },
            ],
          },
          config: { abortSignal },
        }),
      );

      const transcript = (response.text || '').trim();
      const lines = transcript
        .split(/\r?\n+/)
        .map((line) => line.trim())
        .filter(Boolean);

      const segments = lines.map((line, index) => ({
        startSec: index * 3,
        endSec: (index + 1) * 3,
        text: line,
      }));

      res.json({
        text: transcript,
        transcript,
        lines,
        segments,
        model: 'gemini-3.5-transcribe',
      });
    } catch (err: unknown) {
      const parsed = parseGeminiError(err, 'Audio transcription failed');
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini TTS Voiceover endpoint (gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts)
  // -------------------------------------------------------------------------
  app.post('/api/ai/tts', async (req: Request, res: Response) => {
    const uid = await requireAuthenticatedUser(req, res);
    if (!uid) return;
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({ error: 'Gemini server API key is not configured.' });
      return;
    }

    const {
      text,
      voiceName = 'Kore',
      style = 'Clear, engaging creator voiceover',
      multiSpeaker = false,
      dialogue,
    } = req.body || {};

    try {
      let response;
      if (multiSpeaker && Array.isArray(dialogue) && dialogue.length === 2) {
        const [first, second] = dialogue;
        response = await withGeminiRetry((abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-3.8-flash-tts',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: String(first.text || '').slice(0, 1200),
                    speechMetadata: {
                      speaker: String(first.speaker || 'Host'),
                      style: String(first.style || 'Enthusiastic studio host'),
                    },
                  },
                  {
                    text: String(second.text || '').slice(0, 1200),
                    speechMetadata: {
                      speaker: String(second.speaker || 'Guest'),
                      style: String(second.style || 'Thoughtful co-host'),
                    },
                  },
                ],
              },
            ],
            config: {
              abortSignal,
              responseModalities: ['AUDIO'],
              speechConfig: {
                multiSpeakerVoiceConfig: {
                  speakerVoiceConfigs: [
                    {
                      speaker: String(first.speaker || 'Host'),
                      voiceConfig: { prebuiltVoiceConfig: { voiceName: String(first.voice || 'Puck') } },
                    },
                    {
                      speaker: String(second.speaker || 'Guest'),
                      voiceConfig: { prebuiltVoiceConfig: { voiceName: String(second.voice || 'Kore') } },
                    },
                  ],
                },
              },
            },
          }),
        );
      } else {
        const cleanText = typeof text === 'string' ? text.trim().slice(0, 2000) : '';
        if (!cleanText) {
          res.status(400).json({ error: 'text is required for speech generation' });
          return;
        }
        response = await withGeminiRetry((abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: { style: String(style).slice(0, 160) },
                  },
                ],
              },
            ],
            config: {
              abortSignal,
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: String(voiceName) },
                },
              },
            },
          }),
        );
      }

      const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = inline?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'TTS model returned no audio data' });
        return;
      }

      const mimeType = inline?.mimeType || 'audio/wav';
      res.json({
        audioDataUrl: `data:${mimeType};base64,${base64Audio}`,
        audioBase64: base64Audio,
        mimeType,
        model: multiSpeaker ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
      });
    } catch (err: unknown) {
      const parsed = parseGeminiError(err, 'TTS generation failed');
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // -------------------------------------------------------------------------
  // Supabase Hybrid Media Authorization & Spark Fallbacks
  // -------------------------------------------------------------------------
  const supabaseMediaClient = createSupabaseStorageClient();
  app.use(
    '/api/media',
    createMediaRouter({
      verifyTokenClaims: verifyFirebaseIdTokenClaims,
      getAdminFirestore: async () =>
        adminFirestoreUnavailable ? null : (await getAdminServices())?.firestore || null,
      onAdminFirestoreUnavailable: () => {
        adminFirestoreUnavailable = true;
      },
      projectId: resolveFirebaseProjectId() || '',
      databaseId: resolveFirestoreDatabaseId(),
      storageClient: supabaseMediaClient,
    }),
  );

  app.post('/api/link-preview', (req: Request, res: Response) =>
    handleLinkPreviewRequest(req, res, verifyFirebaseIdTokenClaims),
  );

  // -------------------------------------------------------------------------
  // Dev metrics endpoint (Prometheus text exposition) + Vite / static serving
  // -------------------------------------------------------------------------
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // -------------------------------------------------------------------------
  // Real-time WebSocket signaling & media relay on /ws
  // -------------------------------------------------------------------------
  const WS_MAX_PAYLOAD = 64 * 1024;
  const ALLOWED_WS_ROLES = new Set(['broadcaster', 'host', 'cohost', 'speaker', 'listener', 'viewer']);
  const MEDIA_PRODUCER_ROLES = new Set(['broadcaster', 'host', 'cohost', 'speaker']);
  const HOST_MODERATION_ROLES = new Set(['broadcaster', 'host', 'cohost']);
  const HOST_ONLY_EVENTS = new Set(['live-comment-deleted', 'live-pinned-comment', 'stream-media-state']);
  const SELF_MUTABLE_ROLES = new Set(['listener', 'viewer']);
  const ROOM_ID_RE = /^(live|space):[A-Za-z0-9_-]{1,128}$/;
  const MAX_ROOM_PEERS = 250;
  const MAX_ROOMS = 500;
  const relayedCelebrationIds = new Set<string>();

  async function resolveAuthorizedRoomJoin(
    roomId: string,
    uid: string,
    callerIdToken?: string,
  ): Promise<{ ok: true; role: string; kind: 'live' | 'space'; entityId: string; displayName: string } | { ok: false; code: string; message: string; closeCode?: number }> {
    const services = await getAdminServices();
    const projectId = resolveFirebaseProjectId();
    if (!services && (!callerIdToken || !projectId)) {
      return { ok: false, code: 'service-unavailable', message: 'Room verification service unavailable.', closeCode: 1013 };
    }
    const reader = createServerFirestoreReader(callerIdToken, services);
    const [kindRaw, entityId] = roomId.split(':', 2);
    const kind = kindRaw as 'live' | 'space';

    const userData = await reader.getDoc(`users/${uid}`);
    const accountStatus = String(userData?.accountStatus || 'active').toLowerCase();
    if (accountStatus === 'banned' || accountStatus === 'suspended' || accountStatus === 'deleted') {
      return { ok: false, code: 'account-restricted', message: 'Account is suspended, banned, or deleted.', closeCode: 4003 };
    }
    const verifiedDisplayName = String(
      userData?.displayName || userData?.name || userData?.username || 'Participant'
    ).slice(0, 80);

    if (kind === 'live') {
      const stream = await reader.getDoc(`live_streams/${entityId}`);
      if (!stream) {
        return { ok: false, code: 'room-not-found', message: 'Live stream does not exist.' };
      }
      const status = String(stream.status || 'live').toLowerCase();
      if (stream.isDeleted === true || status === 'ended' || status === 'live_ended') {
        return { ok: false, code: 'room-ended', message: 'Live stream has ended.' };
      }
      const hostId = String(stream.userId || stream.ownerId || '');
      if (hostId && hostId !== uid) {
        const [b1, b2] = await Promise.all([
          reader.exists(`blocks/${uid}_${hostId}`),
          reader.exists(`blocks/${hostId}_${uid}`),
        ]);
        if (b1 || b2) {
          return { ok: false, code: 'forbidden', message: 'You cannot join this stream.', closeCode: 4003 };
        }
      }
      const derivedRole = hostId && hostId === uid ? 'broadcaster' : 'viewer';
      return { ok: true, role: derivedRole, kind, entityId, displayName: verifiedDisplayName };
    }

    const space = await reader.getDoc(`spaces/${entityId}`);
    if (!space) {
      return { ok: false, code: 'room-not-found', message: 'Space does not exist.' };
    }
    if (space.isDeleted === true || space.isLive === false) {
      return { ok: false, code: 'room-ended', message: 'Space has ended.' };
    }
    const spaceHostId = String(space.hostId || (space.host as { id?: string } | undefined)?.id || space.userId || '');
    if (spaceHostId && spaceHostId !== uid) {
      const [b1, b2] = await Promise.all([
        reader.exists(`blocks/${uid}_${spaceHostId}`),
        reader.exists(`blocks/${spaceHostId}_${uid}`),
      ]);
      if (b1 || b2) {
        return { ok: false, code: 'forbidden', message: 'You cannot join this space.', closeCode: 4003 };
      }
    }
    const isSpeaker = Array.isArray(space.speakers)
      && space.speakers.some((s: { id?: string } | null) => s?.id === uid);
    const derivedRole = spaceHostId && spaceHostId === uid ? 'host' : isSpeaker ? 'speaker' : 'listener';
    return { ok: true, role: derivedRole, kind, entityId, displayName: verifiedDisplayName };
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });

  server.on('upgrade', (request, socket, head) => {
    const pathname = request.url ? request.url.split('?')[0] : '';
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (ws: WebSocket) => {
    let joinedRoomId: string | null = null;
    let joinedPeerId: string | null = null;
    let verifiedUid: string | null = null;
    let verifiedAuthToken: string | null = null;
    let controlWindowStart = Date.now();
    let controlCount = 0;
    let binaryWindowStart = Date.now();
    let binaryCount = 0;

    const allowControlMessage = () => {
      const now = Date.now();
      if (now - controlWindowStart > 5000) {
        controlWindowStart = now;
        controlCount = 0;
      }
      controlCount += 1;
      return controlCount <= 60;
    };

    const allowBinaryFrame = () => {
      const now = Date.now();
      if (now - binaryWindowStart > 5000) {
        binaryWindowStart = now;
        binaryCount = 0;
      }
      binaryCount += 1;
      return binaryCount <= 160;
    };

    const leaveCurrentRoom = () => {
      if (!joinedRoomId || !joinedPeerId) return;
      const room = rooms.get(joinedRoomId);
      if (room) {
        room.delete(joinedPeerId);
        broadcastToRoom(joinedRoomId, {
          type: 'peer-left',
          roomId: joinedRoomId,
          peerId: joinedPeerId,
          roster: getRoomRoster(joinedRoomId),
        });
        if (room.size === 0) {
          rooms.delete(joinedRoomId);
        }
      }
      joinedRoomId = null;
      joinedPeerId = null;
      verifiedAuthToken = null;
    };

    ws.on('message', async (raw: RawData, isBinary: boolean) => {
      // Binary WebM / audio media chunks relayed only from authorized broadcasters/hosts/speakers
      if (isBinary) {
        if (!joinedRoomId || !joinedPeerId || !allowBinaryFrame()) return;
        const room = rooms.get(joinedRoomId);
        const senderEntry = room?.get(joinedPeerId);
        if (!room || !senderEntry || !MEDIA_PRODUCER_ROLES.has(senderEntry.role)) return;
        for (const [peerId, peer] of room.entries()) {
          if (peerId !== joinedPeerId && peer.ws.readyState === WebSocket.OPEN) {
            peer.ws.send(raw, { binary: true });
          }
        }
        return;
      }

      if (!allowControlMessage()) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', code: 'rate-limited', message: 'Too many signaling messages.' }));
        }
        return;
      }

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const type = String(msg.type || '').slice(0, 60);
      if (type === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
        return;
      }

      if (type === 'join') {
        leaveCurrentRoom();
        const roomId = String(msg.roomId || '').trim().slice(0, 140);
        const peerId =
          String(msg.peerId || '').trim().replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 120) ||
          `peer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        if (!roomId || !ROOM_ID_RE.test(roomId)) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'invalid-room', message: 'Invalid roomId.' }));
          }
          return;
        }

        const authToken = typeof msg.authToken === 'string' ? msg.authToken.trim() : '';
        const uid = authToken ? await verifyFirebaseIdToken(authToken) : null;
        if (!uid) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'unauthenticated', message: 'Valid authToken is required to join a room.' }));
            ws.close(4001, 'unauthenticated');
          }
          return;
        }
        verifiedUid = uid;
        verifiedAuthToken = authToken;

        let authz: Awaited<ReturnType<typeof resolveAuthorizedRoomJoin>>;
        try {
          authz = await resolveAuthorizedRoomJoin(roomId, verifiedUid, verifiedAuthToken);
        } catch {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'verification-failed', message: 'Could not verify room access.' }));
          }
          return;
        }
        if (!authz.ok) {
          const denied = authz as { ok: false; code: string; message: string; closeCode?: number };
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: denied.code, message: denied.message }));
            if (denied.closeCode) ws.close(denied.closeCode, denied.code);
          }
          return;
        }
        const safeRole = ALLOWED_WS_ROLES.has(authz.role) ? authz.role : 'listener';

        if (!rooms.has(roomId)) {
          if (rooms.size >= MAX_ROOMS) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'error', code: 'capacity-reached', message: 'Server room capacity reached.' }));
            }
            return;
          }
          rooms.set(roomId, new Map());
        }
        const room = rooms.get(roomId)!;
        if (room.size >= MAX_ROOM_PEERS && !room.has(peerId)) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'room-full', message: 'Room is full.' }));
          }
          return;
        }

        const entry: PeerEntry = {
          peerId,
          userId: verifiedUid,
          displayName: authz.displayName,
          role: safeRole,
          ws,
        };
        room.set(peerId, entry);
        joinedRoomId = roomId;
        joinedPeerId = peerId;

        const roster = getRoomRoster(roomId);
        ws.send(
          JSON.stringify({
            type: 'joined',
            roomId,
            peerId,
            role: entry.role,
            roster,
          }),
        );
        broadcastToRoom(
          roomId,
          {
            type: 'peer-joined',
            roomId,
            peer: {
              peerId: entry.peerId,
              userId: entry.userId,
              displayName: entry.displayName,
              role: entry.role,
            },
            roster,
          },
          peerId,
        );
        return;
      }

      if (type === 'leave') {
        leaveCurrentRoom();
        return;
      }

      if (!joinedRoomId || !joinedPeerId || !verifiedUid) return;
      const room = rooms.get(joinedRoomId);
      const senderEntry = room?.get(joinedPeerId);
      if (!room || !senderEntry) return;

      const {
        fromPeerId: _ignoredFromPeer,
        fromUserId: _ignoredFromUser,
        senderId: _ignoredSender,
        userId: _ignoredUser,
        roster: _ignoredRoster,
        ...safePayload
      } = msg;

      // Direct peer-to-peer WebRTC signaling (offer / answer / ice-candidate)
      if (msg.targetPeerId && typeof msg.targetPeerId === 'string') {
        const target = room.get(msg.targetPeerId);
        if (target && target.ws.readyState === WebSocket.OPEN) {
          target.ws.send(
            JSON.stringify({
              ...safePayload,
              fromPeerId: joinedPeerId,
              fromUserId: verifiedUid,
            }),
          );
        }
        return;
      }

      // Host/broadcaster-only stream moderation and media state events
      if (HOST_ONLY_EVENTS.has(type) && !HOST_MODERATION_ROLES.has(senderEntry.role)) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', code: 'forbidden', message: 'Host permissions required for this event.' }));
        }
        return;
      }

      // Financial celebration events must correspond to verified Firestore live_gifts / live_tips docs
      if (type === 'live-gift' || type === 'live-tip') {
        if (!joinedRoomId.startsWith('live:')) return;
        const streamId = joinedRoomId.slice(5);
        const services = await getAdminServices();
        const projectId = resolveFirebaseProjectId();
        const recordId = type === 'live-gift'
          ? (typeof msg.giftId === 'string' ? msg.giftId.trim() : '')
          : (typeof msg.tipId === 'string' ? msg.tipId.trim() : '');
        if ((!services && (!verifiedAuthToken || !projectId)) || !recordId || !/^[A-Za-z0-9_-]{1,128}$/.test(recordId)) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'forbidden', message: 'Verified gift or tip ID is required.' }));
          }
          return;
        }
        const dedupeKey = `${type}:${recordId}`;
        if (relayedCelebrationIds.has(dedupeKey)) return;
        const colName = type === 'live-gift' ? 'live_gifts' : 'live_tips';
        const reader = createServerFirestoreReader(verifiedAuthToken || undefined, services);
        const rec = await reader.getDoc(`${colName}/${recordId}`).catch(() => null);
        if (!rec || rec.senderId !== verifiedUid || rec.streamId !== streamId) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'forbidden', message: 'Gift or tip record verification failed.' }));
          }
          return;
        }
        if (relayedCelebrationIds.size > 5000) relayedCelebrationIds.clear();
        relayedCelebrationIds.add(dedupeKey);
        if (type === 'live-gift') {
          safePayload.coinValue = Number(rec.coinValue || rec.coinUnits || 0);
          safePayload.giftType = rec.giftType;
        } else {
          safePayload.amount = Number(rec.amount || rec.coinUnits || 0);
        }
      }

      // Stamp authoritative sender identity onto comment / speaking broadcasts
      if (type === 'live-comment' && safePayload.comment && typeof safePayload.comment === 'object') {
        safePayload.comment = { ...(safePayload.comment as Record<string, unknown>), userId: verifiedUid };
      } else if (type === 'speaking') {
        safePayload.userId = verifiedUid;
      }

      // Broadcast signaling or room event (role change verified against authoritative Firestore record)
      if (type === 'speaker-state') {
        const nextRole = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
        if (ALLOWED_WS_ROLES.has(nextRole)) {
          if (SELF_MUTABLE_ROLES.has(nextRole)) {
            senderEntry.role = nextRole;
          } else if (HOST_MODERATION_ROLES.has(senderEntry.role)) {
            if (nextRole !== 'host' || senderEntry.role === 'host') {
              senderEntry.role = nextRole;
            }
          } else if (nextRole === 'speaker' && joinedRoomId.startsWith('space:')) {
            const services = await getAdminServices();
            const spaceId = joinedRoomId.slice(6);
            const reader = createServerFirestoreReader(verifiedAuthToken || undefined, services);
            const spaceData = await reader.getDoc(`spaces/${spaceId}`).catch(() => null);
            const isApprovedSpeaker = Boolean(
              spaceData
              && Array.isArray(spaceData.speakers)
              && spaceData.speakers.some((s: { id?: string } | null) => s?.id === verifiedUid),
            );
            if (isApprovedSpeaker) {
              senderEntry.role = 'speaker';
            }
          }
        }
      }

      broadcastToRoom(
        joinedRoomId,
        {
          ...safePayload,
          roomId: joinedRoomId,
          fromPeerId: joinedPeerId,
          fromUserId: verifiedUid,
          roster: getRoomRoster(joinedRoomId),
        },
        joinedPeerId,
      );
    });

    ws.on('close', leaveCurrentRoom);
    ws.on('error', leaveCurrentRoom);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Arvdoul full-stack server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Arvdoul server:', err);
  process.exit(1);
});
