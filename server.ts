import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { GoogleGenAI } from '@google/genai';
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
  const current = aiRateWindows.get(uid);
  if (current && now > current.resetAt) aiRateWindows.delete(uid);
  // Expired-only eviction could not bound a burst of live windows (one per
  // account), so the map grew for the life of the process. Evict expired
  // entries first, then the oldest live ones down to the cap (N1012).
  if (aiRateWindows.size > 5000) {
    for (const [k, v] of aiRateWindows.entries()) {
      if (now > v.resetAt) aiRateWindows.delete(k);
    }
    while (aiRateWindows.size > 5000) {
      const oldest = aiRateWindows.keys().next().value;
      if (oldest === undefined) break;
      aiRateWindows.delete(oldest);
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

// Lazy shared Gemini clients (never exposed to browser, User-Agent header set per telemetry spec)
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

// Speech & audio transcription require v1beta on @google/genai >= 3.0.0
let audioAiClient: GoogleGenAI | null = null;
function getGeminiAudioClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!audioAiClient) {
    audioAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return audioAiClient;
}

interface CitationItem {
  url: string;
  title?: string;
}

function collectCitationsFromAnnotations(annotations: unknown, seen: Map<string, CitationItem>): void {
  if (!Array.isArray(annotations)) return;
  for (const ann of annotations) {
    if (ann && typeof ann === 'object' && 'url' in ann) {
      const rec = ann as { type?: string; url?: unknown; title?: unknown };
      if ((rec.type === 'url_citation' || rec.type === 'place_citation') && typeof rec.url === 'string' && rec.url) {
        if (!seen.has(rec.url)) {
          seen.set(rec.url, {
            url: rec.url,
            title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : undefined,
          });
        }
      }
    }
  }
}

function extractCitationsFromSteps(steps: unknown): CitationItem[] {
  const seen = new Map<string, CitationItem>();
  if (!Array.isArray(steps)) return [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const s = step as { type?: string; content?: unknown[] };
    if (s.type === 'model_output' && Array.isArray(s.content)) {
      for (const block of s.content) {
        if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
          collectCitationsFromAnnotations((block as { annotations?: unknown }).annotations, seen);
        }
      }
    }
  }
  return Array.from(seen.values());
}

function formatInteractionUsage(usage: { total_input_tokens?: number; total_output_tokens?: number; total_tokens?: number } | null | undefined) {
  const promptTokens = Number(usage?.total_input_tokens || 0);
  const completionTokens = Number(usage?.total_output_tokens || 0);
  const totalTokens = Number(usage?.total_tokens || promptTokens + completionTokens);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    cost: 0,
  };
}

function resolveModelAndThinking(modelTier: unknown): {
  model: 'gemini-helium' | 'gemini-4-hydrogen';
  thinking_level: 'low' | 'medium';
} {
  if (modelTier === 'fast') {
    return { model: 'gemini-helium', thinking_level: 'low' };
  }
  return { model: 'gemini-4-hydrogen', thinking_level: 'medium' };
}

function buildInteractionsHistory(history: unknown, currentPrompt: string) {
  if (!Array.isArray(history) || history.length === 0) {
    return currentPrompt;
  }
  const steps: Array<
    | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
    | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
  > = [];
  for (const turn of history.slice(-16)) {
    if (!turn || typeof turn !== 'object') continue;
    const rec = turn as { role?: unknown; text?: unknown; content?: unknown };
    const textVal = typeof rec.text === 'string'
      ? rec.text.trim()
      : typeof rec.content === 'string'
        ? rec.content.trim()
        : '';
    if (!textVal) continue;
    const clipped = textVal.slice(0, 4000);
    if (rec.role === 'model' || rec.role === 'assistant') {
      steps.push({ type: 'model_output', content: [{ type: 'text', text: clipped }] });
    } else {
      steps.push({ type: 'user_input', content: [{ type: 'text', text: clipped }] });
    }
  }
  steps.push({ type: 'user_input', content: [{ type: 'text', text: currentPrompt }] });
  return steps;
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
  app.disable('x-powered-by');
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
          /^ais-(?:dev|pre)-[a-z0-9-]+-\d+\.[a-z0-9-]+\.run\.app$/.test(host)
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
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Firebase-AppCheck, X-Requested-With');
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
    const healthy = configValidation.ok && (!isProd || supabaseCfg.configured);
    const vapidPublicKey =
      String(process.env.VITE_FIREBASE_VAPID_KEY || process.env.FIREBASE_VAPID_PUBLIC_KEY || '').trim() || null;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      components: {
        process: 'ok',
        config: configValidation.ok ? 'ok' : 'error',
        supabaseMedia: supabaseCfg.configured ? 'configured' : 'unconfigured',
        ai: process.env.GEMINI_API_KEY ? 'configured' : 'unconfigured',
      },
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      supabaseMediaConfigured: supabaseCfg.configured,
      vapidPublicKey,
      configValidation,
      wsRooms: rooms.size,
      timestamp: new Date().toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // Gemini Interactions API Text / Co-Pilot endpoint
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
    const useWebSearch = Boolean(body.useWebSearch) && !jsonMode;

    if (!prompt) {
      res.status(400).json({ error: 'prompt is required' });
      return;
    }

    try {
      const { model, thinking_level } = resolveModelAndThinking(body.modelTier);
      const interaction = await withGeminiRetry((signal) =>
        ai.interactions.create(
          {
            model,
            input: buildInteractionsHistory(body.history, prompt),
            system_instruction: systemPrompt,
            store: false,
            generation_config: { thinking_level },
            ...(jsonMode
              ? { response_format: { type: 'text', mime_type: 'application/json' } }
              : {}),
            ...(useWebSearch ? { tools: [{ type: 'google_search' }] } : {}),
          },
          { signal },
        ),
      );

      const content = (interaction.output_text || '').trim();
      if (!content) {
        res.status(502).json({ error: 'Model returned empty content' });
        return;
      }

      const citations = extractCitationsFromSteps(interaction.steps);
      res.json({
        content,
        model,
        citations,
        usage: formatInteractionUsage(interaction.usage),
        serverVerified: true,
      });
    } catch (err: unknown) {
      const parsed = parseGeminiError(err, 'Gemini request failed');
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini Interactions API SSE Streaming Co-Pilot endpoint
  // -------------------------------------------------------------------------
  app.post('/api/ai/stream', async (req: Request, res: Response) => {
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
        : 'You are Arvdoul Creator Co-Pilot — concise, practical, high-signal, and grounded in live facts when search is enabled.';
    const useWebSearch = Boolean(body.useWebSearch);

    if (!prompt) {
      res.status(400).json({ error: 'prompt is required' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), 45000);
    req.on('close', () => abortController.abort());

    const writeEvent = (payload: unknown) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    try {
      const { model, thinking_level } = resolveModelAndThinking(body.modelTier);
      const stream = await ai.interactions.create(
        {
          model,
          input: buildInteractionsHistory(body.history, prompt),
          system_instruction: systemPrompt,
          stream: true,
          store: false,
          generation_config: { thinking_level },
          ...(useWebSearch ? { tools: [{ type: 'google_search' }] } : {}),
        },
        { signal: abortController.signal },
      );

      const seenCitations = new Map<string, CitationItem>();
      let usagePayload = formatInteractionUsage(null);

      for await (const event of stream) {
        if (event.event_type === 'step.delta') {
          const delta = event.delta as { type?: string; text?: string; annotations?: unknown };
          if (delta?.type === 'text' && typeof delta.text === 'string' && delta.text) {
            writeEvent({ type: 'delta', text: delta.text });
          } else if (delta?.type === 'text_annotation_delta' && delta.annotations) {
            collectCitationsFromAnnotations(delta.annotations, seenCitations);
          }
        } else if (event.event_type === 'interaction.completed') {
          const interactionObj = (event as { interaction?: { steps?: unknown; usage?: { total_input_tokens?: number; total_output_tokens?: number; total_tokens?: number } } }).interaction;
          if (interactionObj?.steps) {
            for (const c of extractCitationsFromSteps(interactionObj.steps)) {
              if (!seenCitations.has(c.url)) seenCitations.set(c.url, c);
            }
          }
          if (interactionObj?.usage) {
            usagePayload = formatInteractionUsage(interactionObj.usage);
          }
        }
      }

      writeEvent({
        type: 'done',
        model,
        citations: Array.from(seenCitations.values()),
        usage: usagePayload,
      });
    } catch (err: unknown) {
      if (!abortController.signal.aborted) {
        const parsed = parseGeminiError(err, 'Gemini streaming failed');
        writeEvent({ type: 'error', error: parsed.message, status: parsed.status });
      }
    } finally {
      clearTimeout(timeoutId);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // -------------------------------------------------------------------------
  // Gemini Interactions API Multi-turn Chat endpoint (stateless non-streaming)
  // -------------------------------------------------------------------------
  app.post('/api/ai/chat', async (req: Request, res: Response) => {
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
        : 'You are Arvdoul Creator Co-Pilot — concise, practical, high-signal, and helpful.';
    const useWebSearch = Boolean(body.useWebSearch);

    if (!prompt) {
      res.status(400).json({ error: 'prompt is required' });
      return;
    }

    try {
      const { model, thinking_level } = resolveModelAndThinking(body.modelTier);
      const interaction = await withGeminiRetry((signal) =>
        ai.interactions.create(
          {
            model,
            input: buildInteractionsHistory(body.history, prompt),
            system_instruction: systemPrompt,
            store: false,
            generation_config: { thinking_level },
            ...(useWebSearch ? { tools: [{ type: 'google_search' }] } : {}),
          },
          { signal },
        ),
      );

      const content = (interaction.output_text || '').trim();
      if (!content) {
        res.status(502).json({ error: 'Model returned empty content' });
        return;
      }

      res.json({
        content,
        model,
        citations: extractCitationsFromSteps(interaction.steps),
        usage: formatInteractionUsage(interaction.usage),
        serverVerified: true,
      });
    } catch (err: unknown) {
      const parsed = parseGeminiError(err, 'Gemini chat request failed');
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini Audio Transcription endpoint (gemini-3.5-transcribe on v1beta)
  // -------------------------------------------------------------------------
  app.post('/api/ai/transcribe', async (req: Request, res: Response) => {
    const uid = await requireAuthenticatedUser(req, res);
    if (!uid) return;
    const audioAi = getGeminiAudioClient();
    if (!audioAi) {
      res.status(503).json({ error: 'Gemini server API key is not configured.' });
      return;
    }

    const { audioBase64, mimeType = 'audio/webm', instruction } = req.body || {};
    if (typeof audioBase64 !== 'string' || audioBase64.length < 16 || audioBase64.length > 14 * 1024 * 1024) {
      res.status(400).json({ error: 'Valid base64 audio payload is required' });
      return;
    }
    const cleanAudioMime = String(mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
    if (!/^audio\/[a-z0-9.+-]+$/i.test(cleanAudioMime)) {
      res.status(400).json({ error: 'Unsupported audio MIME type' });
      return;
    }

    try {
      const promptText =
        typeof instruction === 'string' && instruction.trim()
          ? instruction.trim().slice(0, 500)
          : 'Transcribe this audio accurately and break it into short timed caption lines (one sentence or phrase per line). Return plain text lines.';

      const interaction = await withGeminiRetry((signal) =>
        audioAi.interactions.create(
          {
            model: 'gemini-3.5-transcribe',
            input: [
              {
                type: 'audio',
                mime_type: String(mimeType),
                data: audioBase64,
              },
              {
                type: 'text',
                text: promptText,
              },
            ],
            store: false,
          },
          { signal },
        ),
      );

      const transcript = (interaction.output_text || '').trim();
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
  // Gemini TTS Voiceover endpoint (v1beta audioAi Interactions API)
  // -------------------------------------------------------------------------
  app.post('/api/ai/tts', async (req: Request, res: Response) => {
    const uid = await requireAuthenticatedUser(req, res);
    if (!uid) return;
    const audioAi = getGeminiAudioClient();
    if (!audioAi) {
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
      let interaction;
      if (multiSpeaker && Array.isArray(dialogue) && dialogue.length === 2) {
        const [first, second] = dialogue;
        const firstSpeaker = String(first?.speaker || 'Host').trim().slice(0, 40) || 'Host';
        const secondSpeaker = String(second?.speaker || 'Guest').trim().slice(0, 40) || 'Guest';
        const firstText = String(first?.text || '').trim().slice(0, 1200);
        const secondText = String(second?.text || '').trim().slice(0, 1200);
        if (!firstText || !secondText) {
          res.status(400).json({ error: 'Both dialogue lines are required for dual-speaker podcast audio.' });
          return;
        }
        interaction = await withGeminiRetry((signal) =>
          audioAi.interactions.create(
            {
              model: 'gemini-3.8-flash-tts',
              input: [
                {
                  type: 'text',
                  text: firstText,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      speaker: firstSpeaker,
                      style: String(first?.style || 'Enthusiastic studio host').slice(0, 160),
                    },
                  ],
                },
                {
                  type: 'text',
                  text: secondText,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      speaker: secondSpeaker,
                      style: String(second?.style || 'Thoughtful co-host').slice(0, 160),
                    },
                  ],
                },
              ],
              response_format: { type: 'audio' },
              generation_config: {
                speech_config: {
                  speakers: [
                    { speaker: firstSpeaker, voice: String(first?.voice || 'Puck') },
                    { speaker: secondSpeaker, voice: String(second?.voice || 'Kore') },
                  ],
                },
              },
              store: false,
            },
            { signal },
          ),
        );
      } else {
        const cleanText = typeof text === 'string' ? text.trim().slice(0, 2000) : '';
        if (!cleanText) {
          res.status(400).json({ error: 'text is required for speech generation' });
          return;
        }
        interaction = await withGeminiRetry((signal) =>
          audioAi.interactions.create(
            {
              model: 'gemini-3.8-flash-lite-tts',
              input: [
                {
                  type: 'text',
                  text: cleanText,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      style: String(style).slice(0, 160),
                    },
                  ],
                },
              ],
              response_format: { type: 'audio' },
              generation_config: {
                speech_config: [
                  {
                    language: 'en-US',
                    voice: String(voiceName),
                  },
                ],
              },
              store: false,
            },
            { signal },
          ),
        );
      }

      const audio = interaction.output_audio;
      const base64Audio = audio?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'TTS model returned no audio data' });
        return;
      }

      const mimeType = audio?.mime_type || 'audio/wav';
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
  const wsAlive = new WeakMap<WebSocket, boolean>();
  const wsHeartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (wsAlive.get(client) === false) {
        client.terminate();
        continue;
      }
      wsAlive.set(client, false);
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, 30_000);
  wsHeartbeatInterval.unref?.();
  wss.on('close', () => clearInterval(wsHeartbeatInterval));

  server.on('upgrade', (request, socket, head) => {
    const pathname = request.url ? request.url.split('?')[0] : '';
    if (pathname === '/ws') {
      const origin = String(request.headers.origin || '').trim();
      if (origin && !isAllowedOrigin(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket) => {
    wsAlive.set(ws, true);
    ws.on('pong', () => {
      wsAlive.set(ws, true);
    });
    let joinedRoomId: string | null = null;
    let joinedPeerId: string | null = null;
    let verifiedUid: string | null = null;
    let verifiedAuthToken: string | null = null;
    let activeJoinSeq = 0;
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
      activeJoinSeq += 1;
      if (joinedRoomId && joinedPeerId) {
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
      }
      joinedRoomId = null;
      joinedPeerId = null;
      verifiedUid = null;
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
        const joinSeq = activeJoinSeq;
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
        if (joinSeq !== activeJoinSeq || ws.readyState !== WebSocket.OPEN) return;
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
          if (joinSeq === activeJoinSeq && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'verification-failed', message: 'Could not verify room access.' }));
          }
          return;
        }
        if (joinSeq !== activeJoinSeq || ws.readyState !== WebSocket.OPEN) return;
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
        const existingPeer = room.get(peerId);
        if (existingPeer && existingPeer.userId !== verifiedUid) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'peer-id-in-use', message: 'Peer ID already active for another user.' }));
          }
          return;
        }
        if (room.size >= MAX_ROOM_PEERS && !existingPeer) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', code: 'room-full', message: 'Room is full.' }));
          }
          return;
        }
        if (existingPeer && existingPeer.ws !== ws && existingPeer.ws.readyState === WebSocket.OPEN) {
          existingPeer.ws.close(4002, 'replaced');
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

      if (type === 'auth-refresh') {
        const nextToken = typeof msg.authToken === 'string' ? msg.authToken.trim() : '';
        if (nextToken) {
          const refreshedUid = await verifyFirebaseIdToken(nextToken).catch(() => null);
          if (refreshedUid && refreshedUid === verifiedUid) {
            verifiedAuthToken = nextToken;
          }
        }
        return;
      }
      if (typeof msg.authToken === 'string' && msg.authToken.trim() && msg.authToken.trim() !== verifiedAuthToken) {
        const candidateToken = msg.authToken.trim();
        const candidateUid = await verifyFirebaseIdToken(candidateToken).catch(() => null);
        if (candidateUid && candidateUid === verifiedUid) {
          verifiedAuthToken = candidateToken;
        }
      }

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
        while (relayedCelebrationIds.size >= 5000) {
          const oldest = relayedCelebrationIds.values().next().value;
          if (oldest === undefined) break;
          relayedCelebrationIds.delete(oldest);
        }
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
