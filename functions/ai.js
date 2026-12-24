/**
 * functions/ai.js - ARVDOUL AI GATEWAY (server-side)
 *
 * The client (aiStudioService) calls this endpoint via VITE_AI_GATEWAY_URL.
 * The OpenAI key NEVER ships to the client. This function:
 *   - authenticates the caller (context.auth required)
 *   - enforces per-user rate limiting (X requests / minute, Firestore window)
 *   - enforces per-user daily budget caps (Firestore counters)
 *   - forwards to OpenAI with the server-side key from env config
 *   - persists usage/cost telemetry to `ai_usage_logs`
 *   - returns a stable shape the client already understands
 *     ({ content, usage: { prompt_tokens, completion_tokens, cost } })
 *
 * Config (functions env):
 *   AI_OPENAI_API_KEY    - OpenAI API key (never a VITE_ variable)
 *   AI_MODEL             - model name (default gpt-4o-mini)
 *   AI_DAILY_BUDGET_USD  - per-user daily cap (default 1.00)
 *   AI_RATE_LIMIT_PER_MIN- per-user requests/minute (default 10)
 */

const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const admin = require('firebase-admin');
const { getUserIdFromContext } = require('./auth');

const db = admin.firestore();

const MODEL = process.env.AI_MODEL || 'gpt-4o-mini';
const DAILY_BUDGET_USD = Number(process.env.AI_DAILY_BUDGET_USD || 1.0);
const RATE_LIMIT_PER_MIN = Number(process.env.AI_RATE_LIMIT_PER_MIN || 10);
// Rough token->USD cost model for gpt-4o-mini (input $0.15/M, output $0.60/M).
const COST_PER_INPUT_TOKEN = 0.15 / 1e6;
const COST_PER_OUTPUT_TOKEN = 0.60 / 1e6;

function rateLimitKey(uid, minuteBucket) {
  return `ai_${uid}_${minuteBucket}`;
}

/**
 * Sliding-window rate limit using a Firestore doc with a TTL-ish cleanup:
 * window start + count. Old windows are overwritten (single doc per minute).
 */
async function checkRateLimit(uid) {
  const now = Date.now();
  const minuteBucket = Math.floor(now / 60000);
  const ref = db.doc(`ai_rate_limits/${rateLimitKey(uid, minuteBucket)}`);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const count = snap.exists ? (snap.data().count || 0) : 0;
    if (count >= RATE_LIMIT_PER_MIN) {
      throw new functions.https.HttpsError(
        'resource-exhausted',
        `AI rate limit exceeded (${RATE_LIMIT_PER_MIN}/min). Try again shortly.`
      );
    }
    tx.set(ref, { uid, count: count + 1, windowStart: now, expireAt: new Date(now + 24 * 60 * 60 * 1000) }, { merge: true });
  });
}

/**
 * Reserve the maximum possible cost of one request before calling the provider.
 *
 * The old pre-flight `hasBudgetFor` was a plain read: concurrent requests all
 * observed the same `spentUSD` and every one of them proceeded, so a burst
 * could spend far past the daily cap. The reservation is transactional, so the
 * sum of in-flight reservations is always reflected in `spentUSD`.
 */
async function reserveBudget(uid, estimatedCost) {
  const today = new Date().toISOString().slice(0, 10);
  const ref = db.doc(`ai_usage_daily/${uid}_${today}`);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const spent = snap.exists ? Math.max(0, Number(snap.data().spentUSD) || 0) : 0;
    const reserve = Math.max(0, Number(estimatedCost) || 0);
    const next = spent + reserve;
    if (next > DAILY_BUDGET_USD) {
      throw new functions.https.HttpsError(
        'resource-exhausted',
        `AI daily budget exceeded ($${DAILY_BUDGET_USD.toFixed(2)}). Resets tomorrow.`
      );
    }
    tx.set(ref, {
      uid,
      date: today,
      spentUSD: next,
      expireAt: new Date(Date.now() + 35 * 24 * 60 * 60 * 1000),
    }, { merge: true });
  });
}

/** Replace a reservation with the real cost once the provider responds. */
async function settleBudget(uid, reservedCost, actualCost) {
  const delta = Number(actualCost) - Number(reservedCost);
  if (!Number.isFinite(delta) || delta === 0) return;
  const today = new Date().toISOString().slice(0, 10);
  const ref = db.doc(`ai_usage_daily/${uid}_${today}`);
  await ref.set({
    spentUSD: admin.firestore.FieldValue.increment(delta),
    expireAt: new Date(Date.now() + 35 * 24 * 60 * 60 * 1000),
  }, { merge: true });
}

/** Release a reservation when the provider call failed before producing a cost. */
async function releaseBudget(uid, reservedCost) {
  const today = new Date().toISOString().slice(0, 10);
  const ref = db.doc(`ai_usage_daily/${uid}_${today}`);
  await ref.set({
    spentUSD: admin.firestore.FieldValue.increment(-Math.max(0, Number(reservedCost) || 0)),
    expireAt: new Date(Date.now() + 35 * 24 * 60 * 60 * 1000),
  }, { merge: true });
}

/** Truncates the prompt defensively before it reaches the provider. */
function sanitizePrompt(prompt) {
  const text = typeof prompt === 'string' ? prompt : '';
  return text.slice(0, 4000);
}

exports.generateAIContent = functions
  .runWith({ memory: '256MB', timeoutSeconds: 120 })
  .https.onCall(callableOptions(), async (data, context) => {
    // 1. Auth (verified session only — callables bypass Firestore rules)
    const uid = getUserIdFromContext(context);

    // 2. Input
    const prompt = sanitizePrompt(data && data.prompt);
    const systemPrompt = typeof (data && data.systemPrompt) === 'string'
      ? data.systemPrompt.slice(0, 2000)
      : 'You are a world-class creator AI assistant.';
    const capability = typeof (data && data.capability) === 'string'
      ? data.capability.slice(0, 40)
      : 'chat';
    if (!prompt) {
      throw new functions.https.HttpsError('invalid-argument', 'prompt is required');
    }

    // 3. Rate limit
    await checkRateLimit(uid);

    // 4. Provider key (server-side only)
    const apiKey = process.env.AI_OPENAI_API_KEY;
    if (!apiKey) {
      // Fail loudly - never silently fake a response.
      throw new functions.https.HttpsError(
        'failed-precondition',
        'AI provider is not configured. Contact support.'
      );
    }

    // 5. Call OpenAI
    // Reserve the budget before spending money. The old read-only pre-flight
    // let concurrent requests all pass the same cap, and the post-call check
    // then billed spend that was already over budget.
    const maxRequestCost =
      (4000 + 2000) * COST_PER_INPUT_TOKEN + 1000 * COST_PER_OUTPUT_TOKEN;
    // Reserve before the provider call: a read-only pre-flight let concurrent
    // requests all pass the same cap, and the post-call check then billed spend
    // that was already over budget.
    await reserveBudget(uid, maxRequestCost);
    let providerData;
    let content;
    let promptTokens = 0;
    let completionTokens = 0;
    let estimatedCost = 0;
    try {
      let providerResponse;
      try {
        providerResponse = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: MODEL,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: prompt },
            ],
            temperature: 0.7,
            max_tokens: 1000,
          }),
          signal: AbortSignal.timeout(60000),
        });
      } catch (err) {
        throw new functions.https.HttpsError('unavailable', `AI provider unreachable: ${err.message}`);
      }

      if (!providerResponse.ok) {
        const body = await providerResponse.text().catch(() => '');
        throw new functions.https.HttpsError(
          'internal',
          `AI provider error (${providerResponse.status})`,
          body.slice(0, 500)
        );
      }

      providerData = await providerResponse.json();
      content = providerData.choices && providerData.choices[0]
        ? providerData.choices[0].message.content
        : null;
      if (!content) {
        throw new functions.https.HttpsError('internal', 'AI provider returned no content');
      }

      promptTokens = providerData.usage ? providerData.usage.prompt_tokens : 0;
      completionTokens = providerData.usage ? providerData.usage.completion_tokens : 0;
      estimatedCost =
        promptTokens * COST_PER_INPUT_TOKEN + completionTokens * COST_PER_OUTPUT_TOKEN;
      await settleBudget(uid, maxRequestCost, estimatedCost);
    } catch (err) {
      await releaseBudget(uid, maxRequestCost).catch((releaseErr) => {
        functions.logger.error('AI budget reservation release failed', { error: releaseErr.message });
      });
      throw err;
    }

    // 7. Persist usage telemetry (best-effort, never breaks the response)
    try {
      await db.collection('ai_usage_logs').add({
        uid,
        capability,
        promptTokens,
        completionTokens,
        estimatedCost,
        model: MODEL,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });
    } catch (err) {
      functions.logger.warn('AI usage log write failed', { error: err.message });
    }

    return {
      content,
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, cost: estimatedCost },
      model: MODEL,
      serverVerified: true,
    };
  });
