// src/screens/PostCard/LinkCard.jsx
//
// Arvdoul Aether Glass — compact link-preview card.
//
// Scope and unverified dependencies
// ---------------------------------
// Written with access to this file only. NOT verified, and treated as unknown:
//   - LazyImage internals (in particular whether it forwards `onError` to its
//     <img>; if it does not, a failed thumbnail just stays on the neutral
//     media surface).
//   - The `tokens` contract beyond cardBg, border, text, textSecondary,
//     shadowAmbient, shadowDirectional (and an optional `focus` / `focusRing`
//     colour). Every field is optional and validated; invalid values fall back.
//   - The consumer of `onAnalytics`. The payload shape `{ postId, url }` is
//     unchanged; only `url` is sanitized (secret-looking query parameters and
//     the fragment are removed).
//   - Parent layout. This card imposes no horizontal margin: the parent feed is
//     expected to provide its own gutters.
//   - Whether the parent uses AnimatePresence (the `exit` prop is inert without it).
//   - Real-browser behavior of provider embeds. Nothing here has been executed.
//
// The card only validates URL structure and protocol. It cannot establish that a
// destination is trustworthy, and it never implies that it can. It has no
// metadata backend and never invents titles, summaries, images or counts.

import { logger as __log } from '../../utils/Logger.js';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from 'framer-motion';
import { ExternalLink, Globe, Play, Share2, X } from "lucide-react";
import { toast } from 'sonner';
import { LazyImage } from '../../components/Shared/LazyImage';

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 280;

// Upper bound on how long the preview shows its loading state before offering a
// retry / external link. An iframe `load` event does not prove playback works.
const VIDEO_LOAD_TIMEOUT_MS = 12000;

// ---- Focus system (single definition, used by every interactive element) ----
// Outline (not box-shadow) so Windows forced-colors mode keeps it visible.
// FOCUS_RING sits outside the control and is used where the surrounding card
// padding leaves room for it (the action row and the error fallback).
const FOCUS_RING =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--lc-focus)]';
// FOCUS_RING_MEDIA is drawn INSIDE the control so the media region's
// overflow-hidden can never clip it; it uses a light colour for use on media.
const FOCUS_RING_MEDIA =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-[color:var(--lc-focus-media)]';

// Always-dark backing for video surfaces so white controls stay legible.
const VIDEO_SURFACE = 'linear-gradient(135deg, #03071B 0%, #1B1456 100%)';

// Restrained brand tint for the "image unavailable" surface.
const IMAGE_FALLBACK_TINT =
  'linear-gradient(135deg, rgba(139, 30, 243, 0.10) 0%, rgba(5, 91, 251, 0.08) 100%)';

// Shared card shell (radius 20px; no horizontal margin).
const CARD_SHELL =
  'relative my-2 w-full min-w-0 max-w-full self-stretch overflow-hidden rounded-[20px] border backdrop-blur-sm [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none [@media(prefers-reduced-transparency:reduce)]:!bg-[color:var(--lc-solid)]';

/* -------------------------------------------------------------------------- */
/* Safe wrappers (logging / analytics must never break the card)              */
/* -------------------------------------------------------------------------- */

const safeLog = (level, ...args) => {
  try {
    const fn = __log && __log[level];
    if (typeof fn === 'function') fn.apply(__log, args);
  } catch {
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
  if (!input || input.length > MAX_URL_LENGTH) return null;

  let url;
  try {
    url = new URL(input);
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

const TOKEN_KEYS = [
  'cardBg',
  'border',
  'text',
  'textSecondary',
  'shadowAmbient',
  'shadowDirectional',
  'focus',
  'focusRing',
];

const tokensEqual = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return TOKEN_KEYS.every((key) => a[key] === b[key]);
};

const DARK_FALLBACK = {
  cardBg: 'rgba(17, 23, 51, 0.84)',
  border: 'rgba(255, 255, 255, 0.09)',
  text: '#F3F5FF',
  textSecondary: 'rgba(214, 221, 250, 0.72)',
  ambient: '0 1px 2px rgba(0, 0, 0, 0.40)',
  directional: '0 10px 20px -16px rgba(0, 0, 0, 0.60)',
  edge: 'rgba(255, 255, 255, 0.07)',
  inner: 'rgba(255, 255, 255, 0.02)',
  solid: '#0A0F2C',
  openBg: 'linear-gradient(135deg, rgba(139, 30, 243, 0.22) 0%, rgba(5, 91, 251, 0.22) 100%)',
  openText: '#E4E2FF',
  openBorder: 'rgba(150, 140, 255, 0.30)',
  sheen: 'rgba(255, 255, 255, 0.05)',
  focus: '#A9A6FF',
  mediaBg: 'rgba(255, 255, 255, 0.05)',
  danger: '#FF8A93',
  dangerBg: 'rgba(255, 107, 120, 0.16)',
};

const LIGHT_FALLBACK = {
  cardBg: 'rgba(255, 255, 255, 0.86)',
  border: 'rgba(15, 23, 42, 0.09)',
  text: '#0B1224',
  textSecondary: '#475069',
  ambient: '0 1px 2px rgba(15, 23, 42, 0.06)',
  directional: '0 8px 18px -16px rgba(15, 23, 42, 0.18)',
  edge: 'rgba(255, 255, 255, 0.85)',
  inner: 'rgba(255, 255, 255, 0.50)',
  solid: '#FFFFFF',
  openBg: 'linear-gradient(135deg, rgba(139, 30, 243, 0.10) 0%, rgba(5, 91, 251, 0.10) 100%)',
  openText: '#3322C9',
  openBorder: 'rgba(68, 49, 247, 0.28)',
  sheen: 'rgba(255, 255, 255, 0.65)',
  focus: '#4431F7',
  mediaBg: 'rgba(15, 23, 42, 0.05)',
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

// The supplied tokens are the primary source of truth for the active theme:
// light text implies a dark surface and vice versa. Returns null when the
// tokens give no usable (parseable, sufficiently opaque) colour.
const inferDark = (src) => {
  const text = parseColor(src.text);
  if (text && text.a >= 0.5) return luminance(text) > 0.5;
  const surface = parseColor(src.cardBg);
  if (surface && surface.a >= 0.5) return luminance(surface) < 0.4;
  return null;
};

// Operating-system preference is only the last resort, used when the tokens
// carry no usable theme information at all.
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
  } catch {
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

  return {
    isDark,
    cardBg: pickValue('background-color', src.cardBg, f.cardBg),
    border: pickValue('border-color', src.border, f.border),
    text: pickValue('color', src.text, f.text),
    textSecondary: pickValue('color', src.textSecondary, f.textSecondary),
    boxShadow: shadows.join(', '),
    // Soft directional highlight painted into the card background (no extra layers).
    sheen: `linear-gradient(180deg, ${f.sheen} 0%, rgba(255, 255, 255, 0) 42%)`,
    focus: pickValue('color', src.focus, pickValue('color', src.focusRing, f.focus)),
    mediaBg: f.mediaBg,
    solid: f.solid,
    openBg: f.openBg,
    openText: f.openText,
    openBorder: f.openBorder,
    danger: f.danger,
    dangerBg: f.dangerBg,
  };
};

const surfaceStyle = (t) => ({
  backgroundColor: t.cardBg,
  backgroundImage: t.sheen,
  borderColor: t.border,
  boxShadow: t.boxShadow,
  color: t.text,
  '--lc-focus': t.focus,
  '--lc-focus-media': '#FFFFFF',
  '--lc-solid': t.solid,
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
  } catch {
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
  } catch {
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
    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
      {model.faviconSrc && !faviconFailed ? (
        <img
          src={model.faviconSrc}
          alt=""
          width={16}
          height={16}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFaviconFailed(true)}
          className="h-4 w-4 rounded-[4px]"
        />
      ) : (
        <Globe className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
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
    <span className="flex min-w-0 items-center gap-1.5">
      {publisherIcon}
      <span className="min-w-0 truncate" title={displayHost}>
        {displayHost}
      </span>
      {providerText && <span className="shrink-0 text-[10px] font-medium opacity-70">{providerText}</span>}
    </span>
  );

  /* ---------------------------------- media ---------------------------------- */

  // Media sits inside the card material as an inset with a concentric radius
  // (20px shell - 6px inset = 14px), so it reads as part of the surface rather
  // than an attachment. A fine all-round hairline defines its edge in both
  // themes; there is no gradient overlay and no thick seam.
  const mediaEdge = (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 rounded-[inherit]"
      style={{ boxShadow: 'inset 0 0 0 1px rgba(127, 127, 127, 0.18)' }}
    />
  );

  let media = null;

  if (video) {
    // Thumbnail and player share one aspect-ratio box, so opening, closing or
    // retrying the preview never changes the card height.
    media = (
      <div className="p-1.5 pb-0">
        <div
          className="relative w-full overflow-hidden rounded-[14px] pb-[56.25%]"
          style={{ background: previewOpen ? '#000' : VIDEO_SURFACE }}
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
              className={`group absolute inset-0 block h-full w-full touch-manipulation ${FOCUS_RING_MEDIA}`}
            >
              {imageUrl !== '' && !imageFailed && (
                <LazyImage
                  src={imageUrl}
                  alt=""
                  className="h-full w-full object-cover"
                  onError={() => setImageFailed(true)}
                />
              )}
              <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white ring-1 ring-white/30 transition-transform duration-150 group-active:scale-95 motion-reduce:transition-none motion-reduce:group-active:scale-100 forced-colors:bg-[ButtonFace] forced-colors:text-[ButtonText]">
                  <Play className="h-[18px] w-[18px]" fill="currentColor" />
                </span>
              </span>
            </button>
          ) : (
            <>
              <iframe
                key={attempt}
                src={video.embedUrl}
                title={`${video.label} video player${hasTitle ? `: ${normalizeText(title, 80)}` : ''}`}
                className="absolute inset-0 h-full w-full border-0"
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
                <div
                  role="status"
                  className="absolute inset-0 z-10 flex items-center justify-center gap-2 text-[12px] text-white/85"
                  style={{ background: VIDEO_SURFACE }}
                >
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin rounded-full border-2 border-white/25 border-t-white motion-reduce:animate-none"
                  />
                  Loading video…
                </div>
              )}

              {previewState === 'error' && (
                <div
                  role="alert"
                  className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 px-4 text-center"
                  style={{ background: VIDEO_SURFACE }}
                >
                  <p className="text-[12px] font-medium text-white">This video didn{'\u2019'}t load here.</p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={retryPreview}
                      className={`inline-flex h-9 touch-manipulation items-center rounded-xl bg-white/15 px-3 text-[12px] font-semibold text-white active:bg-white/25 forced-colors:border ${FOCUS_RING_MEDIA}`}
                    >
                      Try again
                    </button>
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={handleOpenClick}
                      className={`inline-flex h-9 touch-manipulation items-center gap-1.5 rounded-xl bg-white/15 px-3 text-[12px] font-semibold text-white no-underline active:bg-white/25 forced-colors:border ${FOCUS_RING_MEDIA}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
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
                className={`absolute right-2 top-2 z-20 inline-flex h-9 w-9 touch-manipulation items-center justify-center rounded-full bg-black/55 text-white transition-transform duration-150 active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 forced-colors:bg-[ButtonFace] forced-colors:text-[ButtonText] ${FOCUS_RING_MEDIA}`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}
          {mediaEdge}
        </div>
      </div>
    );
  } else if (imageUrl !== '') {
    // Image link. On failure the region keeps its size (no abrupt height change)
    // and shows a restrained neutral surface instead of fake artwork.
    media = (
      <div className="p-1.5 pb-0">
        <div
          className="relative w-full overflow-hidden rounded-[14px] pb-[50%]"
          style={{ backgroundColor: t.mediaBg }}
        >
          <div className="absolute inset-0">
            {imageFailed ? (
              <div
                aria-hidden="true"
                className="flex h-full w-full items-center justify-center"
                style={{ backgroundImage: IMAGE_FALLBACK_TINT, color: t.textSecondary }}
              >
                <Globe className="h-6 w-6 opacity-50" />
              </div>
            ) : (
              <LazyImage
                src={imageUrl}
                alt={`Preview image from ${displayHost}`}
                className="h-full w-full object-cover"
                onError={() => setImageFailed(true)}
              />
            )}
          </div>
          {mediaEdge}
        </div>
      </div>
    );
  }

  /* ----------------------------------- body ---------------------------------- */

  // Hierarchy, identical for every variant: headline -> publisher -> description
  // -> actions. Variants differ in scale and rhythm:
  //   media link   media inset, 16px headline (15px under a video), tight lead-in
  //   text-only    no media, 17px headline, more generous top padding
  //   no metadata  destination identity is the headline, followed by the actions
  const hasMedia = media !== null;
  const headlineSize = video ? 'text-[15px]' : hasMedia ? 'text-[16px]' : 'text-[17px]';

  return (
    <motion.article {...motionProps} className={CARD_SHELL} style={surfaceStyle(t)}>
      {media}

      <div className={`min-w-0 px-3.5 pb-3 ${hasMedia ? 'pt-2.5' : 'pt-3.5'}`}>
        {hasTitle ? (
          <>
            <h4
              className={`min-w-0 font-semibold leading-[1.28] [overflow-wrap:anywhere] line-clamp-2 ${headlineSize}`}
              style={{ color: t.text }}
            >
              {title}
            </h4>
            <div className="mt-1 text-[11px] font-medium leading-4" style={{ color: t.textSecondary }}>
              {identity}
            </div>
          </>
        ) : (
          <h4 className="min-w-0 text-[16px] font-semibold leading-snug" style={{ color: t.text }}>
            {identity}
          </h4>
        )}

        {description && (
          <p
            className="mt-1.5 text-[12px] font-normal leading-[1.45] [overflow-wrap:anywhere] line-clamp-2"
            style={{ color: t.textSecondary }}
          >
            {description}
          </p>
        )}

        <div className="mt-2.5 flex items-center gap-2">
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleOpenClick}
            aria-label={`Open ${displayHost} in a new tab`}
            className={`inline-flex h-9 min-w-[80px] touch-manipulation items-center justify-center gap-1.5 rounded-xl border px-3.5 text-[12px] font-semibold no-underline transition-[transform,filter] duration-150 hover:brightness-110 active:scale-[0.97] active:brightness-90 motion-reduce:transition-none motion-reduce:active:scale-100 forced-colors:border-[ButtonText] ${FOCUS_RING}`}
            style={{ background: t.openBg, color: t.openText, borderColor: t.openBorder }}
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Open
          </a>

          <button
            type="button"
            onClick={handleShare}
            aria-label="Share link"
            className={`inline-flex h-9 w-9 shrink-0 touch-manipulation items-center justify-center rounded-xl border border-transparent bg-[rgba(127,127,127,0.10)] transition-[transform,background-color] duration-150 hover:bg-[rgba(127,127,127,0.18)] active:scale-[0.95] active:bg-[rgba(127,127,127,0.26)] motion-reduce:transition-none motion-reduce:active:scale-100 forced-colors:border-[ButtonText] ${FOCUS_RING}`}
          >
            <Share2 className="h-4 w-4" aria-hidden="true" style={{ color: t.textSecondary }} />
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
      <div
        role="alert"
        className="relative my-2 flex w-full min-w-0 max-w-full self-stretch flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] border px-3.5 py-3"
        style={surfaceStyle(t)}
      >
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold leading-none"
          style={{ backgroundColor: t.dangerBg, color: t.danger }}
        >
          !
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold leading-snug">Link preview unavailable</p>
          {model && (
            <p className="truncate text-[11px] leading-snug" style={{ color: t.textSecondary }} title={model.displayHost}>
              {model.displayHost}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className={`inline-flex h-9 touch-manipulation items-center rounded-xl border border-transparent bg-[rgba(127,127,127,0.10)] px-3 text-[12px] font-semibold transition-[background-color] duration-150 hover:bg-[rgba(127,127,127,0.18)] active:bg-[rgba(127,127,127,0.26)] motion-reduce:transition-none forced-colors:border-[ButtonText] ${FOCUS_RING}`}
            style={{ color: t.text }}
          >
            Try again
          </button>
          {model && (
            <a
              href={model.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex h-9 touch-manipulation items-center gap-1.5 rounded-xl border px-3 text-[12px] font-semibold no-underline active:brightness-90 forced-colors:border-[ButtonText] ${FOCUS_RING}`}
              style={{ background: t.openBg, color: t.openText, borderColor: t.openBorder }}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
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
