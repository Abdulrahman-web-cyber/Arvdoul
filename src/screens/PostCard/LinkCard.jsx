// src/screens/PostCard/LinkCard.jsx
//
// Arvdoul Aether Glass — compact link-preview card.
//
// Styling
// -------
// PostCard.jsx styles itself with its own injected `pc-*` stylesheet; it does
// not rely on Tailwind utility classes. This card therefore ships its own small
// scoped stylesheet (`lc-*` classes), injected once for the whole feed in the
// same way PostCard injects its own. Nothing here depends on Tailwind being
// present. The only values set inline are validated CSS custom properties.
//
// The card sits inside PostCard's blurred `.pc-card`, so it adds no backdrop
// blur of its own. Its 14px side gutter matches PostCard's `.pc-embed`.
//
// Not verified (not executable from this file alone):
//   - LazyImage internals (whether it forwards `onError`; if not, a failed
//     thumbnail just stays on the neutral media surface).
//   - Real-browser behavior of provider embeds.
//   - Whether the parent wraps this card in AnimatePresence (`exit` is inert
//     without it).
//   - Nothing in this file has been run or tested.
//
// The card only validates URL structure and protocol. It cannot establish that
// a destination is trustworthy. It has no metadata backend and never invents
// titles, summaries, images or counts.

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from 'framer-motion';
import { ExternalLink, Globe, Play, Share2, X } from "lucide-react";
import { toast } from 'sonner';
import { LazyImage } from '../../components/Shared/LazyImage';
import { tokens, brandRgba } from '../../design-system/tokens.js';
import { sanitizeExternalUrl } from '../../config/messagingContracts.js';

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 280;

// Upper bound on how long the preview shows its loading state before offering a
// retry / external link. An iframe `load` event does not prove playback works.
const VIDEO_LOAD_TIMEOUT_MS = 12000;

/* -------------------------------------------------------------------------- */
/* Scoped stylesheet (injected once, like PostCard's own stylesheet)          */
/* -------------------------------------------------------------------------- */

const LINKCARD_CSS = `
.lc-root,.lc-err{display:block;position:relative;box-sizing:border-box;min-width:0;max-width:100%;margin:4px 14px 10px;overflow:hidden;border-radius:18px;border:1px solid var(--lc-border);background-color:var(--lc-bg);background-image:var(--lc-sheen);box-shadow:var(--lc-shadow);color:var(--lc-text);font-family:inherit;text-align:left;-webkit-tap-highlight-color:transparent;transition:border-color .16s ease,box-shadow .16s ease}
@media (hover:hover){.lc-root:hover{border-color:rgba(140,160,255,.32)}}
.lc-root *,.lc-root *::before,.lc-root *::after,.lc-err *,.lc-err *::before,.lc-err *::after{box-sizing:border-box}
.lc-root h4,.lc-root p,.lc-err p{margin:0}

/* controls: reset + one focus system (outline, so forced-colors keeps it) */
.lc-ctl{margin:0;font-family:inherit;cursor:pointer;-webkit-appearance:none;appearance:none;touch-action:manipulation;text-decoration:none}
.lc-ctl:focus-visible{outline:2px solid var(--lc-focus);outline-offset:2px}
.lc-ctl--media:focus-visible{outline-color:#fff;outline-offset:-3px}

/* media */
.lc-media{padding:6px 6px 0}
.lc-ratio{position:relative;width:100%;height:0;padding-bottom:56.25%;overflow:hidden;border-radius:12px;background:linear-gradient(135deg,${tokens.color.bg.darkDeep} 0%,#1B1456 100%)}
.lc-ratio--image{padding-bottom:50%;background:var(--lc-media-bg)}
.lc-ratio--open{background:#000}
.lc-abs{position:absolute;top:0;right:0;bottom:0;left:0}
.lc-fill{display:block;width:100%;height:100%;object-fit:cover}
.lc-edge{position:absolute;top:0;right:0;bottom:0;left:0;pointer-events:none;border-radius:inherit;box-shadow:inset 0 0 0 1px rgba(127,127,127,.18)}
.lc-imgfail{display:flex;align-items:center;justify-content:center;width:100%;height:100%;color:var(--lc-text2);background-image:linear-gradient(135deg,${brandRgba('.10')} 0%,rgba(8,51,207,.08) 100%)}
.lc-imgfail svg{opacity:.5}

.lc-play{position:absolute;top:0;right:0;bottom:0;left:0;display:block;width:100%;height:100%;padding:0;border:0;background:none;color:#fff}
.lc-play-center{position:absolute;top:0;right:0;bottom:0;left:0;display:flex;align-items:center;justify-content:center}
.lc-play-disc{display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:50%;background:rgba(0,0,0,.5);color:#fff;box-shadow:0 0 0 1px rgba(255,255,255,.3);transition:transform .15s ease}
.lc-play:active .lc-play-disc{transform:scale(.95)}
.lc-frame{position:absolute;top:0;left:0;width:100%;height:100%;border:0}
.lc-veil{position:absolute;top:0;right:0;bottom:0;left:0;z-index:10;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,${tokens.color.bg.darkDeep} 0%,#1B1456 100%);color:rgba(255,255,255,.88);font-size:12px}
.lc-veil--col{flex-direction:column;gap:10px;padding:0 16px;text-align:center}
.lc-veil p{font-size:12px;font-weight:500;color:#fff}
.lc-veil-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px}
.lc-spin{display:inline-block;width:16px;height:16px;margin-right:8px;border-radius:50%;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;animation:lc-spin .8s linear infinite}
@keyframes lc-spin{to{transform:rotate(360deg)}}
.lc-vbtn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 12px;border:0;border-radius:12px;background:rgba(255,255,255,.15);color:#fff;font-size:12px;font-weight:600;line-height:1}
.lc-vbtn:active{background:rgba(255,255,255,.25)}
.lc-close{position:absolute;top:8px;right:8px;z-index:20;display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;transition:transform .15s ease}
.lc-close:active{transform:scale(.95)}

/* body */
.lc-body{min-width:0;padding:10px 14px 12px}
.lc-body--plain{padding-top:14px}
.lc-title{font-size:16px;font-weight:600;line-height:1.28;color:var(--lc-text);overflow-wrap:anywhere;word-break:break-word;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}
.lc-title--video{font-size:15px}
.lc-title--text{font-size:17px}
.lc-pub{margin-top:4px;font-size:11px;font-weight:500;line-height:16px;color:var(--lc-text2)}
.lc-headid{font-size:16px;font-weight:600;line-height:1.3;color:var(--lc-text)}
.lc-id{display:flex;align-items:center;gap:6px;min-width:0}
.lc-id-host{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lc-id-tag{flex:none;font-size:10px;font-weight:500;opacity:.7}
.lc-fav{display:flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px}
.lc-fav img{display:block;width:16px;height:16px;border-radius:4px}
.lc-fav svg{opacity:.7}
.lc-desc{margin-top:6px;font-size:12px;font-weight:400;line-height:1.45;color:var(--lc-text2);overflow-wrap:anywhere;word-break:break-word;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}

/* actions */
.lc-actions{display:flex;align-items:center;gap:8px;margin-top:10px}
.lc-open{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:80px;height:36px;padding:0 14px;border:1px solid var(--lc-open-border);border-radius:12px;background:var(--lc-open-bg);color:var(--lc-open-text);font-size:12px;font-weight:600;line-height:1;transition:transform .15s ease,filter .15s ease}
.lc-open svg,.lc-vbtn svg,.lc-share svg{flex:none}
.lc-open:active{transform:scale(.97);filter:brightness(.9)}
.lc-share{display:inline-flex;flex:none;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:1px solid transparent;border-radius:12px;background:rgba(127,127,127,.10);color:var(--lc-text2);transition:transform .15s ease,background-color .15s ease}
.lc-share:active{transform:scale(.95);background:rgba(127,127,127,.26)}
@media (hover:hover){
  .lc-open:hover{filter:brightness(1.1)}
  .lc-share:hover{background:rgba(127,127,127,.18)}
}

/* error fallback */
.lc-err{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:12px 14px}
.lc-err-icon{display:flex;flex:none;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:var(--lc-danger-bg);color:var(--lc-danger);font-size:12px;font-weight:700;line-height:1}
.lc-err-text{flex:1 1 0;min-width:0}
.lc-err-title{font-size:13px;font-weight:600;line-height:1.3}
.lc-err-host{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:1.3;color:var(--lc-text2)}
.lc-err-actions{display:flex;align-items:center;gap:8px}
.lc-retry{display:inline-flex;align-items:center;height:36px;padding:0 12px;border:1px solid transparent;border-radius:12px;background:rgba(127,127,127,.10);color:var(--lc-text);font-size:12px;font-weight:600;line-height:1}
.lc-retry:active{background:rgba(127,127,127,.26)}
@media (hover:hover){.lc-retry:hover{background:rgba(127,127,127,.18)}}

@media (prefers-reduced-transparency:reduce){
  .lc-root,.lc-err{background-color:var(--lc-solid);background-image:none}
}
@media (forced-colors:active){
  .lc-root,.lc-err{border-color:CanvasText}
  .lc-open,.lc-share,.lc-retry,.lc-vbtn{border:1px solid ButtonText}
  .lc-play-disc,.lc-close{background:ButtonFace;color:ButtonText;box-shadow:0 0 0 1px ButtonText}
  .lc-ctl:focus-visible{outline-color:Highlight}
  .lc-ctl--media:focus-visible{outline-color:Highlight}
}
@media (prefers-reduced-motion:reduce){
  .lc-root *,.lc-err *{transition:none!important;animation:none!important}
  .lc-open:active,.lc-share:active,.lc-close:active,.lc-play:active .lc-play-disc{transform:none}
}
`;

const LINKCARD_STYLE_ID = 'arvdoul-linkcard-styles';
(function ensureLinkCardStyles() {
  if (typeof document === 'undefined' || !document.head || document.getElementById(LINKCARD_STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = LINKCARD_STYLE_ID;
  el.textContent = LINKCARD_CSS;
  document.head.appendChild(el);
})();

/* -------------------------------------------------------------------------- */
/* Safe wrappers (logging / analytics must never break the card)              */
/* -------------------------------------------------------------------------- */

const safeLog = (level, ...args) => {
  try {
    const fn = __log && __log[level];
    if (typeof fn === 'function') fn.apply(__log, args);
  } catch (error) { logIgnored('src/screens/PostCard/LinkCard.jsx:163')(error);
    /* a failing logger must never prevent rendering or interaction */
  }
};

const safeTrack = (onAnalytics, event, data) => {
  if (typeof onAnalytics !== 'function') return;
  try {
    const result = onAnalytics(event, data);
    if (result && typeof result.catch === 'function') {
      result.catch((err) => safeLog('warn', 'LinkCard analytics failed:', err));
    }
  } catch (err) {
    safeLog('warn', 'LinkCard analytics failed:', err);
  }
};

/* -------------------------------------------------------------------------- */
/* Text normalisation                                                         */
/* -------------------------------------------------------------------------- */

// Removes control and bidi-override characters (used for visual spoofing),
// collapses whitespace, and bounds the length.
const normalizeText = (value, max) => {
  if (typeof value !== 'string') return '';
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1).trimEnd()}…`;
};

/* -------------------------------------------------------------------------- */
/* URL pipeline: validate -> parse -> normalise -> classify -> embed          */
/* -------------------------------------------------------------------------- */

const HOSTNAME_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)$/i;

// Parses once and accepts only plain http(s) URLs without embedded credentials.
const parseExternalUrl = (raw) => {
  if (typeof raw !== 'string') return null;
  const input = raw.trim();
  const sanitized = sanitizeExternalUrl(input);
  if (!sanitized || sanitized.length > MAX_URL_LENGTH) return null;

  let url;
  try {
    url = new URL(sanitized);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname || url.hostname.length > 253 || !HOSTNAME_PATTERN.test(url.hostname)) return null;
  return url;
};

// Image URLs may be relative to the linked page; they are resolved against it
// and then held to the same http(s) / no-credentials policy.
const resolveImageUrl = (raw, base) => {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > MAX_URL_LENGTH) return '';
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
};

// Analytics keeps the existing `url` field but drops the fragment and any query
// parameter whose name suggests a credential, token, code or session value.
const SENSITIVE_PARAM = /token|secret|passw|pwd|auth|session|sig|cred|jwt|bearer|otp|code|key|sid|state|ticket|access|refresh|nonce/i;

const toAnalyticsUrl = (url) => {
  try {
    const clean = new URL(url.href);
    clean.hash = '';
    Array.from(clean.searchParams.keys()).forEach((name) => {
      if (SENSITIVE_PARAM.test(name)) clean.searchParams.delete(name);
    });
    return clean.href;
  } catch {
    return `${url.origin}${url.pathname}`;
  }
};

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com']);

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
// Both are 11 characters long and would otherwise pass the ID check.
const YOUTUBE_RESERVED_IDS = new Set(['videoseries', 'live_stream']);
const VIMEO_ID = /^\d{1,12}$/;
const VIMEO_HASH = /^[A-Za-z0-9]{6,32}$/;

// Single source of truth for provider detection AND embed construction.
// Supported: YouTube (watch, youtu.be, shorts, live, embed) and Vimeo
// (/{id}, /{id}/{hash}, /channels/{name}/{id}, /groups/{name}/videos/{id},
// player.vimeo.com/video/{id}). Anything else, TikTok included, is an ordinary
// external link and never gets a play control.
const detectVideo = (url) => {
  const host = url.hostname;
  const segments = url.pathname.split('/').filter(Boolean);

  let youtubeId = null;
  if (host === 'youtu.be') {
    youtubeId = segments[0] || null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (segments[0] === 'watch') youtubeId = url.searchParams.get('v');
    else if (segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'embed') youtubeId = segments[1] || null;
  }
  if (youtubeId && YOUTUBE_ID.test(youtubeId) && !YOUTUBE_RESERVED_IDS.has(youtubeId)) {
    return {
      provider: 'youtube',
      label: 'YouTube',
      // youtube-nocookie.com avoids tracking cookies until playback starts.
      // autoplay=1 is only ever reached after an explicit click on the thumbnail.
      embedUrl: `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&playsinline=1`,
    };
  }

  let vimeoId = null;
  let vimeoHash = null;
  if (VIMEO_HOSTS.has(host)) {
    if (segments[0] && VIMEO_ID.test(segments[0])) {
      vimeoId = segments[0];
      vimeoHash = segments[1] || null;
    } else if (segments[0] === 'channels' && segments.length >= 3) {
      vimeoId = segments[2];
    } else if (segments[0] === 'groups' && segments[2] === 'videos') {
      vimeoId = segments[3] || null;
    }
  } else if (host === 'player.vimeo.com' && segments[0] === 'video') {
    vimeoId = segments[1] || null;
    vimeoHash = url.searchParams.get('h');
  }
  if (vimeoId && VIMEO_ID.test(vimeoId)) {
    const hashPart = vimeoHash && VIMEO_HASH.test(vimeoHash) ? `&h=${vimeoHash}` : '';
    return {
      provider: 'vimeo',
      label: 'Vimeo',
      embedUrl: `https://player.vimeo.com/video/${vimeoId}?autoplay=1&dnt=1${hashPart}`,
    };
  }

  return null;
};

const canRequestFavicon = (hostname) =>
  /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(hostname) && !/^\d+(\.\d+){3}$/.test(hostname);

// Parses the raw URL exactly once and returns everything the card needs.
// Returns null for anything that is not a safe http(s) destination.
const buildLinkModel = (raw) => {
  const url = parseExternalUrl(raw);
  if (!url) return null;

  const hostname = url.hostname;
  const bare = hostname.startsWith('www.') ? hostname.slice(4) : hostname;
  return {
    href: url.href,
    // Punycode is shown as-is on purpose: it is the real destination and keeps
    // look-alike (homograph) hostnames distinguishable.
    displayHost: url.port ? `${bare}:${url.port}` : bare,
    analyticsUrl: toAnalyticsUrl(url),
    // Google's favicon service is the pre-existing dependency (the requested
    // domain is visible to it); no other provider is added. Hosts that are not
    // public domains are never sent to it.
    faviconSrc: canRequestFavicon(hostname)
      ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=32`
      : '',
    video: detectVideo(url),
  };
};

/* -------------------------------------------------------------------------- */
/* Tokens and theme                                                           */
/* -------------------------------------------------------------------------- */

// Every externally supplied value that influences rendering.
const TOKEN_KEYS = [
  'isDark',
  'cardBg',
  'cardBgAlt',
  'border',
  'text',
  'textSecondary',
  'shadowAmbient',
  'shadowDirectional',
  'focus',
  'focusRing',
  'primary',
];

const tokensEqual = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return TOKEN_KEYS.every((key) => a[key] === b[key]);
};

const DARK_FALLBACK = {
  cardBg: 'rgba(18, 28, 72, 0.48)',
  border: 'rgba(255, 255, 255, 0.14)',
  text: '#F3F5FF',
  textSecondary: 'rgba(214, 221, 250, 0.72)',
  ambient: '0 1px 2px rgba(0, 0, 0, 0.45)',
  directional: '0 14px 26px -18px rgba(0, 0, 0, 0.65)',
  edge: 'rgba(255, 255, 255, 0.22)',
  inner: 'rgba(255, 255, 255, 0.05)',
  solid: '#0A0F2C',
  sheen: 'rgba(255, 255, 255, 0.09)',
  focus: '#A9A6FF',
  mediaBg: 'rgba(255, 255, 255, 0.05)',
  openBg: `linear-gradient(135deg, ${brandRgba(0.24)} 0%, rgba(5, 91, 251, 0.24) 100%)`,
  openText: '#E4E2FF',
  openBorder: 'rgba(150, 140, 255, 0.36)',
  danger: '#FF8A93',
  dangerBg: 'rgba(255, 107, 120, 0.16)',
};

const LIGHT_FALLBACK = {
  cardBg: 'rgba(255, 255, 255, 0.72)',
  border: 'rgba(15, 23, 42, 0.11)',
  text: '#0B1224',
  textSecondary: '#475069',
  ambient: '0 1px 2px rgba(15, 23, 42, 0.07)',
  directional: '0 10px 22px -16px rgba(15, 23, 42, 0.20)',
  edge: 'rgba(255, 255, 255, 0.95)',
  inner: 'rgba(255, 255, 255, 0.58)',
  solid: '#FFFFFF',
  sheen: 'rgba(255, 255, 255, 0.72)',
  focus: tokens.color.brand.indigo,
  mediaBg: 'rgba(15, 23, 42, 0.05)',
  openBg: `linear-gradient(135deg, ${brandRgba(0.12)} 0%, rgba(5, 91, 251, 0.12) 100%)`,
  openText: '#3322C9',
  openBorder: 'rgba(68, 49, 247, 0.32)',
  danger: '#B4232F',
  dangerBg: 'rgba(217, 63, 76, 0.12)',
};

const parseColor = (value) => {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();

  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
    const part = (i) => parseInt(h.slice(i, i + 2), 16);
    return { r: part(0), g: part(2), b: part(4), a: h.length === 8 ? part(6) / 255 : 1 };
  }

  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (rgb) {
    let a = 1;
    if (rgb[4] !== undefined) a = rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a };
  }
  return null;
};

const luminance = ({ r, g, b }) => {
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

// Theme source order: an explicit boolean `isDark` from the supplied tokens,
// then the luminance of the supplied text / surface colours, and only then the
// operating-system preference.
const inferDark = (src) => {
  if (typeof src.isDark === 'boolean') return src.isDark;
  const text = parseColor(src.text);
  if (text && text.a >= 0.5) return luminance(text) > 0.5;
  const surface = parseColor(src.cardBg);
  if (surface && surface.a >= 0.5) return luminance(surface) < 0.4;
  return null;
};

const prefersDark = () => {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return true;
  }
};

const isSupportedCss = (property, value) => {
  try {
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') return CSS.supports(property, value);
  } catch (error) { logIgnored('src/screens/PostCard/LinkCard.jsx:469')(error);
    /* fall through to the structural check */
  }
  return !/[;{}<>]/.test(value);
};

const pickValue = (property, value, fallback) => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 300 || !isSupportedCss(property, trimmed)) return fallback;
  return trimmed;
};

// Deterministic and never throws.
const resolveTokens = (tokens) => {
  const src = tokens && typeof tokens === 'object' ? tokens : {};
  const inferred = inferDark(src);
  const isDark = inferred === null ? prefersDark() : inferred;
  const f = isDark ? DARK_FALLBACK : LIGHT_FALLBACK;

  const shadows = [
    pickValue('box-shadow', src.shadowAmbient, f.ambient),
    pickValue('box-shadow', src.shadowDirectional, f.directional),
  ].filter((s) => s.toLowerCase() !== 'none');
  shadows.push(`inset 0 1px 0 ${f.edge}`); // fine specular top edge
  shadows.push(`inset 0 0 0 1px ${f.inner}`); // fine inner edge

  // The card is nested inside PostCard's own blurred surface, so it uses the
  // subtle alternate surface (cardBgAlt) when supplied, falling back to cardBg.
  const surface = pickValue('background-color', src.cardBgAlt, pickValue('background-color', src.cardBg, f.cardBg));

  return {
    isDark,
    cardBg: surface,
    border: pickValue('border-color', src.border, f.border),
    text: pickValue('color', src.text, f.text),
    textSecondary: pickValue('color', src.textSecondary, f.textSecondary),
    boxShadow: shadows.join(', '),
    // Soft directional highlight painted into the card background (no extra layers).
    sheen: `linear-gradient(180deg, ${f.sheen} 0%, rgba(255, 255, 255, 0) 42%)`,
    focus: pickValue('color', src.focus, pickValue('color', src.focusRing, pickValue('color', src.primary, f.focus))),
    mediaBg: f.mediaBg,
    solid: f.solid,
    openBg: f.openBg,
    openText: f.openText,
    openBorder: f.openBorder,
    danger: f.danger,
    dangerBg: f.dangerBg,
  };
};

// Only validated values reach inline styles, and only as custom properties that
// the scoped stylesheet consumes.
const themeVars = (t) => ({
  '--lc-bg': t.cardBg,
  '--lc-sheen': t.sheen,
  '--lc-border': t.border,
  '--lc-shadow': t.boxShadow,
  '--lc-text': t.text,
  '--lc-text2': t.textSecondary,
  '--lc-focus': t.focus,
  '--lc-media-bg': t.mediaBg,
  '--lc-solid': t.solid,
  '--lc-open-bg': t.openBg,
  '--lc-open-text': t.openText,
  '--lc-open-border': t.openBorder,
  '--lc-danger': t.danger,
  '--lc-danger-bg': t.dangerBg,
});

/* -------------------------------------------------------------------------- */
/* Sharing                                                                    */
/* -------------------------------------------------------------------------- */

const legacyCopy = (text) => {
  if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') return false;
  const previous = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;font-size:16px;';
  document.body.appendChild(area);
  let ok = false;
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  try {
    document.body.removeChild(area);
    if (previous && typeof previous.focus === 'function') previous.focus();
  } catch (error) { logIgnored('src/screens/PostCard/LinkCard.jsx:563')(error);
    /* cleanup only */
  }
  return ok;
};

// Resolves to 'copied' or 'failed'; never claims success it did not achieve.
const copyText = async (text) => {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch (error) { logIgnored('src/screens/PostCard/LinkCard.jsx:576')(error);
    /* permission denied or insecure context: try the legacy path below */
  }
  return legacyCopy(text) ? 'copied' : 'failed';
};

// Resolves to 'shared' | 'copied' | 'cancelled' | 'failed'.
const performShare = async (data) => {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    let supported = true;
    if (typeof navigator.canShare === 'function') {
      try {
        supported = navigator.canShare(data) !== false;
      } catch {
        supported = true;
      }
    }
    if (supported) {
      try {
        await navigator.share(data);
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
        /* any other native failure falls through to the clipboard */
      }
    }
  }
  return copyText(data.url);
};

/* -------------------------------------------------------------------------- */
/* Card                                                                       */
/* -------------------------------------------------------------------------- */

const LinkCardInner = ({ model, link, tokens, onAnalytics, postId }) => {
  const reduceMotion = useReducedMotion();
  const t = useMemo(() => resolveTokens(tokens), [tokens]);

  // previewState: 'idle' | 'loading' | 'loaded' | 'error'. 'loaded' only means
  // the provider page finished loading in the frame; it is NOT a claim that
  // playback works. All local state is discarded when LinkCard remounts this
  // component (via `key`) because the link changed.
  const [previewState, setPreviewState] = useState('idle');
  const [attempt, setAttempt] = useState(0);
  const [imageFailed, setImageFailed] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);

  const sharingRef = useRef(false);
  const playRef = useRef(null);
  const closeRef = useRef(null);
  const wasOpenRef = useRef(false);

  const { href, displayHost, video } = model;
  const previewOpen = previewState !== 'idle';

  const title = normalizeText(link.title, MAX_TITLE_LENGTH);
  const description = normalizeText(link.description, MAX_DESCRIPTION_LENGTH);
  const hasTitle = title.length > 0;
  const imageUrl = useMemo(() => resolveImageUrl(link.image, href), [link.image, href]);

  // Bounded loading: if the frame has not reported `load` in time, offer retry
  // and the external link. The timer is cleared on every state change, retry,
  // close and unmount (effect cleanup).
  useEffect(() => {
    if (previewState !== 'loading') return undefined;
    const id = setTimeout(() => {
      setPreviewState((s) => (s === 'loading' ? 'error' : s));
    }, VIDEO_LOAD_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [previewState, attempt]);

  // Focus follows the preview: into Close when it opens (or is retried, since
  // the retry control unmounts), back to the play control when it closes. A
  // remount for a new link starts with wasOpenRef false, so focus can never
  // return to a stale control.
  useEffect(() => {
    if (previewOpen) {
      if (closeRef.current) closeRef.current.focus();
    } else if (wasOpenRef.current && playRef.current) {
      playRef.current.focus();
    }
    wasOpenRef.current = previewOpen;
  }, [previewOpen, attempt]);

  const track = (event) => safeTrack(onAnalytics, event, { postId, url: model.analyticsUrl });

  // Navigation is a native anchor: it cannot be popup-blocked, the browser
  // applies rel="noopener noreferrer", and the guarded analytics call cannot
  // interrupt it. It is also the definitive fallback for any video problem.
  const handleOpenClick = () => track('link_click');

  const closePreview = () => setPreviewState('idle');

  const retryPreview = () => {
    setAttempt((n) => n + 1);
    setPreviewState('loading');
  };

  const handlePreviewKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closePreview();
    }
  };

  const handleShare = async () => {
    if (sharingRef.current) return;
    sharingRef.current = true;
    try {
      const data = hasTitle ? { title, url: href } : { url: href };
      let result = 'failed';
      try {
        result = await performShare(data);
      } catch (err) {
        safeLog('warn', 'LinkCard share failed:', err);
      }

      if (result === 'copied') toast.success('Link copied');
      else if (result === 'cancelled') toast.info('Share cancelled');
      else if (result === 'failed') toast.error('Couldn\u2019t share or copy this link');

      // Reported separately so analytics can never change the outcome above.
      if (result === 'shared' || result === 'copied') track('link_share');
    } finally {
      sharingRef.current = false;
    }
  };

  // Short opacity-only entrance; none at all when reduced motion is requested.
  const motionProps = reduceMotion
    ? {}
    : {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        // Only effective if a parent provides AnimatePresence.
        exit: { opacity: 0 },
        transition: { duration: 0.14, ease: 'easeOut' },
      };

  /* ------------------------- one publisher identity -------------------------- */

  // The favicon slot always reserves 16x16, so a failed favicon never shifts layout.
  const publisherIcon = (
    <span className="lc-fav">
      {model.faviconSrc && !faviconFailed ? (
        <LazyImage
          src={model.faviconSrc}
          alt=""
          width={16}
          height={16}
          referrerPolicy="no-referrer"
          fallback={<Globe size={14} aria-hidden="true" />}
          onError={() => setFaviconFailed(true)}
        />
      ) : (
        <Globe size={14} aria-hidden="true" />
      )}
    </span>
  );

  // Provider identity lives here only (never on the thumbnail), and only says
  // more than the hostname already does when it adds information.
  let providerText = '';
  if (video) providerText = displayHost.includes(video.provider) ? 'Video' : `${video.label} video`;

  // The same element is used as quiet metadata under a headline, or as the
  // headline itself when the link has no title (it is never shown twice).
  const identity = (
    <span className="lc-id">
      {publisherIcon}
      <span className="lc-id-host" title={displayHost}>
        {displayHost}
      </span>
      {providerText && <span className="lc-id-tag">{providerText}</span>}
    </span>
  );

  /* ---------------------------------- media ---------------------------------- */

  // Media sits inside the card material as an inset with a concentric radius
  // (18px shell - 6px inset = 12px), so it reads as part of the surface rather
  // than an attachment. A fine hairline defines its edge in both themes; there
  // is no gradient overlay and no thick seam. Its height comes from a padding
  // ratio, which works in every browser (no reliance on CSS aspect-ratio).
  let media = null;

  if (video) {
    // Thumbnail and player share one ratio box, so opening, closing or
    // retrying the preview never changes the card height.
    media = (
      <div className="lc-media">
        <div
          className={`lc-ratio${previewOpen ? ' lc-ratio--open' : ''}`}
          onKeyDown={previewOpen ? handlePreviewKeyDown : undefined}
        >
          {!previewOpen ? (
            <button
              ref={playRef}
              type="button"
              aria-label={`Play ${video.label} video preview${hasTitle ? `: ${title}` : ''}`}
              onClick={() => {
                setAttempt(0);
                setPreviewState('loading');
              }}
              className="lc-ctl lc-ctl--media lc-play"
            >
              {imageUrl !== '' && !imageFailed && (
                <span className="lc-abs">
                  <LazyImage
                    src={imageUrl}
                    alt=""
                    className="lc-fill"
                    onError={() => setImageFailed(true)}
                  />
                </span>
              )}
              <span className="lc-play-center" aria-hidden="true">
                <span className="lc-play-disc">
                  <Play size={18} fill="currentColor" />
                </span>
              </span>
            </button>
          ) : (
            <>
              <iframe
                key={attempt}
                src={video.embedUrl}
                title={`${video.label} video player${hasTitle ? `: ${normalizeText(title, 80)}` : ''}`}
                className="lc-frame"
                // Minimum capabilities for the supported providers' players.
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                // Players need scripts and their own origin; popups (for example
                // "Watch on YouTube") must escape the sandbox to behave normally.
                // No forms, top-navigation or downloads are granted.
                sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
                // YouTube embeds can refuse to play without a referrer, so
                // no-referrer is avoided; this policy sends the origin only.
                referrerPolicy="strict-origin-when-cross-origin"
                loading="lazy"
                onLoad={() => setPreviewState((s) => (s === 'loading' || s === 'error' ? 'loaded' : s))}
                onError={() => setPreviewState('error')}
              />

              {previewState === 'loading' && (
                <div role="status" className="lc-veil">
                  <span className="lc-spin" aria-hidden="true" />
                  Loading video…
                </div>
              )}

              {previewState === 'error' && (
                <div role="alert" className="lc-veil lc-veil--col">
                  <p>This video didn{'\u2019'}t load here.</p>
                  <div className="lc-veil-row">
                    <button type="button" onClick={retryPreview} className="lc-ctl lc-ctl--media lc-vbtn">
                      Try again
                    </button>
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={handleOpenClick}
                      className="lc-ctl lc-ctl--media lc-vbtn"
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      Open on {video.label}
                    </a>
                  </div>
                </div>
              )}

              <button
                ref={closeRef}
                type="button"
                aria-label="Close video preview"
                onClick={closePreview}
                className="lc-ctl lc-ctl--media lc-close"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </>
          )}
          <span className="lc-edge" aria-hidden="true" />
        </div>
      </div>
    );
  } else if (imageUrl !== '') {
    // Image link. On failure the region keeps its size (no abrupt height change)
    // and shows a restrained neutral surface instead of fake artwork.
    media = (
      <div className="lc-media">
        <div className="lc-ratio lc-ratio--image">
          <div className="lc-abs">
            {imageFailed ? (
              <div className="lc-imgfail" aria-hidden="true">
                <Globe size={24} />
              </div>
            ) : (
              <LazyImage
                src={imageUrl}
                alt={`Preview image from ${displayHost}`}
                className="lc-fill"
                onError={() => setImageFailed(true)}
              />
            )}
          </div>
          <span className="lc-edge" aria-hidden="true" />
        </div>
      </div>
    );
  }

  /* ----------------------------------- body ---------------------------------- */

  // Hierarchy, identical for every variant: headline -> publisher -> description
  // -> actions. Variants differ in scale and rhythm:
  //   media link   media inset, 16px headline (15px under a video)
  //   text-only    no media, 17px headline, more generous top padding
  //   no metadata  destination identity is the headline, followed by the actions
  const hasMedia = media !== null;
  const titleClass = `lc-title${video ? ' lc-title--video' : hasMedia ? '' : ' lc-title--text'}`;

  return (
    <motion.article {...motionProps} className="lc-root" style={themeVars(t)}>
      {media}

      <div className={`lc-body${hasMedia ? '' : ' lc-body--plain'}`}>
        {hasTitle ? (
          <>
            <h4 className={titleClass}>{title}</h4>
            <div className="lc-pub">{identity}</div>
          </>
        ) : (
          <h4 className="lc-headid">{identity}</h4>
        )}

        {description && <p className="lc-desc">{description}</p>}

        <div className="lc-actions">
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleOpenClick}
            aria-label={`Open ${displayHost} in a new tab`}
            className="lc-ctl lc-open"
          >
            <ExternalLink size={14} aria-hidden="true" />
            Open
          </a>

          <button type="button" onClick={handleShare} aria-label="Share link" className="lc-ctl lc-share">
            <Share2 size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </motion.article>
  );
};

// MAIN COMPONENT
const LinkCard = React.memo(
  ({
    link,                     // { url, title?, description?, image? }
    tokens,
    onAnalytics,              // (event, data) => void
    postId,
  }) => {
    const rawUrl = link && typeof link === 'object' ? link.url : undefined;

    // Validate and parse the URL exactly once per distinct value.
    const model = useMemo(() => buildLinkModel(rawUrl), [rawUrl]);

    // Unsafe or malformed destinations render nothing rather than a card with a
    // dead or dangerous control.
    if (!model) return null;

    // Keying on the validated URL and image remounts the card when the link
    // changes, so preview, timer, image, favicon and focus state can never leak
    // from one link to another.
    return (
      <LinkCardInner
        key={`${model.href}\n${typeof link.image === 'string' ? link.image : ''}`}
        model={model}
        link={link}
        tokens={tokens}
        onAnalytics={onAnalytics}
        postId={postId}
      />
    );
  },
  (prev, next) =>
    prev.postId === next.postId &&
    prev.onAnalytics === next.onAnalytics &&
    tokensEqual(prev.tokens, next.tokens) &&
    (prev.link === next.link ||
      (Boolean(prev.link) &&
        Boolean(next.link) &&
        prev.link.url === next.link.url &&
        prev.link.title === next.link.title &&
        prev.link.description === next.link.description &&
        prev.link.image === next.link.image))
);

// Wrap with error boundary.
// Boundaries only catch render/lifecycle errors. Click, share and other
// event-handler or async failures are handled inside their own handlers above.
class LinkCardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
    this.handleRetry = this.handleRetry.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    safeLog('error', 'LinkCard crashed:', error);
  }

  componentDidUpdate(prevProps) {
    // A different link gets a fresh chance to render.
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  // A genuine retry: the children are rendered again. If the same failure
  // recurs the boundary simply falls back again.
  handleRetry() {
    this.setState({ hasError: false });
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    const t = resolveTokens(this.props.tokens);
    let model = null;
    try {
      model = buildLinkModel(this.props.link && this.props.link.url);
    } catch {
      model = null;
    }

    return (
      <div role="alert" className="lc-err" style={themeVars(t)}>
        <span aria-hidden="true" className="lc-err-icon">!</span>
        <div className="lc-err-text">
          <p className="lc-err-title">Link preview unavailable</p>
          {model && (
            <p className="lc-err-host" title={model.displayHost}>
              {model.displayHost}
            </p>
          )}
        </div>
        <div className="lc-err-actions">
          <button type="button" onClick={this.handleRetry} className="lc-ctl lc-retry">
            Try again
          </button>
          {model && (
            <a href={model.href} target="_blank" rel="noopener noreferrer" className="lc-ctl lc-open">
              <ExternalLink size={14} aria-hidden="true" />
              Open
            </a>
          )}
        </div>
      </div>
    );
  }
}

const LinkCardWithBoundary = (props) => (
  <LinkCardErrorBoundary
    resetKey={props.link && typeof props.link.url === 'string' ? props.link.url : ''}
    tokens={props.tokens}
    link={props.link}
  >
    <LinkCard {...props} />
  </LinkCardErrorBoundary>
);

export { LinkCardErrorBoundary, LinkCardWithBoundary };
export default LinkCardWithBoundary;
