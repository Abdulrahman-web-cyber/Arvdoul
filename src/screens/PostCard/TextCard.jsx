// src/screens/PostCard/TextCard.jsx
//
// Arvdoul TextCard — premium, non-emissive liquid-glass text post.
//
// Features: safe markdown, extractive summary, text-to-speech, translation,
// copy, reading-time / tone / topic hints, collapsible long posts.
//
// Notes on honesty of the analysis features:
//  - "Summary" is heuristic sentence extraction (no AI, no semantic understanding).
//  - "Tone" is a conservative English keyword estimate and is hidden when evidence is weak.
//  - Translation is performed by the external MyMemory service, only when the user asks.

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useId,
} from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  Sparkles,
  Volume2,
  Languages,
  BookOpen,
  Smile,
  Frown,
  Meh,
  Copy,
  Check,
  Settings,
  Hash,
  Play,
  Square,
  ChevronDown,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

/* ════════════════════════════════════════════════════════════════════════════
   1. CONSTANTS
   ════════════════════════════════════════════════════════════════════════════ */

const RENDER_LIMIT = 12000; // characters rendered as markdown
const ANALYSIS_LIMIT = 20000; // characters considered by analysis
const SPEECH_LIMIT = 20000; // characters considered for speech
const SPEECH_CHUNK = 200; // max characters per utterance
const TRANSLATE_LIMIT = 2000; // max characters sent for translation
const TRANSLATE_CHUNK_BYTES = 400; // MyMemory limits requests to 500 bytes
const TRANSLATE_TIMEOUT_MS = 8000;
const TRANSLATE_ENDPOINT = 'https://api.mymemory.translated.net/get';
const COLLAPSE_PX = 420; // collapsed height of long posts
const COLLAPSE_SLACK = 64; // do not collapse if only slightly taller

const LANGUAGES = [
  { code: 'es', label: 'Spanish', native: 'Español' },
  { code: 'fr', label: 'French', native: 'Français' },
  { code: 'de', label: 'German', native: 'Deutsch' },
  { code: 'it', label: 'Italian', native: 'Italiano' },
  { code: 'pt', label: 'Portuguese', native: 'Português' },
  { code: 'zh', label: 'Chinese', native: '中文' },
  { code: 'ja', label: 'Japanese', native: '日本語' },
];
const LANGUAGE_BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));

/* ════════════════════════════════════════════════════════════════════════════
   2. SCOPED STYLES (injected once, every selector scoped to .arv-tc)
   No glow, no neon, no radial light, no coloured shadows.
   ════════════════════════════════════════════════════════════════════════════ */

const STYLE_ID = 'arvdoul-textcard-styles';

const STYLES = `
.arv-tc{
  --tc-font:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --tc-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --tc-collapse:${COLLAPSE_PX}px;
  position:relative;box-sizing:border-box;display:block;min-width:0;max-width:100%;
  margin:12px 16px;padding:clamp(16px,4.2vw,26px);
  border-radius:22px;border:1px solid var(--tc-border);
  background:var(--tc-surface);box-shadow:var(--tc-shadow);
  -webkit-backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));
  color:var(--tc-text);font-family:var(--tc-font);isolation:isolate;overflow:hidden;
  -webkit-text-size-adjust:100%;text-size-adjust:100%;
}
.arv-tc *,.arv-tc *::before,.arv-tc *::after{box-sizing:border-box}
@media (max-width:359px){.arv-tc{margin:10px 10px;border-radius:20px}}

.arv-tc[data-theme="dark"]{
  color-scheme:dark;
  --tc-border:rgba(255,255,255,.08);
  --tc-surface:
    linear-gradient(180deg,rgba(255,255,255,.085) 0,rgba(255,255,255,.03) 34%,rgba(255,255,255,.02) 100%),
    linear-gradient(135deg,rgba(18,28,72,.62),rgba(7,12,38,.80));
  --tc-shadow:inset 0 1px 0 rgba(255,255,255,.12),inset 0 -1px 0 rgba(0,0,0,.28),0 1px 2px rgba(0,0,0,.35),0 18px 36px -18px rgba(0,0,0,.6);
  --tc-text:#FFFFFF;--tc-text-2:rgba(255,255,255,.70);--tc-muted:rgba(255,255,255,.58);
  --tc-hairline:rgba(255,255,255,.08);--tc-chip:rgba(255,255,255,.055);
  --tc-ctl:rgba(255,255,255,.06);--tc-ctl-hover:rgba(255,255,255,.10);--tc-ctl-on:rgba(255,255,255,.14);
  --tc-btn-hl:rgba(255,255,255,.07);
  --tc-panel:rgba(255,255,255,.045);--tc-panel-border:rgba(255,255,255,.09);
  --tc-code-bg:rgba(2,6,23,.50);--tc-code-border:rgba(255,255,255,.08);
  --tc-link:#7DBBFF;--tc-mention:#DDA8FF;--tc-tag:#AEBBFF;--tc-rule:rgba(255,255,255,.28);
  --tc-btn-bg:rgba(255,255,255,.94);--tc-btn-fg:var(--arv-canvas);
  --tc-focus:#6FB4FF;--tc-danger:#FFA3A3;--tc-accent:#6FB4FF;
  --tc-solid:linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,.02)),var(--arv-surface-inset);
}
.arv-tc[data-theme="light"]{
  color-scheme:light;
  --tc-border:rgba(0,0,0,.08);
  --tc-surface:
    linear-gradient(180deg,rgba(255,255,255,.95) 0,rgba(255,255,255,.70) 40%,rgba(250,251,255,.72) 100%),
    linear-gradient(135deg,rgba(246,248,252,.80),rgba(238,242,250,.70));
  --tc-shadow:inset 0 1px 0 rgba(255,255,255,.95),inset 0 -1px 0 rgba(17,24,39,.04),0 1px 2px rgba(17,24,39,.06),0 16px 32px -18px rgba(17,24,39,.22);
  --tc-text:#111827;--tc-text-2:rgba(0,0,0,.60);--tc-muted:rgba(0,0,0,.55);
  --tc-hairline:rgba(0,0,0,.08);--tc-chip:rgba(17,24,39,.045);
  --tc-ctl:rgba(17,24,39,.05);--tc-ctl-hover:rgba(17,24,39,.08);--tc-ctl-on:rgba(17,24,39,.11);
  --tc-btn-hl:rgba(255,255,255,.85);
  --tc-panel:rgba(17,24,39,.035);--tc-panel-border:rgba(17,24,39,.09);
  --tc-code-bg:rgba(17,24,39,.05);--tc-code-border:rgba(17,24,39,.08);
  --tc-link:#0B5FD6;--tc-mention:#7A1FD1;--tc-tag:#3B3FD6;--tc-rule:rgba(17,24,39,.25);
  --tc-btn-bg:#111827;--tc-btn-fg:#FFFFFF;
  --tc-focus:#0066CC;--tc-danger:#B42318;--tc-accent:#0066CC;
  --tc-solid:linear-gradient(180deg,rgba(255,255,255,.7),rgba(255,255,255,.5)),var(--arv-canvas);
}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
  .arv-tc[data-theme]{background:var(--tc-solid)}
}
@media (prefers-reduced-transparency:reduce){
  .arv-tc[data-theme]{background:var(--tc-solid);-webkit-backdrop-filter:none;backdrop-filter:none}
}

.arv-tc :focus-visible{outline:2px solid var(--tc-focus);outline-offset:2px}
.arv-tc__sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}

/* Metadata (secondary, restrained) */
.arv-tc__meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:0 0 14px;padding:0;list-style:none;font-size:12px;line-height:1.2;letter-spacing:.01em}
.arv-tc__chip{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;background:var(--tc-chip);border:1px solid var(--tc-hairline);color:var(--tc-text-2);font-weight:500;white-space:nowrap;max-width:100%}

/* Body */
.arv-tc__body{position:relative;min-width:0}
.arv-tc__body[data-collapsed="true"]{max-height:var(--tc-collapse);overflow:hidden;
  -webkit-mask-image:linear-gradient(180deg,#000 calc(100% - 64px),transparent);
  mask-image:linear-gradient(180deg,#000 calc(100% - 64px),transparent)}
.arv-tc__more{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;gap:6px;min-height:36px;margin:10px 0 0;padding:0 14px;border-radius:999px;border:1px solid var(--tc-border);background:var(--tc-ctl);color:var(--tc-text);font:600 13px/1 var(--tc-font);text-decoration:none;cursor:pointer;touch-action:manipulation;transition:background-color .14s ease}
@media (hover:hover){.arv-tc__more:hover{background:var(--tc-ctl-hover)}}
@media (pointer:coarse){.arv-tc__more{min-height:44px}}
.arv-tc__note{margin:8px 0 0;font-size:12px;line-height:1.5;color:var(--tc-muted)}
.arv-tc__empty{margin:0;font-size:.9375rem;line-height:1.6;color:var(--tc-muted)}

.arv-tc__prose{min-width:0;font-size:clamp(1rem,.96rem + .2vw,1.125rem);line-height:1.65;letter-spacing:-.005em;font-weight:400;color:var(--tc-text);overflow-wrap:anywhere;word-break:normal}
.arv-tc__prose > :first-child{margin-top:0}
.arv-tc__prose > :last-child{margin-bottom:0}
.arv-tc__prose p{margin:0 0 .85em}
.arv-tc__prose h1,.arv-tc__prose h2,.arv-tc__prose h3,.arv-tc__prose h4,.arv-tc__prose h5,.arv-tc__prose h6{margin:1.1em 0 .45em;color:var(--tc-text);font-weight:650;line-height:1.28;letter-spacing:-.015em}
.arv-tc__prose h1{font-size:1.5em;font-weight:700}
.arv-tc__prose h2{font-size:1.28em}
.arv-tc__prose h3{font-size:1.12em}
.arv-tc__prose h4,.arv-tc__prose h5,.arv-tc__prose h6{font-size:1em}
.arv-tc__prose ul,.arv-tc__prose ol{margin:0 0 .9em;padding-left:1.4em}
.arv-tc__prose li{margin:.3em 0;padding-left:.2em}
.arv-tc__prose li > ul,.arv-tc__prose li > ol{margin:.3em 0 0}
.arv-tc__prose strong{font-weight:650}
.arv-tc__prose hr{height:1px;margin:1.2em 0;border:0;background:var(--tc-hairline)}
.arv-tc__prose blockquote{margin:0 0 1em;padding:.15em 0 .15em 1em;border-left:2px solid var(--tc-rule);color:var(--tc-text-2)}
.arv-tc__prose blockquote > :last-child{margin-bottom:0}
.arv-tc__prose a{color:var(--tc-link);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.2em;overflow-wrap:anywhere;border-radius:3px}
.arv-tc__prose a:hover{text-decoration-thickness:2px}
.arv-tc__prose code{padding:.12em .38em;border-radius:6px;background:var(--tc-code-bg);font:400 .86em/1.5 var(--tc-mono);overflow-wrap:anywhere}
.arv-tc__prose pre{margin:0 0 1em;padding:14px 16px;max-width:100%;max-height:28rem;overflow:auto;border-radius:14px;background:var(--tc-code-bg);border:1px solid var(--tc-code-border);font:400 .84em/1.6 var(--tc-mono);tab-size:2;white-space:pre;overflow-wrap:normal;word-break:normal;-webkit-overflow-scrolling:touch}
.arv-tc__prose pre code{padding:0;border-radius:0;background:none;font:inherit;color:inherit;overflow-wrap:normal}
.arv-tc__scroll{max-width:100%;margin:0 0 1em;overflow-x:auto;-webkit-overflow-scrolling:touch}
.arv-tc__prose table{min-width:100%;border-collapse:collapse;font-size:.92em;line-height:1.5}
.arv-tc__prose th,.arv-tc__prose td{padding:.5em .75em;text-align:left;vertical-align:top;border-bottom:1px solid var(--tc-hairline);overflow-wrap:normal}
.arv-tc__prose th{font-weight:600}
.arv-tc__prose .arvdoul-mention{padding:0 .28em;border-radius:6px;background:var(--tc-ctl);color:var(--tc-mention);font-weight:600;overflow-wrap:anywhere}
.arv-tc__prose .arvdoul-hashtag{color:var(--tc-tag);font-weight:600;overflow-wrap:anywhere}
.arv-tc__prose [role="link"]{cursor:pointer;border-radius:4px}
.arv-tc__prose [role="link"]:hover{text-decoration:underline;text-underline-offset:.2em}

/* Actions */
.arv-tc__actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:16px;padding-top:14px;border-top:1px solid var(--tc-hairline)}
.arv-tc__spacer{margin-left:auto}
.arv-tc__btn{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;max-width:100%;padding:0 14px;border-radius:999px;border:1px solid var(--tc-hairline);background:var(--tc-ctl);box-shadow:inset 0 1px 0 var(--tc-btn-hl);color:var(--tc-text);font:500 13px/1 var(--tc-font);letter-spacing:.005em;white-space:nowrap;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition:background-color .14s ease,border-color .14s ease,opacity .14s ease,transform .14s ease}
@media (hover:hover){.arv-tc__btn:hover:not(:disabled){background:var(--tc-ctl-hover)}}
.arv-tc__btn:active:not(:disabled){transform:scale(.97)}
.arv-tc__btn[aria-expanded="true"]{background:var(--tc-ctl-on);border-color:var(--tc-rule)}
.arv-tc__btn:disabled{opacity:.55;cursor:not-allowed}
.arv-tc__btn--primary{background:var(--tc-btn-bg);border-color:transparent;box-shadow:none;color:var(--tc-btn-fg);font-weight:600}
@media (hover:hover){.arv-tc__btn--primary:hover:not(:disabled){background:var(--tc-btn-bg);opacity:.9}}
.arv-tc__btn--quiet{background:transparent;box-shadow:none}
@media (pointer:coarse){.arv-tc__btn{min-height:44px}}
.arv-tc__chev{transition:transform .16s ease}
.arv-tc__btn[aria-expanded="true"] .arv-tc__chev{transform:rotate(180deg)}
.arv-tc__spin{display:inline-block;width:13px;height:13px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:arv-tc-spin .8s linear infinite}
@keyframes arv-tc-spin{to{transform:rotate(360deg)}}

/* Panels */
.arv-tc__panelwrap{overflow:hidden}
.arv-tc__panel{margin-top:14px;padding:14px 16px;border-radius:16px;background:var(--tc-panel);border:1px solid var(--tc-panel-border);box-shadow:inset 0 1px 0 var(--tc-btn-hl)}
.arv-tc__panel--summary{border-left:2px solid var(--tc-rule)}
.arv-tc__panel-title{margin:0 0 6px;font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--tc-muted)}
.arv-tc__panel-text{margin:0;font-size:.9375rem;line-height:1.6;color:var(--tc-text);overflow-wrap:anywhere}
.arv-tc__caption{margin:8px 0 0;font-size:12px;line-height:1.5;color:var(--tc-muted);overflow-wrap:anywhere}
.arv-tc__row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}
.arv-tc__row--center{align-items:center}
.arv-tc__row-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.arv-tc__grow{flex:1 1 180px;min-width:0}
.arv-tc__field{display:grid;gap:6px;min-width:0}
.arv-tc__label{font-size:12px;font-weight:500;color:var(--tc-muted)}
.arv-tc__select{width:100%;min-width:0;min-height:40px;padding:0 10px;border-radius:12px;border:1px solid var(--tc-panel-border);background-color:var(--tc-ctl);color:var(--tc-text);font:400 14px/1.2 var(--tc-font)}
@media (pointer:coarse){.arv-tc__select{min-height:44px}}
.arv-tc__range{width:100%;min-height:32px;margin:0;accent-color:var(--tc-accent);touch-action:manipulation}
.arv-tc__rangeline{display:flex;align-items:center;gap:12px}
.arv-tc__rangeval{min-width:3.2ch;font:500 12px/1 var(--tc-mono);color:var(--tc-text-2);text-align:right}
.arv-tc__settings{margin-top:14px;padding-top:14px;border-top:1px solid var(--tc-hairline);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:14px}
.arv-tc__live{min-width:0}
.arv-tc__msg{display:flex;align-items:flex-start;gap:8px;margin:12px 0 0;font-size:13.5px;line-height:1.5;color:var(--tc-text-2)}
.arv-tc__msg svg{flex:none;margin-top:2px;color:var(--tc-danger)}
.arv-tc__result{margin-top:14px;padding:2px 0 2px 12px;border-left:2px solid var(--tc-rule)}
.arv-tc__result-label{margin:0 0 4px;font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--tc-muted)}
.arv-tc__result-text{margin:0;font-size:1rem;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--tc-text)}

@media (prefers-reduced-motion:reduce){
  .arv-tc *,.arv-tc *::before,.arv-tc *::after{animation:none!important;transition-duration:.01ms!important;scroll-behavior:auto!important}
}
`;

function ensureStyles() {
  if (typeof document === 'undefined') return;
  try {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = STYLES;
    document.head.appendChild(el);
  } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:240')(error);
    /* styling is best-effort; never crash the feed */
  }
}
ensureStyles();

/* ════════════════════════════════════════════════════════════════════════════
   3. BOUNDED LRU CACHES + COLLISION-RESISTANT KEYS
   Keys are short hashes (never the full content), so large posts are not
   retained as Map keys. Values are deterministic functions of the key, so
   nothing user-specific is shared between contexts.
   ════════════════════════════════════════════════════════════════════════════ */

class LRUCache {
  constructor(maxSize) {
    this.maxSize = Math.max(1, maxSize);
    this.map = new Map();
  }
  get(key) {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key); // update never triggers eviction
    this.map.set(key, value);
    while (this.map.size > this.maxSize) {
      this.map.delete(this.map.keys().next().value);
    }
  }
}

const analysisCache = new LRUCache(300);
const markdownCache = new LRUCache(120);
const translationCache = new LRUCache(60);

// cyrb53 – fast 53-bit string hash; two seeds + length ≈ 100+ bits of key.
function cyrb53(str, seed) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

function hashKey(str) {
  return `${str.length}.${cyrb53(str, 0).toString(36)}.${cyrb53(str, 0x9e37).toString(36)}`;
}

/* ════════════════════════════════════════════════════════════════════════════
   4. CONTENT NORMALISATION
   ════════════════════════════════════════════════════════════════════════════ */

// Only strings are accepted. Anything else yields an empty post rather than a
// misleading "[object Object]" rendering.
function normalizeContent(value) {
  if (typeof value !== 'string') return '';
  let s = value;
  if (typeof s.toWellFormed === 'function') {
    s = s.toWellFormed();
  } else {
    s = s.replace(/([\uD800-\uDBFF][\uDC00-\uDFFF])|[\uD800-\uDFFF]/g, (m, pair) =>
      pair ? m : '\uFFFD'
    );
  }
  // eslint-disable-next-line no-control-regex
  const controlCharsRe = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]', 'g');
  return s
    .replace(/\r\n?/g, '\n')
    .replace(controlCharsRe, '');
}

function clipForRender(text) {
  if (text.length <= RENDER_LIMIT) return { text, clipped: false };
  let cut = text.slice(0, RENDER_LIMIT);
  const boundary = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '));
  if (boundary > RENDER_LIMIT * 0.8) cut = cut.slice(0, boundary);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return { text: cut, clipped: true };
}

/* ════════════════════════════════════════════════════════════════════════════
   5. TEXT UTILITIES
   ════════════════════════════════════════════════════════════════════════════ */

const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu;
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;
const FENCE_RE = /```[^\n]*\n?([\s\S]*?)(?:```|$)/g;

// Removes markdown syntax, leaving readable plain text (line structure kept).
function stripMarkdown(src, { code = 'drop', urls = 'drop' } = {}) {
  let s = src;
  s = s.replace(FENCE_RE, (m, body) => (code === 'keep' ? `\n${body}\n` : '\n'));
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/!\[([^\]\n]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1');
  s = s.replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1');
  s = s.replace(/<\/?[A-Za-z][^<>\n]*>/g, ' ');
  s = s.replace(/\b(?:https?:\/\/|www\.)[^\s<>()]+/gi, urls === 'speak' ? 'link' : ' ');
  s = s
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+/gm, '')
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '')
    .replace(/(\*\*|__|~~)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/\*(?=\S)([^*\n]*?\S)\*/g, '$1')
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2');
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e',
  'fig', 'inc', 'ltd', 'corp', 'u.s', 'u.k', 'approx', 'dept', 'jan', 'feb',
  'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

// Sentence splitter: line-aware, handles abbreviations, initials, decimals
// (no whitespace after the dot), ellipses and CJK punctuation. Text without
// punctuation is kept as one unit per line.
function splitSentences(text) {
  const out = [];
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const re = /(?:[.!?…]+["'”’)\]]*(?=\s|$))|(?:[。！？]+[”’)\]」』]*)/g;
    let start = 0;
    let m;
    while ((m = re.exec(line))) {
      const end = m.index + m[0].length;
      if (end < line.length && /^\.["'”’)\]]*$/.test(m[0])) {
        const piece = line.slice(start, end);
        const tm = piece.match(/([\p{L}][\p{L}.]*)\.["'”’)\]]*$/u);
        const word = tm ? tm[1].toLowerCase() : '';
        if (word && (word.length === 1 || ABBREVIATIONS.has(word))) continue;
        if (/^\p{Ll}/u.test(line.slice(end).trimStart())) continue;
      }
      const sentence = line.slice(start, end).trim();
      if (sentence) out.push(sentence);
      start = end;
    }
    const rest = line.slice(start).trim();
    if (rest) out.push(rest);
  }
  return out;
}

const STOP_WORDS = new Set(
  (
    // English
    'the and for are but not you all any can had her was one our out has have been from they will with this that your what when where which their there these those would could should about into than then them were also just like more some such only over very much many most other after before being because while does did doing done his its she him who whom whose how why may might must shall off per via yet too own same both each few get got let say said see use used using way new now ours mine theirs here again once between through during against until above below under further ' +
    // Spanish
    'los las una unos unas del por para como más muy sus este esta esto estos estas ese esa eso son fue era ser está están hay tiene tienen también sobre entre cuando donde porque sin con les nos ' +
    // French
    'les des une dans avec pour par sur est sont était être avoir aussi plus très cette ces ses son leur leurs nous vous ils elles aux pas ' +
    // German
    'der die das ein eine einen einem einer und oder aber nicht mit von für auf ist sind war waren sein haben hat auch wie als bei nach aus über sehr dass wenn ich den dem des ' +
    // Italian / Portuguese
    'gli uno della dei che più molto sono essere anche non ma questo questa questi queste uma uns umas dos das são foi está também onde mais muito isso isto'
  ).split(' ')
);

function tokenize(text) {
  return text.toLowerCase().replace(/’/g, "'").match(WORD_RE) || [];
}

function countCjk(text) {
  const m = text.match(CJK_RE);
  return m ? m.length : 0;
}

/* ════════════════════════════════════════════════════════════════════════════
   6. ANALYSIS (summary, tone, topic, reading time) — deterministic heuristics
   ════════════════════════════════════════════════════════════════════════════ */

function buildKeywordWeights(tokens) {
  const freq = new Map();
  for (const t of tokens) {
    if (t.length < 3 || STOP_WORDS.has(t) || /^\d+$/.test(t)) continue;
    freq.set(t, (freq.get(t) || 0) + 1);
  }
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const repeated = ranked.filter(([, c]) => c >= 2);
  const pool = (repeated.length >= 3 ? repeated : ranked).slice(0, 12);
  if (!pool.length) return new Map();
  const maxScore = 1 + Math.log(pool[0][1]);
  return new Map(pool.map(([w, c]) => [w, (1 + Math.log(c)) / maxScore]));
}

const CUE_WORDS = new Set(['important', 'key', 'conclusion', 'therefore', 'overall', 'summary', 'ultimately']);

// Extractive summary: picks whole sentences, never truncates, returns null
// when the post is too short / unsuitable for a summary to be useful.
function generateSummary(plain, totalWords) {
  if (!plain || totalWords < 70) return null;
  if (countCjk(plain) > plain.length * 0.15) return null; // unsupported script
  const sentences = splitSentences(plain);
  if (sentences.length < 4) return null;

  const tokenLists = sentences.map(tokenize);
  const keywords = buildKeywordWeights(tokenLists.flat());
  if (!keywords.size) return null;

  const candidates = [];
  const seen = new Set();
  sentences.forEach((sentence, index) => {
    const tokens = tokenLists[index];
    const n = tokens.length;
    if (n < 5 || n > 60 || sentence.length > 320) return;
    const norm = sentence.toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    let score = 0;
    const matched = new Set();
    for (const t of tokens) {
      if (keywords.has(t) && !matched.has(t)) {
        matched.add(t);
        score += keywords.get(t);
      }
      if (CUE_WORDS.has(t)) score += 0.15;
    }
    score /= Math.sqrt(n + 5);
    if (n < 8) score *= 0.6;
    if (index === 0) score += 0.2;
    candidates.push({ sentence, score, index, words: n });
  });
  if (candidates.length < 2) return null;

  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const target = sentences.length >= 9 ? 3 : 2;
  const picked = [];
  let chars = 0;
  let words = 0;
  for (const c of candidates) {
    if (picked.length >= target) break;
    if (chars + c.sentence.length > 420) continue;
    picked.push(c);
    chars += c.sentence.length;
    words += c.words;
  }
  if (picked.length < 2 || words > totalWords * 0.5) return null;

  picked.sort((a, b) => a.index - b.index);
  return picked
    .map((c) => (/[.!?…。！？"'”’)\]]$/.test(c.sentence) ? c.sentence : `${c.sentence}.`))
    .join(' ');
}

const LEXICON = new Map(
  Object.entries({
    good: 2, great: 3, amazing: 4, excellent: 4, fantastic: 4, wonderful: 3, happy: 2,
    love: 3, loved: 3, loves: 3, loving: 2, awesome: 3, perfect: 3, brilliant: 3,
    beautiful: 2, delighted: 3, enjoy: 2, enjoyed: 2, enjoying: 2, glad: 2, thrilled: 3,
    proud: 2, nice: 1, best: 3, fun: 2, impressive: 3, grateful: 2, thankful: 2,
    excited: 2, helpful: 2, incredible: 3, superb: 4, favorite: 2, lovely: 2,
    terrible: -3, awful: -3, bad: -2, hate: -3, hated: -3, hates: -3, worst: -4,
    sad: -2, disappointing: -2, disappointed: -2, boring: -1, horrible: -3, poor: -2,
    angry: -2, annoying: -2, annoyed: -2, useless: -3, broken: -2, ugly: -2,
    disgusting: -3, frustrating: -2, frustrated: -2, painful: -2, worse: -2,
    failure: -2, failed: -2, upset: -2, miserable: -3, nasty: -2,
  })
);
const NEGATORS = new Set(['not', 'no', 'never', 'cannot', 'without', 'hardly', 'barely', 'neither', 'nor']);
const INTENSIFIERS = new Set(['very', 'really', 'extremely', 'incredibly', 'absolutely', 'totally', 'truly', 'so']);
const DIMINISHERS = new Set(['slightly', 'somewhat', 'kinda', 'barely']);

// Conservative tone hint: English keywords with negation / intensifiers.
// Returns null unless there is clear evidence. Never a claim about emotion.
function analyzeTone(plain, wordCount) {
  if (wordCount < 8) return null;
  let pos = 0;
  let neg = 0;
  let hits = 0;
  for (const sentence of splitSentences(plain)) {
    if (/[?？]["'”’)\]]*$/.test(sentence)) continue; // questions are not statements
    const tokens = tokenize(sentence);
    for (let i = 0; i < tokens.length; i++) {
      const base = LEXICON.get(tokens[i]);
      if (!base) continue;
      let mult = 1;
      let negated = false;
      for (let j = Math.max(0, i - 3); j < i; j++) {
        const t = tokens[j];
        if (NEGATORS.has(t) || t.endsWith("n't")) negated = !negated;
        else if (INTENSIFIERS.has(t)) mult = 1.5;
        else if (DIMINISHERS.has(t)) mult = 0.5;
      }
      const v = base * mult * (negated ? -0.75 : 1);
      hits++;
      if (v > 0) pos += v;
      else neg -= v;
    }
  }
  if (hits < 2) return null;
  if (pos >= 3 && neg >= 3 && Math.min(pos, neg) / Math.max(pos, neg) >= 0.5) return 'mixed';
  if (pos - neg >= 3) return 'positive';
  if (neg - pos >= 3) return 'negative';
  return null;
}

// Whole-word topic matching with deterministic priority (insertion order).
const TOPIC_SETS = new Map(
  Object.entries({
    Technology: ['code', 'coding', 'coder', 'tech', 'technology', 'ai', 'software', 'app', 'apps', 'digital', 'programming', 'developer', 'developers', 'javascript', 'python', 'api', 'algorithm', 'algorithms', 'computer', 'computers'],
    Business: ['startup', 'startups', 'business', 'businesses', 'market', 'markets', 'invest', 'investing', 'investor', 'investors', 'investment', 'funding', 'fund', 'ceo', 'company', 'companies', 'revenue', 'entrepreneur', 'profit'],
    Education: ['learn', 'learning', 'learned', 'study', 'studying', 'course', 'courses', 'lesson', 'lessons', 'school', 'university', 'tutorial', 'student', 'students', 'teacher', 'education', 'exam'],
    Health: ['health', 'healthy', 'fitness', 'wellness', 'mental', 'exercise', 'diet', 'workout', 'nutrition', 'sleep'],
    Entertainment: ['movie', 'movies', 'music', 'game', 'games', 'gaming', 'stream', 'streaming', 'celebrity', 'film', 'films', 'album', 'concert'],
    News: ['breaking', 'news', 'update', 'report', 'reports', 'election', 'elections', 'crisis', 'government', 'announced'],
  }).map(([topic, words]) => [topic, new Set(words)])
);

function detectTopic(tokens) {
  const counts = new Map();
  for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
  let best = 'General';
  let bestScore = 0;
  for (const [topic, set] of TOPIC_SETS) {
    let score = 0;
    for (const [t, c] of counts) if (set.has(t)) score += Math.min(c, 3);
    if (score > bestScore) {
      best = topic;
      bestScore = score;
    }
  }
  const enough = bestScore >= 2 || (bestScore >= 1 && tokens.length <= 25);
  return enough ? best : 'General';
}

function computeReading(text, plain) {
  const cjk = countCjk(plain);
  const proseWords = (plain.replace(CJK_RE, ' ').match(WORD_RE) || []).length;
  let codeWords = 0;
  const fences = text.match(FENCE_RE);
  if (fences) for (const f of fences) codeWords += (f.match(WORD_RE) || []).length;
  const seconds = (proseWords / 220 + cjk / 450 + (codeWords * 0.5) / 220) * 60;
  return { words: proseWords + cjk / 2 + codeWords / 2, seconds };
}

function getAnalysis(text, key) {
  const cached = analysisCache.get(key);
  if (cached) return cached;
  const slice = text.slice(0, ANALYSIS_LIMIT);
  const plain = stripMarkdown(slice, { code: 'drop' });
  const reading = computeReading(slice, plain);
  const tokens = tokenize(plain.replace(CJK_RE, ' '));
  const analysis = {
    summary: generateSummary(plain, tokens.length),
    tone: analyzeTone(plain, tokens.length),
    topic: detectTopic(tokens),
    // Estimate shown only when it is meaningful (≈30 s of reading or more).
    readingMinutes: reading.seconds >= 30 ? Math.max(1, Math.round(reading.seconds / 60)) : null,
  };
  analysisCache.set(key, analysis);
  return analysis;
}

/* ════════════════════════════════════════════════════════════════════════════
   7. MARKDOWN PIPELINE  (marked → DOMPurify → DOM enhancement → DOMPurify)
   DOMPurify is both the first and the last step, so it is always the final
   security boundary. The fallback parser escapes all HTML first.
   ════════════════════════════════════════════════════════════════════════════ */

function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeUrl(url) {
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(url.trim());
}

// Inline fallback formatting. Input MUST already be HTML-escaped.
function fallbackInline(escaped) {
  const codes = [];
  let s = escaped.replace(/`([^`\n]+)`/g, (m, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) =>
    isSafeUrl(url.replace(/&amp;/g, '&')) ? `<a href="${url}">${label}</a>` : label
  );
  s = s
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<strong>$1</strong>')
    .replace(/~~(\S(?:.*?\S)?)~~/g, '<s>$1</s>')
    .replace(/\*(\S(?:[^*]*?\S)?)\*/g, '<em>$1</em>');
  // eslint-disable-next-line no-control-regex
  const codePlaceholderRe = new RegExp('\\u0000(\\d+)\\u0000', 'g');
  return s.replace(codePlaceholderRe, (m, i) => `<code>${codes[Number(i)]}</code>`);
}

// Deliberately small fallback (not CommonMark): fences first, then blocks.
function simpleMarkdownToHtml(md) {
  const lines = md.split('\n');
  const out = [];
  let para = [];
  let listType = null;
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${para.map((l) => fallbackInline(escapeHtml(l))).join('<br>')}</p>`);
      para = [];
    }
  };
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (fence) {
      flushPara();
      closeList();
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++; // closing fence (or end of input)
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(/^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t#]*$/);
    const quote = /^[ \t]{0,3}>/.test(line);
    const ul = line.match(/^[ \t]*[-*+][ \t]+(.*)$/);
    const ol = line.match(/^[ \t]*\d{1,3}[.)][ \t]+(.*)$/);
    if (!line.trim()) {
      flushPara();
      closeList();
    } else if (/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) {
      flushPara();
      closeList();
      out.push('<hr>');
    } else if (heading) {
      flushPara();
      closeList();
      out.push(`<h${heading[1].length}>${fallbackInline(escapeHtml(heading[2]))}</h${heading[1].length}>`);
    } else if (quote) {
      flushPara();
      closeList();
      const qs = [];
      while (i < lines.length && /^[ \t]{0,3}>/.test(lines[i])) {
        qs.push(lines[i].replace(/^[ \t]{0,3}>[ \t]?/, ''));
        i++;
      }
      out.push(`<blockquote><p>${qs.map((l) => fallbackInline(escapeHtml(l))).join('<br>')}</p></blockquote>`);
      continue;
    } else if (ul || ol) {
      flushPara();
      const type = ul ? 'ul' : 'ol';
      if (listType !== type) {
        closeList();
        out.push(`<${type}>`);
        listType = type;
      }
      out.push(`<li>${fallbackInline(escapeHtml((ul || ol)[1]))}</li>`);
    } else {
      closeList();
      para.push(line);
    }
    i++;
  }
  flushPara();
  closeList();
  return out.join('');
}

const PURIFY_TAGS_STRICT = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'u', 's', 'del',
  'code', 'pre', 'blockquote', 'a', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
];
// Same URI policy as DOMPurify's default, minus exotic protocols.
const PURIFY_URI = /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

// Pass 1: untrusted markdown output. No classes, no aria, no targets.
const PURIFY_STRICT = {
  ALLOWED_TAGS: PURIFY_TAGS_STRICT,
  ALLOWED_ATTR: ['href'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOWED_URI_REGEXP: PURIFY_URI,
  FORBID_TAGS: ['style', 'script', 'svg', 'math', 'form', 'input', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['style'],
  KEEP_CONTENT: true,
};
// Pass 2: our own enhancements (classes / roles) are allowed, nothing else.
const PURIFY_FINAL = {
  ALLOWED_TAGS: [...PURIFY_TAGS_STRICT, 'span', 'div'],
  ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'role', 'tabindex', 'aria-label'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOWED_URI_REGEXP: PURIFY_URI,
  FORBID_TAGS: ['style', 'script', 'svg', 'math', 'form', 'input', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['style'],
  KEEP_CONTENT: true,
};

function sanitizeWith(html, config) {
  return String(DOMPurify.sanitize(html, config));
}

// Matches @mentions (ASCII handles, 3–30 chars) and unicode #hashtags in plain
// text nodes only, never inside links or code, never inside attributes.
const TOKEN_RE = /(^|[^\p{L}\p{N}_&/@#])(?:@([A-Za-z0-9_](?:[A-Za-z0-9_.]{1,28}[A-Za-z0-9_]))|#([\p{L}\p{N}_]{1,50}))(?![\p{L}\p{N}_@])/gu;

function enhanceHtml(cleanHtml, interactive) {
  const tpl = document.createElement('template'); // inert: nothing executes
  tpl.innerHTML = cleanHtml;
  const root = tpl.content;

  // Links: only absolute http(s)/mailto/tel survive. External web links open in
  // a new tab with noopener/noreferrer (the feed keeps its place); the rest
  // (relative, anchors, unknown schemes) are unwrapped to plain text.
  root.querySelectorAll('a').forEach((a) => {
    let protocol = '';
    try {
      protocol = new URL(a.getAttribute('href') || '').protocol;
    } catch {
      protocol = '';
    }
    if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'mailto:' && protocol !== 'tel:') {
      a.replaceWith(...Array.from(a.childNodes));
      return;
    }
    if (protocol === 'http:' || protocol === 'https:') {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer nofollow ugc');
      const hint = document.createElement('span');
      hint.className = 'arv-tc__sr';
      hint.textContent = ' (opens in a new tab)';
      a.appendChild(hint);
    } else {
      a.removeAttribute('target');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  // Keyboard-reachable scroll regions for code and tables.
  root.querySelectorAll('pre').forEach((pre) => {
    pre.setAttribute('tabindex', '0');
    pre.setAttribute('role', 'region');
    pre.setAttribute('aria-label', 'Code block');
  });
  root.querySelectorAll('table').forEach((table) => {
    const wrap = document.createElement('div');
    wrap.className = 'arv-tc__scroll';
    wrap.setAttribute('tabindex', '0');
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'Table');
    table.replaceWith(wrap);
    wrap.appendChild(table);
  });

  // Mentions & hashtags via text-node walk.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const value = node.nodeValue || '';
    if (!/[@#]/.test(value)) continue;
    if (node.parentElement && node.parentElement.closest('a,code,pre')) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    let changed = false;
    for (const m of value.matchAll(TOKEN_RE)) {
      const mention = m[2];
      const tag = m[3];
      if (tag && !/\p{L}/u.test(tag)) continue; // "#123" is not a hashtag
      const start = m.index + m[1].length;
      frag.append(value.slice(last, start));
      const span = document.createElement('span');
      span.className = mention ? 'arvdoul-mention' : 'arvdoul-hashtag';
      span.textContent = mention ? `@${mention}` : `#${tag}`;
      if (interactive) {
        span.setAttribute('role', 'link');
        span.setAttribute('tabindex', '0');
      }
      frag.append(span);
      last = start + span.textContent.length;
      changed = true;
    }
    if (changed) {
      frag.append(value.slice(last));
      node.replaceWith(frag);
    }
  }
  return tpl.innerHTML;
}

function markdownToSafeHtml(src, interactive) {
  if (!src.trim()) return '';
  // Without a real DOM we cannot guarantee sanitisation: return escaped text.
  if (typeof document === 'undefined' || !DOMPurify || !DOMPurify.isSupported) {
    return `<p>${escapeHtml(src)}</p>`;
  }
  let raw = '';
  try {
    if (typeof marked?.parse === 'function') {
      const result = marked.parse(src, { gfm: true, breaks: true, async: false });
      if (typeof result === 'string') raw = result;
      else if (result && typeof result.then === 'function') result.then(undefined, () => {});
    }
  } catch {
    raw = '';
  }
  if (!raw) {
    try {
      raw = simpleMarkdownToHtml(src);
    } catch {
      raw = `<p>${escapeHtml(src)}</p>`;
    }
  }
  try {
    const clean = sanitizeWith(raw, PURIFY_STRICT);
    return sanitizeWith(enhanceHtml(clean, interactive), PURIFY_FINAL);
  } catch {
    return `<p>${escapeHtml(src)}</p>`;
  }
}

// The cache key derives from a hash of the exact source, so changed content can
// never be served stale or mistaken for another post's HTML.
function getRenderedHtml(src, key, interactive) {
  const cacheKey = `${interactive ? 'i' : 'p'}:${key}`;
  const cached = markdownCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const html = markdownToSafeHtml(src, interactive);
  markdownCache.set(cacheKey, html);
  return html;
}

/* ════════════════════════════════════════════════════════════════════════════
   8. SPEECH ENGINE (ownership-aware, chunked, strict-mode safe)
   ════════════════════════════════════════════════════════════════════════════ */

function speechSupported() {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
  );
}

function buildSpeechText(text) {
  const clip = text.slice(0, SPEECH_LIMIT);
  let s = stripMarkdown(clip, { code: 'drop', urls: 'speak' });
  if (!s.trim()) s = stripMarkdown(clip, { code: 'keep', urls: 'speak' });
  s = s.replace(/(^|[^\p{L}\p{N}_])[#@](?=[\p{L}\p{N}_])/gu, '$1');
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/[.!?…。！？:;,]$/.test(l) ? l : `${l}.`))
    .join(' ')
    .trim();
}

function breakLong(sentence, max) {
  if (sentence.length <= max) return [sentence];
  const parts = [];
  let rest = sentence;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    const comma = rest.lastIndexOf(', ', max);
    if (comma > max * 0.5) cut = comma + 1;
    if (cut < max * 0.3) cut = max;
    const prev = rest.charCodeAt(cut - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) cut -= 1;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function splitForSpeech(text) {
  const chunks = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) chunks.push(cur.trim());
    cur = '';
  };
  for (const sentence of splitSentences(text)) {
    for (const piece of breakLong(sentence, SPEECH_CHUNK)) {
      if (cur && cur.length + 1 + piece.length > SPEECH_CHUNK) push();
      cur = cur ? `${cur} ${piece}` : piece;
    }
  }
  push();
  return chunks;
}

// One active session at a time. A session belongs to an `owner` (a card), and
// only the owner may stop it. A takeover notifies the previous owner once.
let activeSession = null;
let sessionSeq = 0;

function notify(session, state) {
  try {
    session.onState(state);
  } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:958')(error);
    /* a failing listener must not break speech */
  }
}

function endSession(session, state) {
  if (session.done) return;
  session.done = true; // guarantees the completion callback fires exactly once
  const wasActive = activeSession === session;
  if (wasActive) activeSession = null;
  if (wasActive && state !== 'ended') {
    try {
      window.speechSynthesis.cancel();
    } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:971')(error);
      /* ignore */
    }
  }
  notify(session, state);
}

function stopSpeechIfOwner(owner) {
  if (activeSession && activeSession.owner === owner) endSession(activeSession, 'cancelled');
}

function startSpeech({ owner, text, rate, voice, onState }) {
  if (!speechSupported()) return false;
  const chunks = splitForSpeech(text);
  if (!chunks.length) return false;
  const synth = window.speechSynthesis;

  if (activeSession) endSession(activeSession, 'cancelled'); // inform previous owner
  try {
    synth.cancel();
    if (synth.paused) synth.resume();
  } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:992')(error);
    /* ignore */
  }

  const session = { id: ++sessionSeq, owner, onState, done: false, index: 0, utterance: null };
  activeSession = session;

  const speakChunk = () => {
    if (session.done || activeSession !== session) return;
    try {
      const u = new window.SpeechSynthesisUtterance(chunks[session.index]);
      u.rate = Math.min(2, Math.max(0.5, Number(rate) || 1));
      if (voice) {
        u.voice = voice;
        if (voice.lang) u.lang = voice.lang;
      }
      u.onend = () => {
        if (session.done || activeSession !== session) return;
        session.index += 1;
        if (session.index >= chunks.length) endSession(session, 'ended');
        else speakChunk();
      };
      u.onerror = (e) => {
        if (session.done || activeSession !== session) return;
        const code = e && e.error;
        endSession(session, code === 'interrupted' || code === 'canceled' ? 'cancelled' : 'error');
      };
      session.utterance = u; // keep a reference (prevents premature GC in some browsers)
      synth.speak(u);
    } catch {
      endSession(session, 'error');
    }
  };

  notify(session, 'speaking');
  speakChunk();
  return true;
}

function dedupeVoices(list) {
  const seen = new Set();
  const out = [];
  for (const v of list || []) {
    const id = v && (v.voiceURI || v.name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(v);
  }
  return out.sort(
    (a, b) => (a.lang || '').localeCompare(b.lang || '') || (a.name || '').localeCompare(b.name || '')
  );
}

// Voices are only enumerated while the settings are open; listeners are
// added/removed with addEventListener (no global onvoiceschanged override).
function useVoices(enabled) {
  const [voices, setVoices] = useState([]);
  useEffect(() => {
    if (!enabled || !speechSupported()) return undefined;
    const synth = window.speechSynthesis;
    const load = () => {
      try {
        setVoices(dedupeVoices(synth.getVoices()));
      } catch (err) {
        __log.debug('TextCard speech voice lookup skipped:', err?.message);
        setVoices([]);
      }
    };
    load();
    if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', load);
    return () => {
      if (typeof synth.removeEventListener === 'function') synth.removeEventListener('voiceschanged', load);
    };
  }, [enabled]);
  return voices;
}

/* ════════════════════════════════════════════════════════════════════════════
   9. TRANSLATION (user-initiated, cancellable, chunked for provider limits)
   ════════════════════════════════════════════════════════════════════════════ */

class TranslationError extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

const utf8 = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const byteLen = (s) => (utf8 ? utf8.encode(s).length : s.length * 3);

function hardSplit(s, maxBytes) {
  const out = [];
  let cur = '';
  for (const ch of s) {
    if (cur && byteLen(cur + ch) > maxBytes) {
      out.push(cur);
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function chunkByBytes(text, maxBytes) {
  const units = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    if (byteLen(t) <= maxBytes) {
      units.push(t);
      continue;
    }
    for (const s of splitSentences(t)) {
      if (byteLen(s) <= maxBytes) units.push(s);
      else units.push(...hardSplit(s, maxBytes));
    }
  }
  const chunks = [];
  let cur = '';
  for (const u of units) {
    const joined = cur ? `${cur}\n${u}` : u;
    if (cur && byteLen(joined) > maxBytes) {
      chunks.push(cur);
      cur = u;
    } else {
      cur = joined;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function decodeEntities(s) {
  if (!/&[#a-z0-9]+;/i.test(s)) return s;
  try {
    const doc = new DOMParser().parseFromString(s, 'text/html'); // inert document
    return doc.documentElement.textContent || s;
  } catch {
    return s;
  }
}

async function requestTranslationChunk(chunk, lang, externalSignal) {
  if (externalSignal && externalSignal.aborted) throw new TranslationError('cancelled');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TRANSLATE_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (externalSignal) externalSignal.addEventListener('abort', onAbort, { once: true });
  try {
    // The source language is assumed to be English (existing behaviour).
    const url = `${TRANSLATE_ENDPOINT}?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(`en|${lang}`)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (res.status === 429) throw new TranslationError('rate');
    if (!res.ok) throw new TranslationError('provider');
    let data;
    try {
      data = await res.json();
    } catch {
      throw new TranslationError('provider');
    }
    const status = Number(data && data.responseStatus);
    const out = data && data.responseData && data.responseData.translatedText;
    if (status === 429) throw new TranslationError('rate');
    if (typeof out === 'string' && /MYMEMORY WARNING|USED ALL AVAILABLE/i.test(out)) {
      throw new TranslationError('rate');
    }
    if (Number.isFinite(status) && status !== 200) throw new TranslationError('provider');
    if (typeof out !== 'string' || !out.trim()) throw new TranslationError('empty');
    return decodeEntities(out);
  } catch (err) {
    if (err instanceof TranslationError) throw err;
    if (err && err.name === 'AbortError') throw new TranslationError(timedOut ? 'timeout' : 'cancelled');
    throw new TranslationError('network');
  } finally {
    clearTimeout(timer); // cleared on every path
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

async function translateText(text, lang, signal) {
  if (!LANGUAGE_BY_CODE.has(lang)) throw new TranslationError('provider');
  let plain = stripMarkdown(text, { code: 'drop', urls: 'drop' });
  if (!plain) throw new TranslationError('empty');
  let partial = false;
  if (plain.length > TRANSLATE_LIMIT) {
    plain = plain.slice(0, TRANSLATE_LIMIT);
    const nl = Math.max(plain.lastIndexOf('\n'), plain.lastIndexOf('. '));
    if (nl > TRANSLATE_LIMIT * 0.6) plain = plain.slice(0, nl + 1);
    partial = true;
  }
  const parts = [];
  for (const chunk of chunkByBytes(plain, TRANSLATE_CHUNK_BYTES)) {
    parts.push(await requestTranslationChunk(chunk, lang, signal));
  }
  return { text: parts.join('\n'), partial };
}

const TRANSLATION_ERRORS = {
  network: "Couldn't reach the translation service. Check your connection and try again.",
  timeout: 'The translation service took too long to respond. Please try again.',
  rate: 'The translation service is limiting requests right now. Please try again later.',
  provider: 'The translation service returned an error. Please try again.',
  empty: 'The service returned no translation for this text.',
};

/* ════════════════════════════════════════════════════════════════════════════
   10. CLIPBOARD + ANALYTICS HELPERS
   ════════════════════════════════════════════════════════════════════════════ */

function legacyCopy(value) {
  if (typeof document === 'undefined' || !document.body) return false;
  const active = document.activeElement;
  const sel = typeof document.getSelection === 'function' ? document.getSelection() : null;
  const saved = [];
  if (sel) for (let i = 0; i < sel.rangeCount; i++) saved.push(sel.getRangeAt(i));
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.setAttribute('readonly', '');
  ta.setAttribute('aria-hidden', 'true');
  ta.setAttribute('tabindex', '-1');
  Object.assign(ta.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '1px',
    height: '1px',
    padding: '0',
    border: '0',
    opacity: '0',
    fontSize: '16px', // avoids iOS zoom
    pointerEvents: 'none',
  });
  let ok = false;
  try {
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, value.length);
    ok = document.execCommand('copy') === true;
  } catch {
    ok = false;
  } finally {
    if (ta.parentNode) ta.parentNode.removeChild(ta);
    try {
      if (sel) {
        sel.removeAllRanges();
        saved.forEach((r) => sel.addRange(r));
      }
      if (active && typeof active.focus === 'function') active.focus({ preventScroll: true });
    } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:1252')(error);
      /* focus restoration is best-effort */
    }
  }
  return ok;
}

async function copyText(value) {
  if (!value) return false;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function' &&
      (typeof window === 'undefined' || window.isSecureContext !== false)
    ) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:1271')(error);
    /* permission denied / not focused → fall back */
  }
  return legacyCopy(value);
}

function emitAnalytics(callback, name, payload) {
  if (typeof callback !== 'function') return;
  try {
    const r = callback(name, payload);
    if (r && typeof r.then === 'function') r.then(undefined, () => {});
  } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:1282')(error);
    /* analytics must never break the user action */
  }
}

/* ════════════════════════════════════════════════════════════════════════════
   11. THEME
   ════════════════════════════════════════════════════════════════════════════ */

function useSystemDark(enabled) {
  const query = '(prefers-color-scheme: dark)';
  const [dark, setDark] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  );
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mql = window.matchMedia(query);
    const onChange = (e) => setDark(e.matches);
    setDark(mql.matches);
    if (mql.addEventListener) mql.addEventListener('change', onChange);
    else if (mql.addListener) mql.addListener(onChange);
    return () => {
      if (mql.removeEventListener) mql.removeEventListener('change', onChange);
      else if (mql.removeListener) mql.removeListener(onChange);
    };
  }, [enabled]);
  return dark;
}

const TONE_META = {
  positive: { label: 'Leans positive', Icon: Smile },
  negative: { label: 'Leans negative', Icon: Frown },
  mixed: { label: 'Mixed tone', Icon: Meh },
};

/* ════════════════════════════════════════════════════════════════════════════
   12. COMPONENT
   The outer component normalises input and keys the body by post identity, so
   every piece of per-post state (translation, expansion, copy, speech…) resets
   automatically, and cleanups (speech, requests, timers) run when a post changes.
   ════════════════════════════════════════════════════════════════════════════ */

function TextCardBody({ text, contentKey, tokens, isDark: isDarkProp, postId, onAnalytics, onNavigate }) {
  const reduceMotion = useReducedMotion();
  const uid = useId();
  const ids = {
    body: `${uid}-body`,
    summary: `${uid}-summary`,
    tts: `${uid}-tts`,
    translate: `${uid}-translate`,
    voice: `${uid}-voice`,
    speed: `${uid}-speed`,
    lang: `${uid}-lang`,
  };

  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showTts, setShowTts] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const [showTranslate, setShowTranslate] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechError, setSpeechError] = useState('');
  const [voiceURI, setVoiceURI] = useState('');
  const [speechRate, setSpeechRate] = useState(1);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [lang, setLang] = useState('es');
  const [tr, setTr] = useState({ status: 'idle' });
  const [copyStatus, setCopyStatus] = useState('idle');

  const mountedRef = useRef(true);
  const ownerRef = useRef(null);
  if (ownerRef.current === null) ownerRef.current = {};
  const proseRef = useRef(null);
  const copyTimerRef = useRef(null);
  const copyBusyRef = useRef(false);
  const lastAnalyticsRef = useRef(0);
  const abortRef = useRef(null);
  const reqIdRef = useRef(0);

  // Lifecycle: restores `mounted` on every setup (React Strict Mode safe) and
  // releases everything this card owns on cleanup.
  useEffect(() => {
    mountedRef.current = true;
    ensureStyles();
    setTtsSupported(speechSupported());
    const owner = ownerRef.current;
    return () => {
      mountedRef.current = false;
      clearTimeout(copyTimerRef.current);
      reqIdRef.current += 1;
      if (abortRef.current) abortRef.current.abort();
      stopSpeechIfOwner(owner); // only cancels speech this card started
    };
  }, []);

  // Theme: explicit token theme or isDark prop wins; otherwise follow the system.
  const tokenTheme = tokens && (tokens.theme === 'dark' || tokens.theme === 'light')
    ? tokens.theme
    : (tokens?.isDark === true ? 'dark'
      : tokens?.isDark === false ? 'light'
        : (isDarkProp === true ? 'dark' : isDarkProp === false ? 'light' : null));
  const systemDark = useSystemDark(!tokenTheme);
  const isDark = tokenTheme ? tokenTheme === 'dark' : systemDark;

  const rootStyle = useMemo(() => {
    const s = {};
    if (tokens && typeof tokens.border === 'string' && tokens.border) s['--tc-border'] = tokens.border;
    if (tokens && typeof tokens.textSecondary === 'string' && tokens.textSecondary) s['--tc-text-2'] = tokens.textSecondary;
    if (tokens && typeof tokens.primary === 'string' && tokens.primary) s['--tc-accent'] = tokens.primary;
    return s;
  }, [tokens]);

  const hasText = text.trim().length > 0;
  const interactive = typeof onNavigate === 'function';
  const analysis = useMemo(() => (hasText ? getAnalysis(text, contentKey) : null), [hasText, text, contentKey]);
  const clip = useMemo(() => clipForRender(text), [text]);
  const html = useMemo(() => {
    if (!hasText) return '';
    const key = clip.clipped ? hashKey(clip.text) : contentKey;
    return getRenderedHtml(clip.text, key, interactive);
  }, [hasText, clip, contentKey, interactive]);

  const summary = analysis ? analysis.summary : null;
  const toneMeta = analysis && analysis.tone ? TONE_META[analysis.tone] : null;
  const topic = analysis && analysis.topic !== 'General' ? analysis.topic : null;
  const readingMinutes = analysis ? analysis.readingMinutes : null;
  const hasMeta = Boolean(readingMinutes || toneMeta || topic);

  // Measure real rendered height (not character count) to decide collapsing.
  useEffect(() => {
    const el = proseRef.current;
    if (!el) {
      setOverflowing(false);
      return undefined;
    }
    const measure = () => {
      if (!el.offsetHeight) return;
      setOverflowing(el.offsetHeight > COLLAPSE_PX + COLLAPSE_SLACK);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [html]);
  const collapsed = overflowing && !expanded;

  /* ── mentions / hashtags ───────────────────────────────────────────────── */
  const activateToken = useCallback(
    (target, event) => {
      if (typeof onNavigate !== 'function' || !(target instanceof Element)) return false;
      const mention = target.closest('.arvdoul-mention');
      const tag = mention ? null : target.closest('.arvdoul-hashtag');
      const el = mention || tag;
      if (!el) return false;
      event.stopPropagation();
      try {
        if (mention) {
          const handle = String(mention.textContent || '').replace(/^@/, '').trim();
          if (handle) onNavigate(`/profile/${encodeURIComponent(handle)}`);
        } else {
          const t = String(tag.textContent || '').replace(/^#/, '').trim();
          if (t) onNavigate(`/search?q=${encodeURIComponent(`#${t}`)}`);
        }
      } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:1451')(error);
        /* navigation errors belong to the host app */
      }
      return true;
    },
    [onNavigate]
  );
  const handleProseClick = useCallback((e) => void activateToken(e.target, e), [activateToken]);
  const handleProseKeyDown = useCallback(
    (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (activateToken(e.target, e)) e.preventDefault();
    },
    [activateToken]
  );
  const handleBodyFocus = useCallback(() => {
    if (collapsed) setExpanded(true); // never leave keyboard focus inside clipped content
  }, [collapsed]);

  /* ── speech ────────────────────────────────────────────────────────────── */
  const voices = useVoices(showTts && showVoice);
  useEffect(() => {
    if (voiceURI && voices.length && !voices.some((v) => (v.voiceURI || v.name) === voiceURI)) {
      setVoiceURI('');
    }
  }, [voices, voiceURI]);

  const toggleSpeech = useCallback(() => {
    const owner = ownerRef.current;
    if (speaking) {
      stopSpeechIfOwner(owner);
      setSpeaking(false);
      return;
    }
    setSpeechError('');
    const speakable = buildSpeechText(text);
    if (!speakable) {
      setSpeechError('There is no readable text in this post.');
      return;
    }
    let voice = null;
    try {
      voice = window.speechSynthesis.getVoices().find((v) => (v.voiceURI || v.name) === voiceURI) || null;
    } catch {
      voice = null;
    }
    const started = startSpeech({
      owner,
      text: speakable,
      rate: speechRate,
      voice,
      onState: (state) => {
        if (!mountedRef.current) return;
        if (state === 'speaking') {
          setSpeaking(true);
          return;
        }
        setSpeaking(false);
        if (state === 'error') setSpeechError("Couldn't play audio. Try another voice or try again.");
      },
    });
    if (!started) setSpeechError('Speech playback is not available in this browser.');
  }, [speaking, text, voiceURI, speechRate]);

  /* ── translation ───────────────────────────────────────────────────────── */
  const isCurrentRequest = (id) => id === reqIdRef.current && mountedRef.current;

  const cancelTranslation = useCallback(() => {
    reqIdRef.current += 1; // invalidates any in-flight response
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = null;
  }, []);

  const runTranslation = useCallback(async () => {
    if (!LANGUAGE_BY_CODE.has(lang)) return;
    cancelTranslation();
    const cacheKey = `${lang}:${contentKey}`;
    const cached = translationCache.get(cacheKey);
    if (cached) {
      setTr({ status: 'success', lang, text: cached.text, partial: cached.partial });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const id = reqIdRef.current;
    setTr({ status: 'loading', lang });
    try {
      const result = await translateText(text, lang, controller.signal);
      if (!isCurrentRequest(id)) return;
      translationCache.set(cacheKey, result);
      setTr({ status: 'success', lang, text: result.text, partial: result.partial });
    } catch (err) {
      if (!isCurrentRequest(id)) return;
      const kind = err instanceof TranslationError ? err.kind : 'network';
      if (kind === 'cancelled') setTr({ status: 'idle' });
      else setTr({ status: kind === 'empty' ? 'empty' : 'error', kind, lang });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [lang, text, contentKey, cancelTranslation]);

  const handleLangChange = useCallback(
    (e) => {
      const next = e.target.value;
      if (!LANGUAGE_BY_CODE.has(next)) return;
      cancelTranslation();
      setLang(next);
      setTr({ status: 'idle' }); // the previous result belongs to another language
    },
    [cancelTranslation]
  );

  const handleCancelTranslation = useCallback(() => {
    cancelTranslation();
    setTr({ status: 'idle' });
  }, [cancelTranslation]);

  /* ── copy ──────────────────────────────────────────────────────────────── */
  const handleCopy = useCallback(async () => {
    if (copyBusyRef.current || !text.trim()) return;
    copyBusyRef.current = true;
    let ok = false;
    try {
      ok = await copyText(text);
    } catch {
      ok = false;
    }
    copyBusyRef.current = false;
    if (!mountedRef.current) return;
    clearTimeout(copyTimerRef.current);
    setCopyStatus(ok ? 'copied' : 'failed');
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopyStatus('idle');
    }, ok ? 2000 : 2500);
    if (!ok) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(20);
    } catch (error) { logIgnored('src/screens/PostCard/TextCard.jsx:1588')(error);
      /* vibration is optional */
    }
    const now = Date.now();
    if (now - lastAnalyticsRef.current >= 1000) {
      lastAnalyticsRef.current = now;
      emitAnalytics(onAnalytics, 'text_copy', { postId });
    }
  }, [text, onAnalytics, postId]);

  /* ── motion ────────────────────────────────────────────────────────────── */
  const panelTransition = reduceMotion ? { duration: 0 } : { duration: 0.28, ease: [0.22, 1, 0.36, 1] };
  const panelMotion = {
    initial: { height: 0, opacity: 0 },
    animate: { height: 'auto', opacity: 1 },
    exit: { height: 0, opacity: 0 },
    transition: panelTransition,
  };

  const loading = tr.status === 'loading';
  const selectedLang = LANGUAGE_BY_CODE.get(lang);
  const canListen = ttsSupported && hasText;
  const rateLabel = `${speechRate.toFixed(1)}×`;

  return (
    <motion.article
      className="arv-tc"
      data-theme={isDark ? 'dark' : 'light'}
      style={rootStyle}
      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
      transition={reduceMotion ? { duration: 0 } : { type: 'spring', damping: 25, stiffness: 300 }}
    >
      {hasMeta && (
        <ul className="arv-tc__meta" aria-label="Post details">
          {readingMinutes ? (
            <li className="arv-tc__chip" title="Estimated reading time">
              <BookOpen size={12} aria-hidden="true" focusable="false" />
              <span>{readingMinutes} min read</span>
            </li>
          ) : null}
          {topic ? (
            <li className="arv-tc__chip" title="Topic guessed from keywords">
              <Hash size={12} aria-hidden="true" focusable="false" />
              <span>{topic}</span>
            </li>
          ) : null}
          {toneMeta ? (
            <li className="arv-tc__chip" title="Rough keyword-based estimate for English text. It can be wrong.">
              <toneMeta.Icon size={12} aria-hidden="true" focusable="false" />
              <span>{toneMeta.label}</span>
            </li>
          ) : null}
        </ul>
      )}

      {hasText ? (
        <>
          <div
            className="arv-tc__body"
            id={ids.body}
            data-collapsed={collapsed ? 'true' : 'false'}
            onFocus={handleBodyFocus}
          >
            <div
              ref={proseRef}
              className="arv-tc__prose prose"
              style={{ color: 'var(--arv-text-primary)' }}
              onClick={handleProseClick}
              onKeyDown={handleProseKeyDown}
              // Sanitised by DOMPurify (final step of the markdown pipeline).
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </div>
          {overflowing && (
            <button
              type="button"
              className="arv-tc__more"
              aria-expanded={expanded}
              aria-controls={ids.body}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? 'Show less' : 'Show more'}
            </button>
          )}
          {clip.clipped && (
            <p className="arv-tc__note">Showing the first part of a long post. Copy includes the full text.</p>
          )}

          <div className="arv-tc__actions">
            {summary && (
              <button
                type="button"
                className="arv-tc__btn"
                aria-expanded={showSummary}
                aria-controls={showSummary ? ids.summary : undefined}
                onClick={() => setShowSummary((v) => !v)}
              >
                <Sparkles size={14} aria-hidden="true" focusable="false" />
                Summary
                <ChevronDown className="arv-tc__chev" size={14} aria-hidden="true" focusable="false" />
              </button>
            )}
            {canListen && (
              <button
                type="button"
                className="arv-tc__btn"
                aria-expanded={showTts}
                aria-controls={showTts ? ids.tts : undefined}
                onClick={() => setShowTts((v) => !v)}
              >
                <Volume2 size={14} aria-hidden="true" focusable="false" />
                Listen
                <ChevronDown className="arv-tc__chev" size={14} aria-hidden="true" focusable="false" />
              </button>
            )}
            <button
              type="button"
              className="arv-tc__btn"
              aria-expanded={showTranslate}
              aria-controls={showTranslate ? ids.translate : undefined}
              onClick={() => setShowTranslate((v) => !v)}
            >
              <Languages size={14} aria-hidden="true" focusable="false" />
              Translate
              <ChevronDown className="arv-tc__chev" size={14} aria-hidden="true" focusable="false" />
            </button>
            <button
              type="button"
              className="arv-tc__btn arv-tc__btn--quiet arv-tc__spacer"
              onClick={handleCopy}
              title="Copy post text"
            >
              {copyStatus === 'copied' ? (
                <Check size={14} aria-hidden="true" focusable="false" />
              ) : copyStatus === 'failed' ? (
                <AlertCircle size={14} aria-hidden="true" focusable="false" />
              ) : (
                <Copy size={14} aria-hidden="true" focusable="false" />
              )}
              {copyStatus === 'copied' ? 'Copied' : copyStatus === 'failed' ? "Couldn't copy" : 'Copy'}
            </button>
            <span className="arv-tc__sr" role="status" aria-live="polite">
              {copyStatus === 'copied' ? 'Copied to clipboard' : copyStatus === 'failed' ? 'Could not copy text' : ''}
            </span>
          </div>

          {/* Summary */}
          <AnimatePresence initial={false}>
            {showSummary && summary && (
              <motion.section
                key="summary"
                id={ids.summary}
                aria-label="Summary"
                className="arv-tc__panelwrap"
                {...panelMotion}
              >
                <div className="arv-tc__panel arv-tc__panel--summary">
                  <p className="arv-tc__panel-title">Summary</p>
                  <p className="arv-tc__panel-text">{summary}</p>
                  <p className="arv-tc__caption">Key sentences picked automatically from this post.</p>
                </div>
              </motion.section>
            )}
          </AnimatePresence>

          {/* Listen */}
          <AnimatePresence initial={false}>
            {showTts && canListen && (
              <motion.section
                key="tts"
                id={ids.tts}
                aria-label="Listen"
                className="arv-tc__panelwrap"
                {...panelMotion}
              >
                <div className="arv-tc__panel">
                  <div className="arv-tc__row arv-tc__row--center">
                    <button type="button" className="arv-tc__btn arv-tc__btn--primary" onClick={toggleSpeech}>
                      {speaking ? (
                        <Square size={13} aria-hidden="true" focusable="false" />
                      ) : (
                        <Play size={13} aria-hidden="true" focusable="false" />
                      )}
                      {speaking ? 'Stop' : 'Read aloud'}
                    </button>
                    <button
                      type="button"
                      className="arv-tc__btn"
                      aria-expanded={showVoice}
                      aria-controls={showVoice ? `${ids.tts}-settings` : undefined}
                      onClick={() => setShowVoice((v) => !v)}
                    >
                      <Settings size={14} aria-hidden="true" focusable="false" />
                      Voice and speed
                    </button>
                  </div>
                  <div aria-live="polite">
                    {speaking && <p className="arv-tc__caption">Reading aloud…</p>}
                    {speechError && (
                      <p className="arv-tc__msg" role="alert">
                        <AlertCircle size={15} aria-hidden="true" focusable="false" />
                        <span>{speechError}</span>
                      </p>
                    )}
                  </div>
                  {showVoice && (
                    <div className="arv-tc__settings" id={`${ids.tts}-settings`}>
                      <div className="arv-tc__field">
                        <label className="arv-tc__label" htmlFor={ids.voice}>
                          Voice
                        </label>
                        {voices.length > 0 ? (
                          <select
                            id={ids.voice}
                            aria-label="Voice"
                            className="arv-tc__select"
                            value={voiceURI}
                            onChange={(e) => setVoiceURI(e.target.value)}
                          >
                            <option value="">Device default</option>
                            {voices.map((v) => {
                              const id = v.voiceURI || v.name;
                              return (
                                <option key={id} value={id}>
                                  {v.name}
                                  {v.lang ? ` (${v.lang})` : ''}
                                </option>
                              );
                            })}
                          </select>
                        ) : (
                          <p className="arv-tc__caption" id={ids.voice} style={{ margin: 0 }}>
                            Your device&rsquo;s default voice will be used.
                          </p>
                        )}
                      </div>
                      <div className="arv-tc__field">
                        <label className="arv-tc__label" htmlFor={ids.speed}>
                          Speed
                        </label>
                        <div className="arv-tc__rangeline">
                          <input
                            id={ids.speed}
                            aria-label="Speed"
                            className="arv-tc__range"
                            type="range"
                            min="0.5"
                            max="2"
                            step="0.1"
                            value={speechRate}
                            aria-valuetext={`${speechRate.toFixed(1)} times normal speed`}
                            onChange={(e) => {
                              const v = parseFloat(e.target.value);
                              if (Number.isFinite(v)) setSpeechRate(Math.round(v * 10) / 10);
                            }}
                          />
                          <span className="arv-tc__rangeval" aria-hidden="true">
                            {rateLabel}
                          </span>
                        </div>
                        {speaking && <p className="arv-tc__caption" style={{ margin: 0 }}>Changes apply the next time you press Read aloud.</p>}
                      </div>
                    </div>
                  )}
                </div>
              </motion.section>
            )}
          </AnimatePresence>

          {/* Translate */}
          <AnimatePresence initial={false}>
            {showTranslate && (
              <motion.section
                key="translate"
                id={ids.translate}
                aria-label="Translate"
                className="arv-tc__panelwrap"
                {...panelMotion}
              >
                <div className="arv-tc__panel">
                  <div className="arv-tc__row">
                    <div className="arv-tc__field arv-tc__grow">
                      <label className="arv-tc__label" htmlFor={ids.lang}>
                        Translate to
                      </label>
                      <select
                        id={ids.lang}
                        aria-label="Translate to"
                        className="arv-tc__select"
                        value={lang}
                        onChange={handleLangChange}
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.label} — {l.native}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="arv-tc__row-actions">
                      {loading && (
                        <button type="button" className="arv-tc__btn arv-tc__btn--quiet" onClick={handleCancelTranslation}>
                          Cancel
                        </button>
                      )}
                      <button
                        type="button"
                        className="arv-tc__btn arv-tc__btn--primary"
                        onClick={runTranslation}
                        disabled={loading}
                        aria-busy={loading}
                      >
                        {loading ? (
                          <>
                            <span className="arv-tc__spin" aria-hidden="true" />
                            Translating…
                          </>
                        ) : (
                          'Translate'
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="arv-tc__live" aria-live="polite" aria-atomic="true">
                    {tr.status === 'success' && (
                      <div className="arv-tc__result">
                        <p className="arv-tc__result-label">
                          {selectedLang ? `${selectedLang.label} · ${selectedLang.native}` : 'Translation'}
                        </p>
                        <p className="arv-tc__result-text" lang={tr.lang}>
                          {tr.text}
                        </p>
                        {tr.partial && (
                          <p className="arv-tc__caption">Only the first part of this post was translated.</p>
                        )}
                      </div>
                    )}
                    {(tr.status === 'error' || tr.status === 'empty') && (
                      <>
                        <p className="arv-tc__msg">
                          <AlertCircle size={15} aria-hidden="true" focusable="false" />
                          <span>{TRANSLATION_ERRORS[tr.kind] || TRANSLATION_ERRORS.provider}</span>
                        </p>
                        <div style={{ marginTop: 10 }}>
                          <button type="button" className="arv-tc__btn" onClick={runTranslation}>
                            <RefreshCw size={14} aria-hidden="true" focusable="false" />
                            Try again
                          </button>
                        </div>
                      </>
                    )}
                    {loading && <span className="arv-tc__sr">Translating</span>}
                  </div>

                  <p className="arv-tc__caption">
                    Assumes the post is in English. Pressing Translate sends this post&rsquo;s text to MyMemory, an
                    external translation service. Nothing is sent automatically.
                  </p>
                </div>
              </motion.section>
            )}
          </AnimatePresence>
        </>
      ) : (
        <p className="arv-tc__empty">This post has no text.</p>
      )}
    </motion.article>
  );
}

const TextCard = React.memo(function TextCard({ content, tokens, isDark, postId, onAnalytics, onNavigate }) {
  const text = useMemo(() => normalizeContent(content), [content]);
  const contentKey = useMemo(() => hashKey(text), [text]);
  const identity = `${postId === undefined || postId === null ? '' : String(postId)}|${contentKey}`;
  return (
    <TextCardBody
      key={identity}
      text={text}
      contentKey={contentKey}
      tokens={tokens}
      isDark={isDark}
      postId={postId}
      onAnalytics={onAnalytics}
      onNavigate={onNavigate}
    />
  );
});

TextCard.displayName = 'TextCard';
export default TextCard;