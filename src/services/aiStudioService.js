// src/services/aiStudioService.js
//
// Advanced creative assistant supporting prompt caching, request queuing, budget caps, and multi-model fallback.

import { logIgnored } from '../utils/logIgnored.js';
import { svcLogger } from './ServiceKit.js';
import localforage from 'localforage';

const log = svcLogger('aiStudioService');

const _isJestEnvironment = () =>
  typeof process !== 'undefined' && Boolean(process.env?.JEST_WORKER_ID);

const TONES = {
  hype: { label: '🔥 Hype & Viral', emojis: ['🚀', '💥', '🔥', '⚡️', '🤯'] },
  casual: { label: '☕️ Casual & Friendly', emojis: ['✨', '🤙', '💯', '😊'] },
  educational: { label: '🧠 Educational & Insightful', emojis: ['💡', '📚', '🎯', '🔍', '📌'] },
  poetic: { label: '✨ Aesthetic & Poetic', emojis: ['🌙', '🪐', '🕊️', '🍃', '💫'] },
  story: { label: '📖 Storytelling', emojis: ['👀', '⏳', '🧵', '🎙️', '🏆'] },
  humor: { label: '😂 Meme & Sarcastic', emojis: ['💀', '😭', '🤡', '🤣', '👀'] }
};

// NO local template fallbacks. AI output is only ever produced by the
// server-side AI gateway (functions/ai.js). When the gateway is not
// configured or fails, every generator returns null and the UI shows an
// honest error — fabricated hooks, fake viral scores, invented "best time to
// post" advice and sample scripts are NOT acceptable substitutes for AI.

class AIStudioService {
  constructor() {
    this.usageLogs = [];
    this.MAX_LOGS_LIMIT = 500;
    this.costPerToken = 0.000002; // Roughly $0.002 / 1K tokens standard
    this.dailyBudgetLimitUSD = 5.00; // Daily budget safety cap per user
    this.promptCache = new Map(); // local prompt cache
    this.requestQueue = [];
    this.maxConcurrentRequests = 2;
    this.activeRequests = 0;
    this._logsOwner = null;
  }

  _currentUid() {
    return (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid : null) || null;
  }

  _logsKey(uid) {
    return `arvdoul_ai_usage_logs_${uid}`;
  }

  /** Usage logs and the prompt cache are account data, never device-global. */
  _ensureOwnerScope() {
    const uid = this._currentUid();
    if (uid === this._logsOwner) return uid;
    this._logsOwner = uid;
    this.usageLogs = [];
    this.promptCache.clear();
    if (uid) this._initLogs(uid);
    return uid;
  }

  /**
   * Enforces max logs limit.
   * @private
   */
  _enforceLogsLimit() {
    if (this.usageLogs.length > this.MAX_LOGS_LIMIT) {
      this.usageLogs.shift();
    }
  }

  /**
   * Initializes persistent localForage storage for usage logs.
   * @private
   */
  async _initLogs(uid = this._logsOwner) {
    if (!uid) return;
    try {
      const saved = await localforage.getItem(this._logsKey(uid));
      if (Array.isArray(saved) && this._logsOwner === uid) {
        // A request can record a new entry before this async load resolves;
        // merge instead of overwriting the in-flight entry.
        this.usageLogs = [...saved, ...this.usageLogs].slice(-this.MAX_LOGS_LIMIT);
      }
    } catch (_) {
      if (this._logsOwner === uid) this.usageLogs = [];
    }
  }

  /**
   * Persists current usage logs.
   * @private
   */
  async _persistLogs() {
    const uid = this._logsOwner;
    if (!uid) return;
    try {
      await localforage.setItem(this._logsKey(uid), this.usageLogs);
    } catch (e) {
      log.warn('AI usage-log persist failed', { error: e?.message });
    }
  }

  /**
   * Evaluates current daily spent budget against limit.
   */
  getDailySpendUSD() {
    this._ensureOwnerScope();
    const todayStart = new Date().setHours(0, 0, 0, 0);
    return this.usageLogs
      .filter(log => log.timestamp >= todayStart)
      .reduce((sum, log) => sum + (log.estimatedCost || 0), 0);
  }

  /**
   * Robust model-fallback chain and queue manager.
   * Runs request within safe concurrency pool.
   * @private
   */
  async _queueRequest(requestFn) {
    return new Promise((resolve, reject) => {
      this.requestQueue.push({ requestFn, resolve, reject });
      this._processQueue();
    });
  }

  /**
   * Process requests in queue under concurrency caps.
   * @private
   */
  async _processQueue() {
    if (this.activeRequests >= this.maxConcurrentRequests || this.requestQueue.length === 0) {
      return;
    }

    const { requestFn, resolve, reject } = this.requestQueue.shift();
    this.activeRequests++;

    try {
      const result = await requestFn();
      resolve(result);
    } catch (err) {
      reject(err);
    } finally {
      this.activeRequests--;
      this._processQueue();
    }
  }

  async _buildGatewayHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    try {
      const fb = await import('../firebase/firebase.js');
      const auth = await fb.getAuthInstance?.();
      const token = await auth?.currentUser?.getIdToken?.();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch (error) { logIgnored('src/services/aiStudioService.js:132')(error);
      // Unauthenticated requests are rejected cleanly by the gateway
    }
    return headers;
  }

  /** Rough token estimate used only when a transport omits usage metadata. */
  _estimateUsage(prompt, content) {
    const promptTokens = Math.ceil(String(prompt || '').length / 4);
    const completionTokens = Math.ceil(String(content || '').length / 4);
    return { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens };
  }

  /**
   * Persist token/cost usage log entry.
   * @private
   */
  async _recordUsage({ usage, gateway }) {
    this._ensureOwnerScope();
    const promptTokens = usage?.prompt_tokens || 0;
    const completionTokens = usage?.completion_tokens || 0;
    const totalTokens = usage?.total_tokens || promptTokens + completionTokens;
    const estimatedCost = usage?.cost || totalTokens * this.costPerToken;

    this._enforceLogsLimit();
    this.usageLogs.push({
      timestamp: Date.now(),
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCost,
      gateway,
    });
    await this._persistLogs();
  }

  /**
   * Execute text generation via Express /api/ai/generate (or configured gateway) with static-hosting callable fallback.
   * @private
   */
  async _callOpenAI(prompt, systemPrompt = 'You are a world-class creator AI assistant.', options = {}) {
    if (_isJestEnvironment()) return null;
    // The prompt cache is account data. Resolve the owner BEFORE a cache hit;
    // otherwise a new account can receive the previous account's answer.
    this._ensureOwnerScope();

    // 1. Budget enforcement
    const currentSpend = this.getDailySpendUSD();
    if (currentSpend >= this.dailyBudgetLimitUSD) {
      log.warn('AI Daily budget exceeded. Spend: $' + currentSpend.toFixed(4));
      return null;
    }

    // 2. Prompt Cache check (skip when live search grounding is requested)
    const cacheKey = `${systemPrompt}:${options?.modelTier || 'balanced'}:${prompt}`;
    if (!options?.useWebSearch && this.promptCache.has(cacheKey)) {
      log.info('Prompt Cache hit.');
      return this.promptCache.get(cacheKey);
    }

    const customGatewayUrl = import.meta.env?.VITE_AI_GATEWAY_URL || null;
    const endpoint = customGatewayUrl || '/api/ai/generate';

    const executeRequest = async () => {
      let content = null;
      let usage = null;
      let transport = endpoint;

      const headers = await this._buildGatewayHeaders();
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prompt,
          systemPrompt,
          capability: options?.capability || 'chat',
          modelTier: options?.modelTier || 'balanced',
          responseMimeType: options?.responseMimeType,
          useWebSearch: Boolean(options?.useWebSearch),
        }),
        credentials: 'include',
      });

      const contentType = response.headers?.get?.('content-type') || '';
      const isJson = contentType.includes('application/json');

      if (!response.ok || !isJson) {
        // Only fall back to Cloud Function callable when relative /api/ai/generate hits static hosting (404/HTML).
        if (!customGatewayUrl && (response.status === 404 || !isJson)) {
          const { callFunction, FUNCTIONS } = await import('./callableService.js');
          const data = await callFunction(FUNCTIONS.GENERATE_AI_CONTENT, {
            prompt,
            systemPrompt,
            capability: options?.capability || 'chat',
          });
          content = data?.content || null;
          usage = data?.usage || this._estimateUsage(prompt, content);
          transport = 'callable:generateAIContent';
        } else {
          const errBody = isJson ? await response.json().catch(() => null) : null;
          throw new Error(errBody?.error || `AI gateway error: ${response.status} ${response.statusText}`);
        }
      } else {
        const data = await response.json();
        content = data?.content || data?.text || data?.choices?.[0]?.message?.content || null;
        usage = data?.usage || null;
      }

      await this._recordUsage({ usage, gateway: transport });

      if (content && !options?.useWebSearch) {
        this.promptCache.set(cacheKey, content);
      }

      return content;
    };

    try {
      return await this._queueRequest(executeRequest);
    } catch (err) {
      log.error('AI generation failed:', err);
      return null;
    }
  }

  /**
   * Stream multi-turn AI Co-Pilot response over SSE (/api/ai/stream) with /api/ai/chat fallback.
   */
  async streamChatCoPilot({
    prompt,
    history = [],
    systemPrompt = 'You are Arvdoul Creator Co-Pilot — concise, practical, high-signal, and grounded.',
    modelTier = 'balanced',
    useWebSearch = false,
    signal,
    onDelta,
  } = {}) {
    if (_isJestEnvironment() || !prompt?.trim()) return null;

    const cleanPrompt = prompt.trim();
    const headers = await this._buildGatewayHeaders();
    const payload = JSON.stringify({
      prompt: cleanPrompt,
      history,
      systemPrompt,
      modelTier,
      useWebSearch: Boolean(useWebSearch),
    });
    const customGatewayUrl = import.meta.env?.VITE_AI_GATEWAY_URL || null;
    const gatewayBase = customGatewayUrl ? String(customGatewayUrl).replace(/\/+$/, '') : '';
    const streamUrl = gatewayBase ? `${gatewayBase}/api/ai/stream` : '/api/ai/stream';
    const chatUrl = gatewayBase ? `${gatewayBase}/api/ai/chat` : '/api/ai/chat';

    const callableFallback = async () => {
      // Firebase Hosting answers an unknown relative /api/* path with
      // index.html, not an AI response. The callable is the only transport that
      // exists in the deployed app.
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const historyText = (Array.isArray(history) ? history : [])
        .filter((message) => message && typeof message.content === 'string' && message.content.trim())
        .slice(-8)
        .map((message) => `${message.role || 'user'}: ${message.content.trim()}`)
        .join('\n');
      const callablePrompt = historyText ? `${historyText}\nuser: ${cleanPrompt}` : cleanPrompt;
      const data = await callFunction(FUNCTIONS.GENERATE_AI_CONTENT, {
        prompt: callablePrompt.slice(0, 8000),
        systemPrompt,
        capability: 'chat',
      });
      const text = data?.content || data?.text || '';
      if (text && typeof onDelta === 'function') onDelta(text);
      await this._recordUsage({ usage: data?.usage || this._estimateUsage(callablePrompt, text), gateway: 'callable:generateAIContent' });
      return {
        text,
        citations: Array.isArray(data?.citations) ? data.citations : [],
        model: data?.model || null,
        usage: data?.usage || null,
      };
    };

    let response;
    try {
      response = await fetch(streamUrl, {
        method: 'POST',
        headers,
        body: payload,
        credentials: 'include',
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (gatewayBase) throw err;
      return callableFallback();
    }

    const contentType = response.headers?.get?.('content-type') || '';
    if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
      if (contentType.includes('application/json')) {
        const errData = await response.json().catch(() => null);
        throw new Error(errData?.error || `AI Co-Pilot error (${response.status})`);
      }
      // A self-hosted gateway may expose a non-streaming JSON endpoint. The
      // Firebase deployment has neither, so fall back to the callable.
      if (!gatewayBase) return callableFallback();
      const chatRes = await fetch(chatUrl, {
        method: 'POST',
        headers,
        body: payload,
        credentials: 'include',
        signal,
      });
      if (!chatRes.ok) {
        const errData = await chatRes.json().catch(() => null);
        throw new Error(errData?.error || `AI Co-Pilot unavailable (${chatRes.status})`);
      }
      const chatType = chatRes.headers?.get?.('content-type') || '';
      if (!chatType.includes('application/json')) return callableFallback();
      const data = await chatRes.json();
      if (data?.content && typeof onDelta === 'function') onDelta(data.content);
      await this._recordUsage({ usage: data?.usage, gateway: chatUrl });
      return {
        text: data?.content || '',
        citations: Array.isArray(data?.citations) ? data.citations : [],
        model: data?.model || null,
        usage: data?.usage || null,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let citations = [];
    let model = null;
    let usage = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const dataLines = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim());
        if (dataLines.length === 0) continue;
        try {
          const evt = JSON.parse(dataLines.join('\n'));
          if (evt.type === 'delta' && typeof evt.text === 'string' && evt.text) {
            fullText += evt.text;
            onDelta?.(evt.text);
          } else if (evt.type === 'done') {
            if (Array.isArray(evt.citations)) citations = evt.citations;
            if (evt.model) model = evt.model;
            if (evt.usage) usage = evt.usage;
          } else if (evt.type === 'error') {
            throw new Error(evt.error || 'AI stream interrupted');
          }
        } catch (parseErr) {
          if (parseErr instanceof Error && parseErr.message !== 'Unexpected end of JSON input') {
            throw parseErr;
          }
        }
      }
    }

    await this._recordUsage({ usage, gateway: '/api/ai/stream' });
    return { text: fullText, citations, model, usage };
  }

  /**
   * Subtle contextual post/message polish helper.
   */
  async polishDraft({ text, mode = 'polish', surface = 'post' } = {}) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (_isJestEnvironment() || !clean) return null;

    const instructions = {
      polish: 'Polish grammar, clarity, and rhythm while preserving the author voice and intent. Return only the improved text.',
      hook: 'Add a sharp, authentic opening hook to capture attention while keeping the message concise. Return only the rewritten post.',
      shorten: 'Make this tighter and punchier with zero fluff while preserving every key detail. Return only the shortened text.',
      hashtags: 'Keep the post intact and append 4–6 relevant, clean hashtags at the end. Return only the updated post.',
      friendly: 'Rewrite warmly and naturally for a chat message without sounding robotic. Return only the rewritten message.',
      professional: 'Rewrite cleanly, politely, and clearly for a direct message. Return only the rewritten message.',
    };

    const systemPrompt =
      surface === 'chat'
        ? 'You help Arvdoul users refine direct messages naturally. Output ONLY the final message text without quotes or commentary.'
        : 'You help Arvdoul creators refine posts naturally. Output ONLY the final post text without quotes, markdown labels, or commentary.';

    const prompt = `${instructions[mode] || instructions.polish}\n\nDraft:\n${clean}`;
    const result = await this._callOpenAI(prompt, systemPrompt, {
      capability: 'polish',
      modelTier: 'fast',
    });
    if (!result) return null;
    const modCheck = this.moderateOutput(result);
    return modCheck.flagged ? null : result.trim();
  }

  /**
   * Suggest 3 natural quick-reply options from recent chat context.
   */
  async suggestChatReplies({ recentMessages = [], currentDraft = '' } = {}) {
    if (_isJestEnvironment()) return null;
    const contextLines = (Array.isArray(recentMessages) ? recentMessages : [])
      .slice(-6)
      .map((m) => {
        const sender = m?.senderName || m?.authorName || (m?.isMe ? 'Me' : 'Friend');
        const body = String(m?.content || m?.text || '').trim();
        return body ? `${sender}: ${body}` : null;
      })
      .filter(Boolean);

    if (contextLines.length === 0 && !currentDraft?.trim()) return [];

    const prompt = [
      'Generate 3 short, natural reply suggestions (under 14 words each) for the user to send next.',
      'Return strictly JSON: {"replies":["...","...","..."]}',
      contextLines.length ? `Recent chat:\n${contextLines.join('\n')}` : '',
      currentDraft?.trim() ? `Partial draft: ${currentDraft.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const raw = await this._callOpenAI(
      prompt,
      'You suggest brief, natural human replies in a messaging app. Return JSON only.',
      {
        capability: 'smart_replies',
        modelTier: 'fast',
        responseMimeType: 'application/json',
      }
    );
    if (!raw) return null;

    try {
      const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const list = Array.isArray(parsed?.replies) ? parsed.replies : Array.isArray(parsed) ? parsed : [];
      return list
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => Boolean(item) && !this.moderateOutput(item).flagged)
        .slice(0, 3);
    } catch {
      return [];
    }
  }

  /**
   * Simple content moderation pipeline for AI outputs.
   */
  moderateOutput(text) {
    const TOXIC_WORDS = ['idiot', 'stupid', 'retard', 'hate', 'kill yourself', 'spam', 'scam'];
    const lowerText = text.toLowerCase();
    for (const word of TOXIC_WORDS) {
      if (lowerText.includes(word)) {
        return {
          flagged: true,
          reason: `Content contains blocked phrase: "${word}"`
        };
      }
    }
    return { flagged: false };
  }

  /**
   * Generate high-engagement viral caption with hashtags
   */
  async generateCaptions({ topic, tone = 'hype', platform = 'Sparks', length = 'medium' }) {
    log.info('Generating AI captions', { topic, tone, platform, length });
    
    const selectedTone = TONES[tone] || TONES.hype;
    const cleanTopic = topic || 'content creation';

    // Try real OpenAI model first
    const systemPrompt = `You are an elite social media copywriter specializing in ${platform} captions. Tone: ${selectedTone.label}. Output style: ${length}.`;
    const prompt = `Write a viral high-engagement caption about: "${cleanTopic}". Include a strong hook, body, emojis: ${selectedTone.emojis.join(' ')}, and 5-8 relevant trending hashtags.`;

    const realResponse = await this._callOpenAI(prompt, systemPrompt);

    if (realResponse) {
      const modCheck = this.moderateOutput(realResponse);
      if (modCheck.flagged) {
        log.warn('OpenAI output flagged by moderation filter', modCheck.reason);
        return null;
      }
      const hashtags = realResponse.match(/#[a-zA-Z0-9]+/g) || [];

      // Only real data: the AI's own text + hashtags it actually produced.
      // No invented viral scores or "best time to post" — those are null and
      // the UI hides them.
      return {
        hook: realResponse.split('\n')[0] || null,
        body: realResponse,
        hashtags,
        viralScore: null,
        tone: selectedTone.label,
        recommendedPostTime: null,
        source: 'ai-gateway'
      };
    }

    // Honest unavailable state — never fabricate a caption.
    return null;
  }

  /**
   * Generate video / reel multi-scene script
   */
  async generateScript({ topic, duration = 30, style = 'tech' }) {
    log.info('Generating video script', { topic, duration, style });
    const cleanTopic = topic || 'your strategy';

    const systemPrompt = `You are a professional video editor and director. Generate a highly structured multi-scene video script with visual cues, audio cues, and speaking lines. Duration: ${duration} seconds.`;
    const prompt = `Write a highly engaging multi-scene video script with 3-4 scenes for topic: "${cleanTopic}" in a "${style}" style.`;

    const realResponse = await this._callOpenAI(prompt, systemPrompt);
    if (realResponse) {
      // Real AI output only. Title/derived labels come from the user's own
      // inputs; pacing and BGM suggestions are the AI's call, not ours.
      return {
        title: `How to Master ${cleanTopic} in ${duration} Seconds`,
        targetDuration: `${duration}s`,
        style,
        estimatedPacing: null,
        rawScriptText: realResponse,
        suggestedBgm: null,
        source: 'ai-gateway'
      };
    }

    // Honest unavailable state — no sample scripts.
    return null;
  }

  /**
   * Generate AI visual prompt
   */
  async craftImagePrompt({ subject, style = 'Cinematic', lighting = 'Golden Hour Volumetric', ratio = '9:16' }) {
    const cleanSubject = subject || 'a futuristic creator workspace in neon city';
    const systemPrompt = "You are a master AI prompt engineer for image generator systems like Midjourney v6.";
    const prompt = `Create a hyper-detailed photograph prompt for subject: "${cleanSubject}" in style: "${style}" with lighting: "${lighting}" with ratio: "${ratio}".`;

    const realResponse = await this._callOpenAI(prompt, systemPrompt);
    if (realResponse) {
      return {
        prompt: realResponse,
        ratio,
        style,
        lighting,
        source: 'ai-gateway'
      };
    }

    // Honest unavailable state — no locally assembled pseudo-prompts.
    return null;
  }

  /**
   * Predict sentiment & viral engagement
   */
  async analyzeViralPotential({ text }) {
    const systemPrompt = "You are a machine learning virality and sentiment analysis model. Output positive sentiment percentages and curiosity percentages.";
    const prompt = `Perform sentiment analysis on this content: "${text || ''}". Rate positive %, curiosity %, controversy %, and provide 3 key viral suggestions.`;

    const realResponse = await this._callOpenAI(prompt, systemPrompt);
    if (realResponse) {
      // The AI's analysis is the only real signal. Viral scores, sentiment
      // percentages and retention forecasts are NOT computed locally — any
      // hardcoded numbers would be fabricated analytics, so they are omitted.
      return {
        rawAnalysis: realResponse,
        source: 'ai-gateway'
      };
    }

    // Honest unavailable state — no invented scores or forecasts.
    return null;
  }

  /**
   * Multi-language content translation & localization
   */
  async localizeContent({ text, targetLanguages = ['es', 'fr', 'ja', 'pt', 'de'] }) {
    const cleanText = text || 'Discover the best content creation strategies on Arvdoul.';
    const systemPrompt =
      'You are a master localization engine. Respond ONLY with a valid JSON object mapping each ISO language code to its natural translation (no markdown fences, no commentary).';
    const prompt = `Translate the following text into each of these language codes (${targetLanguages.join(', ')}). Return strictly JSON like {"es":"...","fr":"..."}.\nText: "${cleanText}"`;

    const realResponse = await this._callOpenAI(prompt, systemPrompt);
    if (realResponse) {
      let parsed = null;
      try {
        const cleaned = realResponse
          .replace(/^```(?:json)?/i, '')
          .replace(/```$/i, '')
          .trim();
        parsed = JSON.parse(cleaned);
      } catch {
        parsed = null;
      }

      return targetLanguages.map(lang => {
        const translated = parsed && typeof parsed[lang] === 'string' && parsed[lang].trim()
          ? parsed[lang].trim()
          : null;
        return translated
          ? { code: lang, translation: translated, source: 'ai-gateway' }
          : { code: lang, translation: realResponse, source: 'ai-gateway' };
      });
    }

    // NO fabricated translations. When the AI gateway is unavailable the
    // result is marked untranslated so the UI can show the original text
    // honestly instead of presenting invented content as a translation.
    return targetLanguages.map(lang => ({
      code: lang,
      translation: null,
      source: 'unavailable',
      untranslated: true,
      original: cleanText,
    }));
  }

  /**
   * Synthesize creator speech/voiceover via Express /api/ai/tts
   */
  async generateVoiceover({ text = '', voiceName = 'Kore', style = '', multiSpeaker = false, dialogue = [] } = {}) {
    const hasDialogue = multiSpeaker && Array.isArray(dialogue) && dialogue.length === 2
      && dialogue.every((d) => typeof d?.text === 'string' && d.text.trim());
    if (_isJestEnvironment() || (!hasDialogue && !text?.trim())) return null;

    try {
      const headers = await this._buildGatewayHeaders();
      const customGatewayUrl = import.meta.env?.VITE_AI_GATEWAY_URL || null;
      const gatewayBase = customGatewayUrl ? String(customGatewayUrl).replace(/\/+$/, '') : '';
      const response = await fetch(gatewayBase ? `${gatewayBase}/api/ai/tts` : '/api/ai/tts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: text.trim(), voiceName, style, multiSpeaker, dialogue }),
        credentials: 'include',
      });
      if (!response.ok) return null;
      const data = await response.json();
      const audioBase64 =
        data?.audioBase64 ||
        (typeof data?.audioDataUrl === 'string' && data.audioDataUrl.includes(',')
          ? data.audioDataUrl.split(',')[1]
          : null);
      if (!audioBase64) return null;
      const mimeType = data.mimeType || 'audio/wav';
      return {
        audioDataUrl: data.audioDataUrl || `data:${mimeType};base64,${audioBase64}`,
        audioBase64,
        mimeType,
        model: data.model || null,
        source: 'ai-gateway',
      };
    } catch (err) {
      log.error('Voiceover TTS request failed:', err);
      return null;
    }
  }

  /**
   * Transcribe audio via Express /api/ai/transcribe
   */
  async transcribeAudio({ audioBase64, mimeType = 'audio/webm', instruction = '' } = {}) {
    const isJest = typeof process !== 'undefined' && Boolean(process.env?.JEST_WORKER_ID);
    if (isJest || !audioBase64) return null;

    try {
      const headers = await this._buildGatewayHeaders();
      const customGatewayUrl = import.meta.env?.VITE_AI_GATEWAY_URL || null;
      const gatewayBase = customGatewayUrl ? String(customGatewayUrl).replace(/\/+$/, '') : '';
      const response = await fetch(gatewayBase ? `${gatewayBase}/api/ai/transcribe` : '/api/ai/transcribe', {
        method: 'POST',
        headers,
        body: JSON.stringify({ audioBase64, mimeType, instruction }),
        credentials: 'include',
      });
      if (!response.ok) return null;
      const data = await response.json();
      const text = data.text || data.transcript || '';
      const rawSegments = Array.isArray(data.segments)
        ? data.segments
        : Array.isArray(data.lines)
          ? data.lines
          : [];
      const segments = rawSegments
        .map((seg, idx) =>
          typeof seg === 'string'
            ? { startSec: idx * 3, endSec: (idx + 1) * 3, text: seg }
            : seg
        )
        .filter((seg) => Boolean(seg?.text?.trim()));
      return {
        text,
        segments,
        model: data.model || null,
        source: 'ai-gateway',
      };
    } catch (err) {
      log.error('Audio transcription request failed:', err);
      return null;
    }
  }

  /**
   * Retrieve total cost of OpenAI calls made during this session
   */
  getCostAnalytics() {
    return this.usageLogs.reduce((acc, curr) => acc + curr.estimatedCost, 0);
  }
}

export const aiStudioService = new AIStudioService();
export default aiStudioService;
