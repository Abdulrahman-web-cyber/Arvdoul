// src/screens/PostCard/ImageCard.jsx
//
// Arvdoul ImageCard — single & multi-image post media with a fullscreen viewer.
// Material language: restrained, non-emissive glass (neutral shadows only, no glow).

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, animate, useMotionValue, useTransform, useReducedMotion } from 'framer-motion';
import {
  ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut, Download, Share2,
  Image as ImageIcon, AlertCircle, Heart, Save, Flag, RefreshCw, ShieldAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { LazyImage } from '../../components/Shared/LazyImage';
import { tokens } from '../../design-system/tokens.js';

/* ───────────────────────── constants ───────────────────────── */

const hasWindow = typeof window !== 'undefined' && typeof document !== 'undefined';
const STORAGE_KEY_PREFIX = 'arvdoul_img_idx_';
const MAX_STORED_INDICES = 100;
const MAX_AUTO_RETRIES = 2; // automatic retries after the first failure (1s, 2s)
const MODERATION_TTL = 5 * 60 * 1000;
const MODERATION_UNAVAILABLE_TTL = 30 * 1000;
const MODERATION_CACHE_MAX = 300;
const MAX_ZOOM = 4;
const LONG_PRESS_MS = 500;
const DOUBLE_TAP_MS = 280;
const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;
const MAX_DOTS = 7;
const ANALYTICS_BATCH = 30;
const ANALYTICS_QUEUE_MAX = 100;
const ANALYTICS_FLUSH_MS = 5000;

/* ───────────────────────── scoped styles (injected once) ───────────────────────── */

const STYLE_ID = 'arvdoul-imagecard-styles';
const DARK_VARS = '--ic-ph:rgba(255,255,255,.05);--ic-fg:#fff;--ic-fg2:rgba(255,255,255,.70);--ic-border:rgba(255,255,255,.08);--ic-panel:rgba(10,16,40,.78);--ic-solid:var(--arv-surface-inset);';
const STYLES = `
.arv-ic{--ic-ph:rgba(17,24,39,.06);--ic-fg:#111827;--ic-fg2:rgba(0,0,0,.60);--ic-border:rgba(0,0,0,.08);--ic-panel:rgba(255,255,255,.80);--ic-solid:#E9EDF5;
  position:relative;box-sizing:border-box;width:100%;border-radius:20px;overflow:hidden;background:var(--ic-ph);isolation:isolate;-webkit-tap-highlight-color:transparent;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
@media (prefers-color-scheme:dark){.arv-ic{${DARK_VARS}}}
.dark .arv-ic{${DARK_VARS}}
.arv-ic *,.arv-ic *::before,.arv-ic *::after{box-sizing:border-box}
.arv-ic-frame{position:relative;width:100%;touch-action:pan-y;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.arv-ic-frame:focus-visible{outline:2px solid currentColor;outline-offset:-3px}
.arv-ic-track{position:absolute;inset:0;will-change:transform}
.arv-ic-slide{position:absolute;top:0;height:100%;width:100%;overflow:hidden}
.arv-ic-slidebox{position:relative;width:100%;overflow:hidden}
.arv-ic-img{display:block;width:100%;height:auto;max-height:min(70vh,560px);object-fit:contain;-webkit-user-drag:none;user-select:none;transition:opacity .24s ease}
.arv-ic-img--fill{position:absolute;inset:0;height:100%;max-height:none}
.arv-ic-open{position:absolute;inset:0;z-index:2;width:100%;height:100%;padding:0;border:0;background:transparent;cursor:zoom-in;border-radius:inherit}
.arv-ic-open:focus-visible{outline:2px solid #fff;outline-offset:-4px;box-shadow:inset 0 0 0 5px rgba(0,0,0,.45)}
.arv-ic-state{position:absolute;inset:0;z-index:3;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:16px;text-align:center;color:var(--ic-fg2);font-size:13px;line-height:1.4}
.arv-ic-state--solid{background:var(--ic-solid);color:var(--ic-fg);z-index:6}
.arv-ic-state strong{font-weight:600;color:var(--ic-fg)}
.arv-ic-spin{width:22px;height:22px;border-radius:50%;border:2px solid var(--ic-fg2);border-right-color:transparent;animation:arv-ic-spin .8s linear infinite}
@keyframes arv-ic-spin{to{transform:rotate(360deg)}}
.arv-ic-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:44px;min-height:44px;padding:0 14px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(8,12,30,.56);-webkit-backdrop-filter:blur(14px) saturate(140%);backdrop-filter:blur(14px) saturate(140%);color:#fff;font:500 13px/1 Inter,ui-sans-serif,system-ui,sans-serif;box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 2px 6px rgba(0,0,0,.28);cursor:pointer;touch-action:manipulation;transition:background-color .14s ease,opacity .14s ease,transform .14s ease}
.arv-ic-btn--icon{padding:0;width:44px}
.arv-ic-btn--soft{background:var(--ic-panel);color:var(--ic-fg);border-color:var(--ic-border);box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none}
@media (hover:hover){.arv-ic-btn:hover:not(:disabled){background:rgba(8,12,30,.74)}.arv-ic-btn--soft:hover:not(:disabled){background:var(--ic-panel);opacity:.85}}
.arv-ic-btn:active:not(:disabled){transform:scale(.96)}
.arv-ic-btn:disabled{opacity:.4;cursor:not-allowed}
.arv-ic-btn:focus-visible,.arv-ic-dot:focus-visible{outline:2px solid #fff;outline-offset:2px;box-shadow:0 0 0 5px rgba(0,0,0,.45)}
.arv-ic-btn--soft:focus-visible{outline-color:currentColor;box-shadow:none}
.arv-ic-pill{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:0 10px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(8,12,30,.56);-webkit-backdrop-filter:blur(14px) saturate(140%);backdrop-filter:blur(14px) saturate(140%);color:#fff;font-size:12px;font-weight:600;letter-spacing:.01em;box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 2px 6px rgba(0,0,0,.28)}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.arv-ic-btn,.arv-ic-pill{background:rgba(8,12,30,.84)}}
.arv-ic-top{position:absolute;top:12px;left:12px;right:12px;z-index:4;display:flex;justify-content:space-between;align-items:flex-start;gap:8px;pointer-events:none}
.arv-ic-top>*{pointer-events:auto}
.arv-ic-side{position:absolute;top:50%;z-index:4;transform:translateY(-50%)}
.arv-ic-side--l{left:10px}.arv-ic-side--r{right:10px}
.arv-ic-bottom{position:absolute;left:12px;right:12px;bottom:12px;z-index:4;display:flex;align-items:flex-end;justify-content:center;gap:8px;pointer-events:none}
.arv-ic-bottom>*{pointer-events:auto}
.arv-ic-actions{display:flex;gap:8px;margin-left:auto}
.arv-ic-dots{display:flex;align-items:center;padding:0 6px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(8,12,30,.56);-webkit-backdrop-filter:blur(14px) saturate(140%);backdrop-filter:blur(14px) saturate(140%)}
.arv-ic-dot{display:grid;place-items:center;width:20px;height:28px;padding:0;border:0;background:none;cursor:pointer;touch-action:manipulation}
.arv-ic-dot::before{content:"";width:6px;height:6px;border-radius:999px;background:rgba(255,255,255,.55);transition:width .16s ease,background-color .16s ease}
.arv-ic-dot[aria-current="true"]::before{width:16px;background:#fff}
.arv-ic-overlay{position:absolute;left:0;right:0;bottom:64px;z-index:3}
.arv-ic-sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
.arv-ic-fallback{padding:16px;border-radius:20px;background:var(--ic-ph);color:var(--ic-fg2);font:14px/1.4 Inter,system-ui,sans-serif;text-align:center}
.arv-ic-viewer{position:fixed;inset:0;z-index:1000;color:#fff;font-family:Inter,ui-sans-serif,system-ui,sans-serif;overscroll-behavior:contain}
.arv-ic-backdrop{position:absolute;inset:0;background:var(--arv-canvas)}
.arv-ic-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;cursor:zoom-in}
.arv-ic-stage[data-zoomed="true"]{cursor:grab}
.arv-ic-vimg{max-width:100%;max-height:100%;object-fit:contain;-webkit-user-drag:none;user-select:none;will-change:transform}
.arv-ic-vstate{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:rgba(255,255,255,.7);font-size:14px;text-align:center;padding:24px}
.arv-ic-vbar{position:absolute;left:0;right:0;z-index:3;display:flex;gap:8px;padding:0 12px;pointer-events:none}
.arv-ic-vbar>*{pointer-events:auto}
.arv-ic-vbar--top{top:0;padding-top:max(12px,env(safe-area-inset-top));justify-content:space-between;align-items:center}
.arv-ic-vbar--bottom{bottom:0;padding-bottom:max(12px,env(safe-area-inset-bottom));flex-wrap:wrap;justify-content:center;align-items:center}
.arv-ic-group{display:flex;align-items:center;gap:4px}
.arv-ic-vnav{position:absolute;top:50%;z-index:3;transform:translateY(-50%);display:none}
@media (min-width:640px){.arv-ic-vnav{display:inline-flex}}
@media (prefers-reduced-motion:reduce){.arv-ic *,.arv-ic-viewer *{animation:none!important;transition-duration:.01ms!important}}
`;
function ensureStyles() {
  if (!hasWindow) return;
  try {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = STYLES;
    document.head.appendChild(el);
  } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:106')(error); /* styling is best-effort */ }
}
ensureStyles();

/* ───────────────────────── small utilities ───────────────────────── */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isFn = (f) => typeof f === 'function';

// Tiny bounded LRU (Map keeps insertion order; get() refreshes recency).
class LRU {
  constructor(max) { this.max = max; this.map = new Map(); }
  get(k) {
    if (!this.map.has(k)) return undefined;
    const v = this.map.get(k);
    this.map.delete(k);
    this.map.set(k, v);
    return v;
  }
  has(k) { return this.map.has(k); }
  set(k, v) {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  delete(k) { this.map.delete(k); }
}

// Invokes a callback that may be sync or async; never throws, never leaves a
// rejected promise unhandled. Returns { ok, message } so callers know whether it succeeded.
async function invoke(fn, ...args) {
  try {
    await fn(...args);
    return { ok: true, message: '' };
  } catch (err) {
    return { ok: false, message: typeof err?.message === 'string' ? err.message : '' };
  }
}

function safeCall(fn, ...args) {
  if (!isFn(fn)) return;
  try {
    const r = fn(...args);
    if (r && isFn(r.then)) r.then(undefined, () => {});
  } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:150')(error); /* callbacks must never break the image experience */ }
}

let lastHaptic = 0;
function haptic(pattern = 8) {
  try {
    if (!hasWindow || !isFn(navigator.vibrate)) return;
    const now = Date.now();
    if (now - lastHaptic < 120) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    lastHaptic = now;
    navigator.vibrate(pattern);
  } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:162')(error); /* optional */ }
}

function scheduleIdle(cb, timeout = 2000) {
  if (!hasWindow) return () => {};
  if (isFn(window.requestIdleCallback)) {
    const id = window.requestIdleCallback(cb, { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(cb, 50);
  return () => clearTimeout(id);
}

function getConnection() {
  if (!hasWindow) return null;
  return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
}
// Only *known* constraints reduce work; unknown device info is never treated as "powerful".
function isConstrainedNetwork() {
  const c = getConnection();
  if (!c) return false;
  return Boolean(c.saveData) || c.effectiveType === 'slow-2g' || c.effectiveType === '2g';
}
function isLowEndDevice() {
  if (!hasWindow) return false;
  const mem = navigator.deviceMemory;
  const cores = navigator.hardwareConcurrency;
  return (typeof mem === 'number' && mem <= 2) || (typeof cores === 'number' && cores <= 2);
}

/* ───────────────────────── image normalisation ───────────────────────── */

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);/i;

function isSafeImageUrl(raw) {
  if (typeof raw !== 'string') return false;
  const url = raw.trim();
  if (!url || url.length > 8192) return false;
  if (SAFE_DATA_IMAGE.test(url)) return true;
  try {
    const u = new URL(url, hasWindow ? window.location.href : 'http://localhost/');
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'blob:';
  } catch {
    return false;
  }
}

// Original URLs are never modified (signed URLs stay valid). Invalid entries are dropped.
function normalizeImages(images) {
  if (!Array.isArray(images)) return [];
  const seen = new Map();
  const out = [];
  for (const item of images) {
    const raw = typeof item === 'string' ? item : item && item.url;
    if (!isSafeImageUrl(raw)) continue;
    const url = raw.trim();
    const n = (seen.get(url) || 0) + 1;
    seen.set(url, n);
    const obj = item && typeof item === 'object' ? item : {};
    out.push({
      id: n === 1 ? url : `${url}#${n}`,
      url,
      alt: typeof obj.alt === 'string' ? obj.alt.trim() : '',
      lowResUrl: isSafeImageUrl(obj.lowResUrl) ? obj.lowResUrl.trim() : '',
      aspect: Number(obj.width) > 0 && Number(obj.height) > 0 ? Number(obj.width) / Number(obj.height) : 0,
    });
  }
  return out;
}

function buildSrcSet(generator, url) {
  if (!isFn(generator) || !hasWindow) return {};
  try {
    const width = Math.max(100, Math.round(window.innerWidth / 100) * 100);
    const srcSet = generator(url, width);
    if (typeof srcSet !== 'string' || !srcSet.trim()) return {};
    return /\s\d+w\s*(?:,|$)/.test(srcSet)
      ? { srcSet, sizes: '(min-width: 768px) 640px, 100vw' }
      : { srcSet };
  } catch {
    return {};
  }
}

/* ───────────────────────── safe persistence ───────────────────────── */

function storageKey(postId) {
  if ((typeof postId !== 'string' && typeof postId !== 'number') || String(postId) === '') return null;
  return `${STORAGE_KEY_PREFIX}${encodeURIComponent(String(postId))}`;
}
function loadIndex(postId) {
  const key = storageKey(postId);
  if (!hasWindow || !key) return 0;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return 0;
    const { index } = JSON.parse(raw);
    return Number.isInteger(index) && index >= 0 ? index : 0;
  } catch {
    return 0;
  }
}
function pruneIndices(ls) {
  const keys = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k && k.startsWith(STORAGE_KEY_PREFIX)) keys.push(k);
  }
  if (keys.length <= MAX_STORED_INDICES) return;
  const entries = keys.map((k) => {
    let ts = 0;
    try { ts = Number(JSON.parse(ls.getItem(k)).timestamp) || 0; } catch { ts = 0; }
    return { k, ts };
  }).sort((a, b) => a.ts - b.ts);
  entries.slice(0, keys.length - MAX_STORED_INDICES).forEach((e) => ls.removeItem(e.k));
}
function saveIndex(postId, index) {
  const key = storageKey(postId);
  if (!hasWindow || !key) return;
  try {
    const ls = window.localStorage;
    if (!Number.isInteger(index) || index <= 0) {
      ls.removeItem(key); // index 0 is the default; keep storage small
      return;
    }
    ls.setItem(key, JSON.stringify({ index, timestamp: Date.now() }));
    pruneIndices(ls);
  } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:289')(error); /* storage can be unavailable or full: never crash */ }
}

/* ───────────────────────── moderation cache ───────────────────────── */

const moderationCache = new LRU(MODERATION_CACHE_MAX);
const moderationInflight = new Map();

function readModeration(url) {
  const e = moderationCache.get(url);
  if (!e) return null;
  if (Date.now() - e.ts > e.ttl) {
    moderationCache.delete(url);
    return null;
  }
  return e.status;
}
// Only a strict boolean is interpreted; anything else is "unavailable" (never "safe").
function requestModeration(url, check) {
  if (moderationInflight.has(url)) return moderationInflight.get(url);
  const p = (async () => {
    let status = 'unavailable';
    try {
      const result = await check(url);
      if (result === true) status = 'safe';
      else if (result === false) status = 'unsafe';
    } catch { status = 'unavailable'; }
    moderationCache.set(url, {
      status,
      ts: Date.now(),
      ttl: status === 'unavailable' ? MODERATION_UNAVAILABLE_TTL : MODERATION_TTL,
    });
    return status;
  })().finally(() => moderationInflight.delete(url));
  moderationInflight.set(url, p);
  return p;
}

/* ───────────────────────── scroll lock & background inerting ───────────────────────── */

let lockCount = 0;
let savedBody = null;
function lockScroll() {
  if (!hasWindow) return () => {};
  const b = document.body;
  if (lockCount === 0) {
    savedBody = { overflow: b.style.overflow, paddingRight: b.style.paddingRight };
    const gap = window.innerWidth - document.documentElement.clientWidth;
    b.style.overflow = 'hidden';
    if (gap > 0) b.style.paddingRight = `${gap}px`;
  }
  lockCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount -= 1;
    if (lockCount === 0 && savedBody) {
      b.style.overflow = savedBody.overflow;
      b.style.paddingRight = savedBody.paddingRight;
      savedBody = null;
    }
  };
}
function inertBackground(keep) {
  if (!hasWindow) return () => {};
  const changed = [];
  Array.from(document.body.children).forEach((el) => {
    if (el === keep || el.contains(keep)) return;
    if (el.matches('[data-sonner-toaster]') || el.querySelector('[data-sonner-toaster]')) return; // keep toasts reachable
    if (/^(SCRIPT|STYLE|LINK)$/.test(el.tagName)) return;
    changed.push({ el, inert: el.getAttribute('inert'), hidden: el.getAttribute('aria-hidden') });
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
  });
  return () => changed.forEach(({ el, inert, hidden }) => {
    if (inert === null) el.removeAttribute('inert'); else el.setAttribute('inert', inert);
    if (hidden === null) el.removeAttribute('aria-hidden'); else el.setAttribute('aria-hidden', hidden);
  });
}

/* ───────────────────────── hooks ───────────────────────── */

// Batched analytics. Contract preserved: onAnalytics('batch', { events }).
// Latest callback is read through a ref, so changing it never loses queued events.
function useAnalyticsBatcher(onAnalytics) {
  const cbRef = useRef(onAnalytics);
  const queue = useRef([]);
  const timer = useRef(null);
  useEffect(() => { cbRef.current = onAnalytics; }, [onAnalytics]);

  const flush = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!queue.current.length) return;
    const events = queue.current;
    queue.current = [];
    safeCall(cbRef.current, 'batch', { events });
  }, []);

  const push = useCallback((event, data) => {
    if (!isFn(cbRef.current)) return;
    queue.current.push({ event, data, timestamp: Date.now() });
    if (queue.current.length > ANALYTICS_QUEUE_MAX) queue.current.shift();
    if (queue.current.length >= ANALYTICS_BATCH) flush();
    else if (!timer.current) timer.current = setTimeout(flush, ANALYTICS_FLUSH_MS);
  }, [flush]);

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  return push;
}

// One real loader state machine shared by grid slides and the viewer.
// A retry remounts the LazyImage element (key = attempt) so the browser performs a new request;
// the original URL is never altered. Auto retries are bounded with fixed backoff.
function useImageLoader() {
  const [s, setS] = useState({ status: 'loading', attempt: 0, auto: 0 });
  useEffect(() => {
    if (s.status !== 'error' || s.auto >= MAX_AUTO_RETRIES) return undefined;
    const t = setTimeout(
      () => setS((p) => (p.status === 'error' ? { status: 'loading', attempt: p.attempt + 1, auto: p.auto + 1 } : p)),
      1000 * 2 ** s.auto,
    );
    return () => clearTimeout(t);
  }, [s.status, s.auto]);
  const onLoad = useCallback(() => setS((p) => (p.status === 'loaded' ? p : { ...p, status: 'loaded', auto: 0 })), []);
  const onError = useCallback(() => setS((p) => ({ ...p, status: 'error' })), []);
  const retry = useCallback(() => setS((p) => ({ status: 'loading', attempt: p.attempt + 1, auto: 0 })), []);
  return {
    status: s.status,
    attempt: s.attempt,
    retrying: s.status === 'error' && s.auto < MAX_AUTO_RETRIES,
    failed: s.status === 'error' && s.auto >= MAX_AUTO_RETRIES,
    onLoad, onError, retry,
  };
}

// Moderation for the image the user is currently viewing.
// Fails closed: an unavailable check is never recorded as "safe".
function useModeration(url, check, onUnsafe) {
  const [state, setState] = useState({ url: null, status: 'idle' });
  const [revealed, setRevealed] = useState(() => new Set());
  const warned = useRef(new Set());
  const unsafeRef = useRef(onUnsafe);
  useEffect(() => { unsafeRef.current = onUnsafe; }, [onUnsafe]);

  useEffect(() => {
    if (!url || !isFn(check)) return undefined;
    let current = true; // superseded when the viewed image changes
    const apply = (status) => {
      if (!current) return;
      setState({ url, status });
      if (status === 'unsafe' && !warned.current.has(url)) {
        warned.current.add(url);
        safeCall(unsafeRef.current);
      }
    };
    const cached = readModeration(url);
    if (cached) apply(cached);
    else {
      setState({ url, status: 'pending' });
      requestModeration(url, check).then(apply);
    }
    return () => { current = false; };
  }, [url, check]);

  const status = !isFn(check) ? 'idle' : state.url === url ? state.status : 'pending';
  const reveal = useCallback(() => setRevealed((p) => new Set(p).add(url)), [url]);
  return { status, revealed: revealed.has(url), reveal };
}

// Bounded, cancellable neighbour preloading (current ±, nearest first).
const preloaded = new LRU(hasWindow && navigator.deviceMemory ? clamp(navigator.deviceMemory * 10, 20, 80) : 40);
const preloadFailed = new LRU(60);

function usePreload(slides, index, active, lowPerf) {
  useEffect(() => {
    if (!active || !hasWindow) return undefined;
    const order = lowPerf ? [1] : [1, -1, 2];
    const targets = order
      .map((d) => slides[index + d])
      .filter((s) => s && !preloaded.has(s.url) && !preloadFailed.has(s.url))
      .map((s) => s.url);
    if (!targets.length) return undefined;
    let cancelled = false;
    let img = null;
    let cancelIdle = () => {};
    const next = () => {
      if (cancelled) return;
      const url = targets.shift();
      if (!url) return;
      img = new window.Image();
      img.decoding = 'async';
      img.onload = () => { preloaded.set(url, true); cancelIdle = scheduleIdle(next); };
      img.onerror = () => { preloadFailed.set(url, true); cancelIdle = scheduleIdle(next); };
      img.src = url;
    };
    cancelIdle = scheduleIdle(next);
    return () => {
      cancelled = true;
      cancelIdle();
      if (img) { img.onload = null; img.onerror = null; }
    };
  }, [slides, index, active, lowPerf]);
}

/* ───────────────────────── presentational pieces ───────────────────────── */

// One image renderer used by BOTH single and multi-image cards (same loading,
// retry, error, alt-text and sizing behaviour).
const SlideImage = React.memo(function SlideImage({ slide, label, fill, srcSetGenerator, onLoaded, onFailed, cover }) {
  const L = useImageLoader();
  const [detectedAspect, setDetectedAspect] = useState(null);
  useEffect(() => { if (L.status === 'loaded') onLoaded(slide); }, [L.status, slide, onLoaded]);
  useEffect(() => { if (L.failed) onFailed(slide); }, [L.failed, slide, onFailed]);
  const extras = useMemo(() => buildSrcSet(srcSetGenerator, slide.url), [srcSetGenerator, slide.url]);
  const loaded = L.status === 'loaded';
  const effectiveAspect = slide.aspect || detectedAspect;
  const boxStyle = fill
    ? { height: '100%' }
    : effectiveAspect
      ? { aspectRatio: effectiveAspect, maxHeight: 'min(70vh, 560px)' }
      : { aspectRatio: '4 / 3', minHeight: '180px' };

  const captureDimensionsAndLoad = useCallback((el) => {
    if (el && el.naturalWidth > 0 && el.naturalHeight > 0 && !slide.aspect) {
      const clamped = Math.min(1.9, Math.max(0.6, el.naturalWidth / el.naturalHeight));
      setDetectedAspect((prev) => (prev === clamped ? prev : clamped));
    }
    L.onLoad();
  }, [L, slide.aspect]);

  return (
    <div className="arv-ic-slidebox" style={boxStyle}>
      {!loaded && slide.lowResUrl && !L.failed && (
        <LazyImage src={slide.lowResUrl} alt="" aria-hidden="true" draggable={false} loading="eager" fallback={null} className="arv-ic-img arv-ic-img--fill" />
      )}
      {!L.failed && (
        <LazyImage
          key={L.attempt}
          ref={(el) => { if (el && !loaded && el.complete && el.naturalWidth > 0) captureDimensionsAndLoad(el); }}
          src={slide.url}
          {...extras}
          alt={slide.alt || label}
          draggable={false}
          decoding="async"
          loading={fill ? 'eager' : 'lazy'}
          fallback={null}
          className={`arv-ic-img${fill ? ' arv-ic-img--fill' : ''}`}
          style={{ opacity: loaded ? 1 : 0, ...(fill ? null : { height: '100%', maxHeight: 'min(70vh, 560px)' }) }}
          onLoad={(e) => captureDimensionsAndLoad(e?.currentTarget || e?.target)}
          onError={L.onError}
        />
      )}
      {L.status === 'loading' && (
        <div className="arv-ic-state" role="status">
          <span className="arv-ic-spin" aria-hidden="true" />
          <span className="arv-ic-sr">Loading photo</span>
        </div>
      )}
      {L.status === 'error' && L.retrying && (
        <div className="arv-ic-state" role="status">
          <span className="arv-ic-spin" aria-hidden="true" />
          <span>Retrying…</span>
        </div>
      )}
      {L.failed && (
        <div className="arv-ic-state" role="alert" data-ctl="">
          <AlertCircle size={26} aria-hidden="true" />
          <strong>Couldn&rsquo;t load this photo</strong>
          <button type="button" className="arv-ic-btn arv-ic-btn--soft" data-ctl="" onClick={L.retry}>
            <RefreshCw size={15} aria-hidden="true" /> Retry
          </button>
        </div>
      )}
      {cover && (
        <div className="arv-ic-state arv-ic-state--solid" role="group" aria-label="Sensitive content warning" data-ctl="">
          <ShieldAlert size={26} aria-hidden="true" />
          <strong>Sensitive content</strong>
          <span>This photo may contain sensitive content.</span>
          <button type="button" className="arv-ic-btn arv-ic-btn--soft" data-ctl="" onClick={cover.reveal}>Show photo</button>
        </div>
      )}
    </div>
  );
});

function Dots({ total, index, onSelect }) {
  const start = total > MAX_DOTS ? clamp(index - Math.floor(MAX_DOTS / 2), 0, total - MAX_DOTS) : 0;
  const count = Math.min(total, MAX_DOTS);
  return (
    <div className="arv-ic-dots" role="group" aria-label="Choose photo" data-ctl="">
      {Array.from({ length: count }, (_, k) => start + k).map((i) => (
        <button
          key={i}
          type="button"
          className="arv-ic-dot"
          aria-label={`Go to photo ${i + 1} of ${total}`}
          aria-current={i === index ? 'true' : undefined}
          onClick={() => onSelect(i)}
        />
      ))}
    </div>
  );
}

function ViewerImage({ slide, label, imgRef, scale, x, y, srcSetGenerator, onLoaded, cover }) {
  const L = useImageLoader();
  useEffect(() => { if (L.status === 'loaded') onLoaded(); }, [L.status, onLoaded]);
  const extras = useMemo(() => buildSrcSet(srcSetGenerator, slide.url), [srcSetGenerator, slide.url]);
  if (cover) {
    return (
      <div className="arv-ic-vstate" role="group" aria-label="Sensitive content warning">
        <ShieldAlert size={30} aria-hidden="true" />
        <strong>Sensitive content</strong>
        <span>This photo may contain sensitive content.</span>
        <button type="button" className="arv-ic-btn" onClick={cover.reveal}>Show photo</button>
      </div>
    );
  }
  return (
    <>
      {!L.failed && (
        <motion.img
          key={L.attempt}
          ref={imgRef}
          src={slide.url}
          {...extras}
          alt={slide.alt || label}
          draggable={false}
          className="arv-ic-vimg"
          style={{ scale, x, y, opacity: L.status === 'loaded' ? 1 : 0, transition: 'opacity .2s ease' }}
          onLoad={L.onLoad}
          onError={L.onError}
        />
      )}
      {L.status !== 'loaded' && !L.failed && (
        <div className="arv-ic-vstate" role="status">
          <span className="arv-ic-spin" style={{ borderColor: 'var(--arv-text-on-media-muted)', borderRightColor: 'transparent' }} aria-hidden="true" />
          <span className="arv-ic-sr">{L.retrying ? 'Retrying photo' : 'Loading photo'}</span>
        </div>
      )}
      {L.failed && (
        <div className="arv-ic-vstate" role="alert">
          <AlertCircle size={30} aria-hidden="true" />
          <span>Couldn&rsquo;t load this photo.</span>
          <button type="button" className="arv-ic-btn" onClick={L.retry}>
            <RefreshCw size={15} aria-hidden="true" /> Retry
          </button>
        </div>
      )}
    </>
  );
}

const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const isEditable = (el) => Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));

// Fullscreen viewer. Gesture ownership: ONE pointer-event system on the stage
// (pinch, pan, double-tap zoom, swipe-to-navigate, pull-to-close). No competing
// drag/touch handlers.
function Viewer({ slide, label, index, total, onClose, onStep, canStep, actions, onZoomEvent, srcSetGenerator, cover, onFirstLoad, reduced }) {
  const dialogRef = useRef(null);
  const stageRef = useRef(null);
  const imgRef = useRef(null);
  const closeRef = useRef(null);
  const scale = useMotionValue(1);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const backdropOpacity = useTransform(y, (v) => 1 - clamp(Math.abs(v) / 400, 0, 0.6));
  const [zoom, setZoom] = useState({ atMin: true, atMax: false });
  const g = useRef({ pointers: new Map(), mode: 'none', start: null, pinch: null, lastTap: { t: 0, x: 0, y: 0 } });
  const latest = useRef({});
  latest.current = { onClose, onStep, index, total, reduced };

  // dialog lifecycle: focus, scroll lock, inert background, restore
  useEffect(() => {
    const prev = document.activeElement;
    const unlock = lockScroll();
    const uninert = inertBackground(dialogRef.current);
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      uninert();
      unlock();
      if (prev && isFn(prev.focus) && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => scale.on('change', (v) => setZoom((p) => {
    const next = { atMin: v <= 1.001, atMax: v >= MAX_ZOOM - 0.001 };
    return p.atMin === next.atMin && p.atMax === next.atMax ? p : next;
  })), [scale]);

  const stopMotion = useCallback(() => { scale.stop(); x.stop(); y.stop(); }, [scale, x, y]);

  // reset zoom whenever the displayed image changes
  useEffect(() => { stopMotion(); scale.set(1); x.set(0); y.set(0); }, [slide.id, scale, x, y, stopMotion]);

  const boundsFor = useCallback((s) => {
    const st = stageRef.current; const im = imgRef.current;
    if (!st || !im) return { mx: 0, my: 0 };
    return {
      mx: Math.max(0, (im.offsetWidth * s - st.clientWidth) / 2),
      my: Math.max(0, (im.offsetHeight * s - st.clientHeight) / 2),
    };
  }, []);

  const apply = useCallback((ns, tx, ty, animated) => {
    const s = clamp(ns, 1, MAX_ZOOM);
    const { mx, my } = boundsFor(s);
    const cx = s <= 1.001 ? 0 : clamp(tx, -mx, mx);
    const cy = s <= 1.001 ? 0 : clamp(ty, -my, my);
    if (animated && !latest.current.reduced) {
      const t = { duration: 0.2, ease: 'easeOut' };
      animate(scale, s, t); animate(x, cx, t); animate(y, cy, t);
    } else { scale.set(s); x.set(cx); y.set(cy); }
  }, [boundsFor, scale, x, y]);

  const zoomAt = useCallback((ns, px, py, animated) => {
    const s = scale.get();
    const target = clamp(ns, 1, MAX_ZOOM);
    const cpx = (px - x.get()) / s; const cpy = (py - y.get()) / s;
    apply(target, px - cpx * target, py - cpy * target, animated);
  }, [apply, scale, x, y]);

  const rel = (e) => {
    const r = stageRef.current.getBoundingClientRect();
    return { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
  };

  const settle = useCallback((toZero) => {
    const t = latest.current.reduced ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 30 };
    if (toZero.x) animate(x, 0, t);
    if (toZero.y) animate(y, 0, t);
  }, [x, y]);

  const onPointerDown = (e) => {
    if (e.button > 0) return;
    const st = g.current;
    try { stageRef.current.setPointerCapture(e.pointerId); } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:737')(error); /* ignore */ }
    st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stopMotion();
    if (st.pointers.size === 2) {
      const [a, b] = Array.from(st.pointers.values());
      const r = stageRef.current.getBoundingClientRect();
      st.pinch = {
        d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: scale.get(), tx: x.get(), ty: y.get(),
        mx: (a.x + b.x) / 2 - (r.left + r.width / 2), my: (a.y + b.y) / 2 - (r.top + r.height / 2),
      };
      st.mode = 'pinch';
    } else if (st.pointers.size === 1) {
      const p = rel(e);
      st.start = { x: e.clientX, y: e.clientY, tx: x.get(), ty: y.get(), t: Date.now(), px: p.x, py: p.y, lx: e.clientX, ly: e.clientY, lt: Date.now(), vx: 0, vy: 0, onStage: e.target === stageRef.current };
      st.mode = 'pending';
    }
  };

  const onPointerMove = (e) => {
    const st = g.current;
    if (!st.pointers.has(e.pointerId)) return;
    st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (st.mode === 'pinch' && st.pointers.size >= 2) {
      const [a, b] = Array.from(st.pointers.values());
      const r = stageRef.current.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - (r.left + r.width / 2); const my = (a.y + b.y) / 2 - (r.top + r.height / 2);
      const ns = clamp(st.pinch.s * (Math.hypot(a.x - b.x, a.y - b.y) / st.pinch.d), 1, MAX_ZOOM);
      const cpx = (st.pinch.mx - st.pinch.tx) / st.pinch.s; const cpy = (st.pinch.my - st.pinch.ty) / st.pinch.s;
      apply(ns, mx - cpx * ns, my - cpy * ns, false);
      return;
    }
    const s0 = st.start;
    if (!s0 || st.pointers.size !== 1) return;
    const dx = e.clientX - s0.x; const dy = e.clientY - s0.y;
    const now = Date.now(); const dt = Math.max(1, now - s0.lt);
    s0.vx = (e.clientX - s0.lx) / dt; s0.vy = (e.clientY - s0.ly) / dt; s0.lx = e.clientX; s0.ly = e.clientY; s0.lt = now;
    if (st.mode === 'pending' && Math.hypot(dx, dy) > 10) {
      if (scale.get() > 1.001) st.mode = 'pan';
      else if (Math.abs(dx) > Math.abs(dy)) st.mode = latest.current.total > 1 ? 'swipe' : 'none';
      else st.mode = dy > 0 ? 'pull' : 'none';
    }
    if (st.mode === 'pan') apply(scale.get(), s0.tx + dx, s0.ty + dy, false);
    else if (st.mode === 'swipe') {
      const { index: i, total: n } = latest.current;
      x.set(dx * ((i === 0 && dx > 0) || (i === n - 1 && dx < 0) ? 0.3 : 1));
    } else if (st.mode === 'pull') y.set(Math.max(0, dy));
  };

  const endPointer = (e, cancelled) => {
    const st = g.current;
    if (!st.pointers.has(e.pointerId)) return;
    st.pointers.delete(e.pointerId);
    try { stageRef.current.releasePointerCapture(e.pointerId); } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:789')(error); /* ignore */ }
    if (st.mode === 'pinch') {
      if (st.pointers.size < 2) { st.mode = 'ignore'; if (scale.get() < 1.02) apply(1, 0, 0, true); }
      if (st.pointers.size === 0) st.mode = 'none';
      return;
    }
    if (st.pointers.size > 0) return;
    const s0 = st.start; const mode = st.mode;
    st.start = null; st.mode = 'none';
    if (!s0) return;
    const dx = e.clientX - s0.x; const dy = e.clientY - s0.y;
    if (mode === 'swipe') {
      const commit = !cancelled && (Math.abs(dx) > 60 || Math.abs(s0.vx) > 0.5);
      if (commit && latest.current.onStep(dx < 0 ? 1 : -1)) { stopMotion(); x.set(0); } else settle({ x: true });
    } else if (mode === 'pull') {
      if (!cancelled && (dy > 120 || s0.vy > 0.6)) latest.current.onClose(); else settle({ y: true });
    } else if (mode === 'pending' && !cancelled) {
      const now = Date.now(); const lt = st.lastTap;
      if (now - lt.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 30) {
        st.lastTap = { t: 0, x: 0, y: 0 };
        if (scale.get() > 1.05) apply(1, 0, 0, true); else zoomAt(2.5, s0.px, s0.py, true);
      } else {
        st.lastTap = { t: now, x: e.clientX, y: e.clientY };
        if (s0.onStage && scale.get() <= 1.01) latest.current.onClose(); // tap on empty backdrop closes
      }
    }
  };

  const onWheel = (e) => { const p = rel(e); zoomAt(scale.get() * (e.deltaY < 0 ? 1.12 : 1 / 1.12), p.x, p.y, false); };

  const zoomIn = () => { zoomAt(scale.get() * 1.5, 0, 0, true); onZoomEvent('in'); };
  const zoomOut = () => { zoomAt(scale.get() / 1.5, 0, 0, true); onZoomEvent('out'); };
  const resetZoom = () => apply(1, 0, 0, true);

  // keyboard: Escape, arrows, zoom, Tab focus trap
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Tab') {
        const nodes = Array.from(dialogRef.current?.querySelectorAll(FOCUSABLE) || []).filter((n) => n.offsetParent !== null || n === document.activeElement);
        if (!nodes.length) { e.preventDefault(); return; }
        const first = nodes[0]; const last = nodes[nodes.length - 1];
        if (!dialogRef.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); latest.current.onClose(); return; }
      if (isEditable(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowLeft') latest.current.onStep(-1);
      else if (e.key === 'ArrowRight') latest.current.onStep(1);
      else if (e.key === '+' || e.key === '=') zoomAt(scale.get() * 1.5, 0, 0, true);
      else if (e.key === '-') zoomAt(scale.get() / 1.5, 0, 0, true);
      else if (e.key === '0') apply(1, 0, 0, true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [zoomAt, apply, scale]);

  // keep the image inside bounds when the viewport changes
  useEffect(() => {
    const onResize = () => apply(scale.get(), x.get(), y.get(), false);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => { window.removeEventListener('resize', onResize); window.removeEventListener('orientationchange', onResize); };
  }, [apply, scale, x, y]);

  const fade = reduced ? { duration: 0 } : { duration: 0.2 };
  return createPortal(
    <motion.div
      ref={dialogRef}
      className="arv-ic-viewer"
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={fade}
    >
      <motion.div className="arv-ic-backdrop" style={{ opacity: backdropOpacity, backgroundColor: tokens.color.bg.darkDeep }} aria-hidden="true" />
      <div
        ref={stageRef}
        className="arv-ic-stage"
        data-zoomed={!zoom.atMin}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endPointer(e, false)}
        onPointerCancel={(e) => endPointer(e, true)}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <ViewerImage key={slide.id} slide={slide} label={label} imgRef={imgRef} scale={scale} x={x} y={y} srcSetGenerator={srcSetGenerator} onLoaded={onFirstLoad} cover={cover} />
      </div>

      <div className="arv-ic-vbar arv-ic-vbar--top">
        {total > 1 ? <span className="arv-ic-pill" aria-hidden="true">{index + 1} / {total}</span> : <span />}
        <button ref={closeRef} type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={onClose} aria-label="Close viewer" title="Close">
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      {total > 1 && canStep.prev && (
        <button type="button" className="arv-ic-btn arv-ic-btn--icon arv-ic-vnav" style={{ left: 16 }} onClick={() => onStep(-1)} aria-label="Previous photo" title="Previous">
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
      )}
      {total > 1 && canStep.next && (
        <button type="button" className="arv-ic-btn arv-ic-btn--icon arv-ic-vnav" style={{ right: 16 }} onClick={() => onStep(1)} aria-label="Next photo" title="Next">
          <ChevronRight size={22} aria-hidden="true" />
        </button>
      )}

      <div className="arv-ic-vbar arv-ic-vbar--bottom">
        <div className="arv-ic-group">
          <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={zoomOut} disabled={zoom.atMin} aria-label="Zoom out" title="Zoom out"><ZoomOut size={20} aria-hidden="true" /></button>
          <button type="button" className="arv-ic-btn" onClick={resetZoom} disabled={zoom.atMin} aria-label="Reset zoom">Reset</button>
          <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={zoomIn} disabled={zoom.atMax} aria-label="Zoom in" title="Zoom in"><ZoomIn size={20} aria-hidden="true" /></button>
        </div>
        <div className="arv-ic-group">
          {actions.like && <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={actions.like} aria-label="Like photo" title="Like"><Heart size={20} aria-hidden="true" /></button>}
          {actions.save && <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={actions.save} aria-label="Save photo" title="Save"><Save size={20} aria-hidden="true" /></button>}
          {actions.report && <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={actions.report} aria-label="Report photo" title="Report"><Flag size={20} aria-hidden="true" /></button>}
          {actions.share && <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={actions.share} aria-label="Share photo" title="Share"><Share2 size={20} aria-hidden="true" /></button>}
          {actions.download && <button type="button" className="arv-ic-btn arv-ic-btn--icon" onClick={actions.download} aria-label="Download photo" title="Download"><Download size={20} aria-hidden="true" /></button>}
        </div>
      </div>
      <div className="arv-ic-sr" role="status" aria-live="polite">Photo {index + 1} of {total}</div>
    </motion.div>,
    document.body,
  );
}

/* ───────────────────────── download helpers ───────────────────────── */

const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
};

/* ───────────────────────── main component ───────────────────────── */

const ImageCard = React.memo(function ImageCard({
  images, onDoubleTap, onLike, onLongPress, onSave, onReport, onShare, onDownload,
  onAnalytics, onModerationCheck, onPerformanceMetric, postId, srcSetGenerator, overlay,
  disableReactions = false, disableSave = false, disableShare = false, disableDownload = false,
}) {
  const slides = useMemo(() => normalizeImages(images), [images]);
  const total = slides.length;
  const multi = total > 1;
  const reduced = Boolean(useReducedMotion());
  const lowPerf = useMemo(() => isLowEndDevice(), []);
  const push = useAnalyticsBatcher(onAnalytics);

  // latest props, read by stable handlers (prevents stale closures)
  const cb = useRef({});
  cb.current = { onDoubleTap, onLike, onLongPress, onSave, onReport, onShare, onDownload, onPerformanceMetric, onModerationCheck, srcSetGenerator };

  const [currentIndex, setCurrentIndex] = useState(() => loadIndex(postId));
  const index = total ? clamp(currentIndex, 0, total - 1) : 0;
  const indexRef = useRef(index);
  const totalRef = useRef(total);
  const slidesRef = useRef(slides);
  indexRef.current = index;
  totalRef.current = total;
  slidesRef.current = slides;
  useEffect(() => { if (index !== currentIndex) setCurrentIndex(index); }, [index, currentIndex]);
  const current = slides[index];

  // persist the index when leaving / hiding (not on every change)
  useEffect(() => {
    const save = () => saveIndex(postId, indexRef.current);
    const onHide = () => { if (document.visibilityState === 'hidden') save(); };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHide);
      save();
    };
  }, [postId]);

  const [viewerOpen, setViewerOpen] = useState(false);
  const [inView, setInView] = useState(true);
  const [netConstrained, setNetConstrained] = useState(() => isConstrainedNetwork());
  const [frameW, setFrameW] = useState(0);
  const frameRef = useRef(null);
  const containerRef = useRef(null);
  const x = useMotionValue(0);
  const placedRef = useRef(false);

  useEffect(() => { ensureStyles(); }, []);
  useEffect(() => {
    const c = getConnection();
    if (!c || !isFn(c.addEventListener)) return undefined;
    const update = () => setNetConstrained(isConstrainedNetwork());
    c.addEventListener('change', update);
    return () => c.removeEventListener('change', update);
  }, []);

  /* ── navigation ── */
  const step = useCallback((delta) => {
    const n = indexRef.current + delta;
    if (n < 0 || n >= totalRef.current) return false;
    indexRef.current = n; // synchronous: a single gesture can never navigate twice
    setCurrentIndex(n);
    push('swipe', { direction: delta < 0 ? 'prev' : 'next', postId });
    haptic(5);
    return true;
  }, [push, postId]);
  const goTo = useCallback((i) => {
    if (i < 0 || i >= totalRef.current || i === indexRef.current) return;
    indexRef.current = i;
    setCurrentIndex(i);
  }, []);

  /* ── impressions, view duration, render metric ── */
  const docVisRef = useRef(true);
  const inViewRef = useRef(true);
  const viewRef = useRef(null);
  const impressed = useRef(new Set());
  const renderStart = useRef(new Map());
  const loadedAt = useRef(new Map());
  const measured = useRef(new Set());
  const metric = useCallback((name, value) => safeCall(cb.current.onPerformanceMetric, name, Math.round(value)), []);

  const endView = useCallback(() => {
    const v = viewRef.current;
    if (!v) return;
    viewRef.current = null;
    const duration = Math.round(performance.now() - v.start);
    if (duration >= 250) push('image_view_duration', { postId, imageIndex: v.index, duration });
  }, [push, postId]);

  const syncView = useCallback(() => {
    const want = inViewRef.current && docVisRef.current && totalRef.current > 0 ? indexRef.current : -1;
    const cur = viewRef.current;
    if (cur && cur.index === want) return;
    endView();
    if (want < 0) return;
    const now = performance.now();
    viewRef.current = { index: want, start: now };
    const s = slidesRef.current[want];
    if (s && !impressed.current.has(s.id)) {
      impressed.current.add(s.id);
      renderStart.current.set(s.id, now);
      push('image_impression', { postId, imageIndex: want });
      if (loadedAt.current.has(s.id) && !measured.current.has(s.id)) {
        measured.current.add(s.id);
        metric('image_render', 0); // already rendered when it became visible
      }
    }
  }, [endView, push, postId, metric]);

  useEffect(() => {
    docVisRef.current = document.visibilityState !== 'hidden';
    const onVis = () => { docVisRef.current = document.visibilityState !== 'hidden'; syncView(); };
    document.addEventListener('visibilitychange', onVis);
    let io = null;
    const el = containerRef.current;
    if (el && typeof window.IntersectionObserver === 'function') {
      inViewRef.current = false;
      io = new window.IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        const vis = Boolean(e && e.isIntersecting);
        inViewRef.current = vis;
        setInView(vis);
        syncView();
      }, { threshold: 0.5 });
      io.observe(el);
    } else { inViewRef.current = true; syncView(); }
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (io) io.disconnect();
      endView();
    };
  }, [syncView, endView]);
  useEffect(() => { syncView(); }, [index, total, syncView]);

  const onSlideLoaded = useCallback((slide) => {
    const now = performance.now();
    loadedAt.current.set(slide.id, now);
    const i = slidesRef.current.findIndex((s) => s.id === slide.id);
    push('image_load', { postId, imageIndex: i });
    const start = renderStart.current.get(slide.id);
    if (start !== undefined && !measured.current.has(slide.id)) {
      measured.current.add(slide.id);
      metric('image_render', now - start); // visible → rendered
    }
  }, [push, postId, metric]);
  const onSlideFailed = useCallback((slide) => {
    const i = slidesRef.current.findIndex((s) => s.id === slide.id);
    push('image_error', { postId, imageIndex: i, url: slide.url });
  }, [push, postId]);

  /* ── preload + moderation ── */
  usePreload(slides, index, multi && inView && !netConstrained, lowPerf);
  const hasModeration = isFn(onModerationCheck);
  const check = useMemo(() => (hasModeration ? (u) => cb.current.onModerationCheck(u) : null), [hasModeration]);
  const onUnsafe = useCallback(() => toast.warning('Image may contain sensitive content'), []);
  const mod = useModeration(current ? current.url : null, check, onUnsafe);
  const covered = mod.status === 'unsafe' && !mod.revealed;

  /* ── actions (every callback is isolated; success is never assumed) ── */
  const canLike = !disableReactions && (isFn(onLike) || isFn(onDoubleTap));
  const canSave = !disableSave && isFn(onSave);
  const canReport = isFn(onReport);
  const canShare = !disableShare && (isFn(onShare) || (hasWindow && isFn(navigator.share)));
  const busy = useRef({ like: false, save: false, report: false, share: false });
  const dl = useRef({ busy: false, ctrl: null, urls: new Set(), timers: new Set() });
  useEffect(() => {
    const d = dl.current;
    return () => {
      if (d.ctrl) d.ctrl.abort();
      d.timers.forEach(clearTimeout);
      d.urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const runAction = useCallback(async (key, fn, event, payload, failMsg) => {
    if (busy.current[key]) return;
    busy.current[key] = true;
    const res = await invoke(fn);
    busy.current[key] = false;
    if (res.ok) { push(event, payload); haptic(key === 'like' ? 10 : 5); }
    else toast.error(res.message || failMsg);
  }, [push]);

  const handleLike = useCallback((idx) => {
    if (!canLike) return;
    const run = isFn(cb.current.onLike) ? () => cb.current.onLike(idx) : () => cb.current.onDoubleTap(idx);
    runAction('like', run, 'like', { postId, imageIndex: idx }, "Couldn't register your like");
  }, [canLike, runAction, postId]);
  const handleDoubleTap = useCallback((idx) => {
    if (!canLike) return;
    const run = isFn(cb.current.onDoubleTap) ? () => cb.current.onDoubleTap(idx) : () => cb.current.onLike(idx);
    runAction('like', run, 'like', { postId, imageIndex: idx }, "Couldn't register your like");
  }, [canLike, runAction, postId]);
  const handleSave = useCallback((url) => {
    if (!isFn(cb.current.onSave) || disableSave) {
      toast.info('Saving is unavailable here');
      return;
    }
    if (!isSafeImageUrl(url)) return;
    runAction('save', () => cb.current.onSave(url), 'save', { postId, imageUrl: url }, "Couldn't save this photo");
  }, [disableSave, runAction, postId]);
  const handleReport = useCallback((url) => {
    if (!isFn(cb.current.onReport)) {
      toast.info('Reporting is unavailable here');
      return;
    }
    if (!isSafeImageUrl(url)) return;
    runAction('report', () => cb.current.onReport(url), 'report', { postId, imageUrl: url }, "Couldn't send your report");
  }, [runAction, postId]);
  const handleShare = useCallback(async (url) => {
    if (!canShare || !isSafeImageUrl(url) || busy.current.share) return;
    busy.current.share = true;
    try {
      if (isFn(cb.current.onShare)) {
        const res = await invoke(cb.current.onShare, url);
        if (res.ok) push('share', { postId, imageUrl: url });
        else toast.error(res.message || "Couldn't share this photo");
      } else {
        await navigator.share({ url });
        push('share', { postId, imageUrl: url });
      }
      haptic(5);
    } catch (err) {
      if (!err || err.name !== 'AbortError') toast.error("Couldn't open sharing"); // cancelling is not an error
    } finally { busy.current.share = false; }
  }, [canShare, push, postId]);

  const handleDownload = useCallback(async (slide, idx) => {
    if (disableDownload || !slide) return;
    const url = slide.url;
    if (isFn(cb.current.onDownload)) {
      const res = await invoke(cb.current.onDownload, url);
      if (res.ok) { push('download', { postId, imageUrl: url }); haptic(5); }
      else toast.error(res.message || "Couldn't start the download");
      return;
    }
    const d = dl.current;
    if (d.busy) return;
    d.busy = true;
    const ctrl = new AbortController();
    d.ctrl = ctrl;
    try {
      const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit' });
      if (!res.ok) throw new Error('bad response');
      if (Number(res.headers.get('content-length')) > MAX_DOWNLOAD_BYTES) throw new Error('too large');
      const blob = await res.blob();
      if (blob.size > MAX_DOWNLOAD_BYTES || !/^image\//.test(blob.type)) throw new Error('unsupported');
      const ext = MIME_EXT[blob.type] || blob.type.split('/')[1].replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'jpg';
      const safePost = String(postId ?? 'post').replace(/[^\w-]/g, '').slice(0, 40) || 'post';
      const blobUrl = URL.createObjectURL(blob);
      d.urls.add(blobUrl);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `arvdoul-${safePost}-${idx + 1}.${ext}`;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      const t = setTimeout(() => { URL.revokeObjectURL(blobUrl); d.urls.delete(blobUrl); d.timers.delete(t); }, 30000);
      d.timers.add(t);
      toast.success('Download started');
      push('download', { postId, imageUrl: url });
      haptic(5);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      // Direct download is not possible (e.g. CORS): open the image instead and say so.
      let opened = null;
      try { opened = window.open(url, '_blank', 'noopener,noreferrer'); } catch { opened = null; }
      toast.info(opened ? "Couldn't download directly. The photo opened in a new tab; save it from there." : "Couldn't download this photo.");
    } finally {
      d.busy = false;
      if (d.ctrl === ctrl) d.ctrl = null;
    }
  }, [disableDownload, push, postId]);

  /* ── viewer ── */
  const openedAt = useRef(0);
  const openViewer = useCallback(() => {
    if (!totalRef.current) return;
    openedAt.current = performance.now();
    setViewerOpen(true);
    push('modal_open', { postId, imageIndex: indexRef.current });
  }, [push, postId]);
  const closeViewer = useCallback(() => {
    setViewerOpen(false);
    push('modal_close', { postId });
  }, [push, postId]);
  const onViewerLoaded = useCallback(() => {
    if (!openedAt.current) return;
    metric('modal_open', performance.now() - openedAt.current);
    openedAt.current = 0;
  }, [metric]);

  /* ── gallery + tap gestures (single pointer-event system for the card) ── */
  const gs = useRef({ id: null, mode: 'idle', sx: 0, sy: 0, lx: 0, lt: 0, vx: 0, lp: null, open: null, lastTap: { t: 0, x: 0, y: 0 } });
  useEffect(() => {
    const g = gs.current;
    return () => { clearTimeout(g.lp); clearTimeout(g.open); };
  }, []);
  useEffect(() => {
    if (!multi) return undefined;
    const el = frameRef.current;
    if (!el) return undefined;
    setFrameW(el.clientWidth);
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(() => setFrameW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [multi]);
  useEffect(() => {
    if (!multi || !frameW) return undefined;
    const target = -index * frameW;
    if (gs.current.mode === 'swipe') return undefined;
    if (reduced || !placedRef.current) { x.set(target); placedRef.current = true; return undefined; }
    const c = animate(x, target, { type: 'spring', stiffness: 300, damping: 30 });
    return () => c.stop();
  }, [index, frameW, multi, reduced, x]);

  const likesOn = canLike;
  const onPointerDown = (e) => {
    const g = gs.current;
    if (e.button > 0 || g.id !== null || (e.target.closest && e.target.closest('[data-ctl]'))) return;
    g.id = e.pointerId; g.mode = 'pending'; g.sx = e.clientX; g.sy = e.clientY; g.lx = e.clientX; g.lt = Date.now(); g.vx = 0;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:1257')(error); /* ignore */ }
    if (isFn(cb.current.onLongPress)) {
      clearTimeout(g.lp);
      g.lp = setTimeout(() => {
        if (g.mode !== 'pending') return;
        g.mode = 'long'; // a long press suppresses the tap that follows
        safeCall(cb.current.onLongPress, indexRef.current);
        push('long_press', { postId, imageIndex: indexRef.current });
        haptic(15);
      }, LONG_PRESS_MS);
    }
  };
  const onPointerMove = (e) => {
    const g = gs.current;
    if (e.pointerId !== g.id) return;
    const dx = e.clientX - g.sx; const dy = e.clientY - g.sy;
    if (g.mode === 'pending' && Math.hypot(dx, dy) > 10) {
      clearTimeout(g.lp);
      if (multi && Math.abs(dx) > Math.abs(dy)) { g.mode = 'swipe'; x.stop(); } else g.mode = 'scroll';
    }
    if (g.mode === 'swipe') {
      const now = Date.now();
      g.vx = (e.clientX - g.lx) / Math.max(1, now - g.lt); g.lx = e.clientX; g.lt = now;
      const edge = (indexRef.current === 0 && dx > 0) || (indexRef.current === totalRef.current - 1 && dx < 0);
      x.set(-indexRef.current * frameW + dx * (edge ? 0.35 : 1));
    }
  };
  const finishPointer = (e, cancelled) => {
    const g = gs.current;
    if (e.pointerId !== g.id) return;
    clearTimeout(g.lp);
    const mode = g.mode;
    g.id = null; g.mode = 'idle';
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (error) { logIgnored('src/screens/PostCard/ImageCard.jsx:1290')(error); /* ignore */ }
    if (mode === 'swipe') {
      const dx = e.clientX - g.sx;
      const commit = !cancelled && (Math.abs(dx) > frameW * 0.2 || Math.abs(g.vx) > 0.5);
      if (!(commit && step(dx < 0 ? 1 : -1))) {
        if (reduced) x.set(-indexRef.current * frameW);
        else animate(x, -indexRef.current * frameW, { type: 'spring', stiffness: 300, damping: 30 });
      }
    } else if (mode === 'pending' && !cancelled) {
      const now = Date.now(); const lt = g.lastTap;
      if (likesOn && now - lt.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 40) {
        clearTimeout(g.open);
        g.lastTap = { t: 0, x: 0, y: 0 };
        handleDoubleTap(indexRef.current); // double tap likes idempotently; it never opens the viewer
      } else {
        g.lastTap = { t: now, x: e.clientX, y: e.clientY };
        clearTimeout(g.open);
        if (likesOn) g.open = setTimeout(openViewer, DOUBLE_TAP_MS); // wait to tell single from double tap
        else openViewer();
      }
    }
  };
  const onFrameKeyDown = (e) => {
    if (!multi || isEditable(e.target)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  };

  if (!total || !current) return null;

  const label = multi ? `Photo ${index + 1} of ${total}` : 'Photo';
  const slideProps = { srcSetGenerator, onLoaded: onSlideLoaded, onFailed: onSlideFailed };
  const unavailable = hasModeration && mod.status === 'unavailable';
  const visible = multi ? slides.slice(Math.max(0, index - 1), index + 2) : slides;
  const firstVisible = multi ? Math.max(0, index - 1) : 0;

  const stepState = { prev: index > 0, next: index < total - 1 };
  const viewerActions = {
    like: canLike ? () => handleLike(index) : null,
    save: canSave ? () => handleSave(current.url) : null,
    report: canReport ? () => handleReport(current.url) : null,
    share: canShare ? () => handleShare(current.url) : null,
    download: !disableDownload ? () => handleDownload(current, index) : null,
  };

  return (
    <div ref={containerRef} className="arv-ic">
      <div
        ref={frameRef}
        className="arv-ic-frame"
        style={multi ? { aspectRatio: '4 / 3', maxHeight: 'min(70vh, 560px)' } : undefined}
        {...(multi ? { role: 'group', 'aria-roledescription': 'carousel', 'aria-label': 'Photo gallery', tabIndex: 0 } : {})}
        onKeyDown={onFrameKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onContextMenu={isFn(onLongPress) ? (e) => e.preventDefault() : undefined}
      >
        {multi ? (
          <motion.div className="arv-ic-track" style={{ x }}>
            {visible.map((s, k) => {
              const i = firstVisible + k;
              return (
                <div key={s.id} className="arv-ic-slide" style={{ left: `${i * 100}%` }} aria-hidden={i !== index || undefined}>
                  <SlideImage slide={s} label={`Photo ${i + 1} of ${total}`} fill cover={i === index && covered ? { reveal: mod.reveal } : null} {...slideProps} />
                </div>
              );
            })}
          </motion.div>
        ) : (
          <SlideImage slide={current} label={label} cover={covered ? { reveal: mod.reveal } : null} {...slideProps} />
        )}

        <button
          type="button"
          className="arv-ic-open"
          aria-label={multi ? `Open image viewer, photo ${index + 1} of ${total}` : 'Open image viewer'}
          onClick={(e) => { if (e.detail === 0) openViewer(); }}
        />

        {overlay && <div className="arv-ic-overlay">{overlay}</div>}

        <div className="arv-ic-top">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
            {!multi && <span className="arv-ic-pill"><ImageIcon size={13} aria-hidden="true" /> Photo</span>}
            {unavailable && <span className="arv-ic-pill" title="Content check unavailable"><ShieldAlert size={13} aria-hidden="true" /> Not checked</span>}
          </div>
          {multi && <span className="arv-ic-pill" aria-hidden="true">{index + 1}/{total}</span>}
        </div>

        {multi && stepState.prev && (
          <button type="button" data-ctl="" className="arv-ic-btn arv-ic-btn--icon arv-ic-side arv-ic-side--l" onClick={() => step(-1)} aria-label="Previous photo">
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
        )}
        {multi && stepState.next && (
          <button type="button" data-ctl="" className="arv-ic-btn arv-ic-btn--icon arv-ic-side arv-ic-side--r" onClick={() => step(1)} aria-label="Next photo">
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        )}

        <div className="arv-ic-bottom">
          {multi && <Dots total={total} index={index} onSelect={goTo} />}
          {!multi && (canSave || !disableDownload) && (
            <div className="arv-ic-actions" data-ctl="">
              {canSave && (
                <button type="button" className="arv-ic-btn arv-ic-btn--icon" data-ctl="" onClick={() => handleSave(current.url)} aria-label="Save" title="Save">
                  <Save size={18} aria-hidden="true" />
                </button>
              )}
              {!disableDownload && (
                <button type="button" className="arv-ic-btn arv-ic-btn--icon" data-ctl="" onClick={() => handleDownload(current, 0)} aria-label="Download photo" title="Download">
                  <Download size={18} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
        {multi && <div className="arv-ic-sr" role="status" aria-live="polite">{label}</div>}
      </div>

      <AnimatePresence>
        {viewerOpen && (
          <Viewer
            key="viewer"
            slide={current}
            label={label}
            index={index}
            total={total}
            onClose={closeViewer}
            onStep={step}
            canStep={stepState}
            actions={viewerActions}
            onZoomEvent={(direction) => push('zoom', { direction, postId })}
            srcSetGenerator={srcSetGenerator}
            cover={covered ? { reveal: mod.reveal } : null}
            onFirstLoad={onViewerLoaded}
            reduced={reduced}
          />
        )}
      </AnimatePresence>
    </div>
  );
});

/* ───────────────────────── error boundary ───────────────────────── */

const IS_DEV = typeof process !== 'undefined' && process.env && process.env.NODE_ENV !== 'production';

// Catches render/lifecycle errors only (not async or event-handler errors, which are
// handled inside the component). Resets automatically when the post changes.
class ImageCardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, failures: 0 };
    this.reset = () => this.setState({ hasError: false });
  }
  static getDerivedStateFromError() { return { hasError: true }; }
  componentDidCatch(error) {
    this.setState((s) => ({ failures: s.failures + 1 }));
    if (this.state.failures < 3) __log.error('ImageCard error:', IS_DEV ? error : error && error.message);
  }
  componentDidUpdate(prev) {
    if (prev.resetKey !== this.props.resetKey && this.state.hasError) this.setState({ hasError: false, failures: 0 });
  }
  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="arv-ic">
        <div className="arv-ic-fallback" role="alert">
          <p style={{ margin: '0 0 10px' }}>Photos are unavailable right now.</p>
          {this.state.failures < 3 && (
            <button type="button" className="arv-ic-btn arv-ic-btn--soft" onClick={this.reset}>
              <RefreshCw size={15} aria-hidden="true" /> Try again
            </button>
          )}
        </div>
      </div>
    );
  }
}

// Keyed by postId: state, persisted index and viewer can never leak between posts.
const ImageCardWithBoundary = (props) => {
  const key = props.postId === undefined || props.postId === null ? '' : String(props.postId);
  const count = Array.isArray(props.images) ? props.images.length : 0;
  return (
    <ImageCardErrorBoundary resetKey={`${key}|${count}`}>
      <ImageCard key={key} {...props} />
    </ImageCardErrorBoundary>
  );
};

export default ImageCardWithBoundary;