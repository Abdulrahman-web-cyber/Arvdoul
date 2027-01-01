// src/screens/PostCard/EventCard.jsx
//
// Event card for the feed: cover hero, date, host, countdown and RSVP, on layered liquid glass.
//
// Behaviour contracts
// - Lifecycle is derived from absolute timestamps and the event's own status, and is deterministic:
//   cancelled > ended (explicit status or past end) > live > upcoming > unscheduled. A past event is never
//   "live". With no usable end date, an event counts as live only while its status says so, or for
//   NO_END_LIVE_WINDOW_MS after it starts (an explicit assumption that stops it being live forever).
// - One clock per card: a single timeout chain that wakes only for a visible change (next displayed
//   minute/hour, or the start/end transition), pauses while the tab is hidden and resyncs on resume.
//   Ended, cancelled and undated events run no timer at all.
// - RSVP never mutates local truth directly. A pending mutation is shown while it runs, a confirmed result is
//   kept until the parent's `userStatus` changes (the parent's echo wins), and a failure restores the previous
//   state. Results are tagged with the event they were started for, so a late response can never touch another
//   event. Counts are never adjusted locally.
// - Public props, callback signatures and the default export are unchanged.

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import React, { useState, useEffect, useCallback, useRef, useId } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { toast } from 'sonner';
import {
  Calendar,
  MapPin,
  CheckCircle,
  Clock,
  UserPlus,
  UserCheck,
  Video,
  Globe,
  ExternalLink,
} from 'lucide-react';
import { BRAND_GRADIENT, brandRgba, tokens } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/* ── constants ─────────────────────────────────────────────────────────── */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const URGENT_MS = 6 * HOUR; // "Starting soon" threshold, used for both the pill and its copy
const NO_END_LIVE_WINDOW_MS = 6 * HOUR; // assumed live duration when an event has no end date and no live status
const MAX_TIMER_MS = 2 ** 31 - 1;

const STATUS_CANCELLED = new Set(['cancelled', 'canceled']);
const STATUS_ENDED = new Set(['ended', 'completed', 'finished', 'past', 'closed']);
const STATUS_LIVE = new Set(['live', 'ongoing', 'in_progress', 'in-progress', 'started']);
const RSVP_STATUSES = new Set(['going', 'interested', 'waitlisted']);

/* ── styles: scoped (.ev-*), injected once for the whole feed ──────────── */

const EVENT_CARD_CSS = `
.ev-card{
  --ev-v:200,43,255;--ev-b:5,91,251;
  --ev-tx:#FFFFFF;--ev-tx2:rgba(255,255,255,.76);--ev-tx3:rgba(255,255,255,.54);--ev-link:#6EB1FF;--ev-focus:#6EB1FF;
  --ev-base:rgba(12,20,62,.54);--ev-solid:#0B1233;--ev-hair:rgba(255,255,255,.12);
  --ev-spec:.28;--ev-spec2:.06;--ev-cv:.16;--ev-cb:.22;--ev-gloss:.10;
  --ev-surface:rgba(255,255,255,.07);--ev-surface-hover:rgba(255,255,255,.12);--ev-surface-press:rgba(255,255,255,.17);
  --ev-shadow:0 16px 32px -22px rgba(0,0,0,.68),0 2px 8px -3px rgba(0,0,0,.32);
  --ev-inset:inset 0 1px 1px rgba(255,255,255,.26),inset 0 -10px 18px -16px rgba(var(--ev-b),.34),inset 0 0 16px rgba(130,110,255,.06);
  --ev-rim:linear-gradient(140deg,rgba(255,255,255,.48),rgba(255,255,255,.10) 28%,rgba(255,255,255,.03) 56%,rgba(var(--ev-b),.44));
  --ev-danger:#FF6B81;--ev-danger-bg:rgba(255,77,103,.15);--ev-ok:#5EEAD4;
  position:relative;display:block;width:100%;min-width:0;color:var(--ev-tx);font-family:inherit;text-align:left;
  -webkit-tap-highlight-color:transparent}
.ev-card[data-theme="light"]{
  --ev-tx:#111827;--ev-tx2:rgba(0,0,0,.66);--ev-tx3:rgba(0,0,0,.5);--ev-link:#0B55E0;--ev-focus:${tokens.color.brand.blue};
  --ev-base:rgba(255,255,255,.68);--ev-solid:#FFFFFF;--ev-hair:rgba(15,23,42,.10);
  --ev-spec:.95;--ev-spec2:.45;--ev-cv:.09;--ev-cb:.11;--ev-gloss:.62;
  --ev-surface:rgba(15,23,42,.05);--ev-surface-hover:rgba(15,23,42,.08);--ev-surface-press:rgba(15,23,42,.12);
  --ev-shadow:0 14px 28px -20px rgba(40,50,130,.32),0 1px 3px -1px rgba(30,40,110,.1);
  --ev-inset:inset 0 1px 1px #fff,inset 0 -10px 16px -14px rgba(var(--ev-b),.18),inset 0 0 16px rgba(255,255,255,.58);
  --ev-rim:linear-gradient(140deg,#fff,rgba(255,255,255,.55) 28%,rgba(90,80,220,.10) 56%,rgba(var(--ev-b),.32));
  --ev-danger:#BE123C;--ev-danger-bg:rgba(225,29,72,.09);--ev-ok:#047857}
@media (prefers-color-scheme:dark){.ev-card[data-theme="auto"]{color-scheme:dark}}
.dark .ev-card[data-theme="auto"]{
  --ev-tx:#FFFFFF;--ev-tx2:rgba(255,255,255,.76);--ev-tx3:rgba(255,255,255,.54);--ev-link:#6EB1FF;
  --ev-base:rgba(12,20,62,.54);--ev-solid:#0B1233;--ev-hair:rgba(255,255,255,.12);--ev-spec:.28;--ev-spec2:.06;--ev-cv:.16;--ev-cb:.22;--ev-gloss:.10;
  --ev-surface:rgba(255,255,255,.07);--ev-surface-hover:rgba(255,255,255,.12);--ev-surface-press:rgba(255,255,255,.17)}
.ev-card *,.ev-card *::before,.ev-card *::after{box-sizing:border-box}
.ev-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}

/* material: stronger layered liquid glass */
.ev-shell{
  --ev-layers:
    radial-gradient(120% 65% at 12% -12%,rgba(255,255,255,var(--ev-spec)) 0%,rgba(255,255,255,var(--ev-spec2)) 36%,transparent 60%),
    radial-gradient(70% 55% at -4% 108%,${brandRgba('var(--ev-cv)')} 0%,transparent 62%),
    radial-gradient(70% 55% at 104% 108%,rgba(var(--ev-b),var(--ev-cb)) 0%,transparent 64%),
    linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,.01));
  position:relative;isolation:isolate;border:1px solid var(--ev-hair);border-radius:20px;
  background:var(--ev-layers),var(--ev-base);background-origin:border-box;box-shadow:var(--ev-shadow),var(--ev-inset);
  -webkit-backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate))}
@supports ((-webkit-mask-composite:xor) or (mask-composite:exclude)){
  .ev-shell{border-color:transparent}
  .ev-shell::before{content:"";position:absolute;inset:-1px;padding:1px;border-radius:inherit;pointer-events:none;z-index:4;background:var(--ev-rim);
    -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
    mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude}
}
.ev-shell::after{content:"";position:absolute;z-index:-1;left:0;right:0;top:0;height:42%;border-radius:inherit;pointer-events:none;
  background:radial-gradient(70% 100% at 50% 0%,rgba(255,255,255,var(--ev-gloss)),rgba(255,255,255,0) 72%)}
.ev-card[data-blur="off"] .ev-shell,
html.arvdoul-lite-mode .ev-shell,
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.ev-shell{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--ev-layers),var(--ev-solid);background-origin:border-box}}
.ev-card[data-blur="off"] .ev-shell{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--ev-layers),var(--ev-solid);background-origin:border-box}
html.arvdoul-lite-mode .ev-shell{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--ev-solid)}
@media (prefers-reduced-transparency:reduce){.ev-shell{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--ev-layers),var(--ev-solid);background-origin:border-box}}
.ev-card[data-phase="cancelled"] .ev-shell{--ev-cv:.05;--ev-cb:.06}
.ev-inner{border-radius:19px;overflow:hidden}

/* compact body & horizontal strip */
.ev-body{display:flex;flex-direction:column;gap:6px;padding:10px 12px}
.ev-headline{display:flex;align-items:flex-start;gap:9px;min-width:0}
.ev-date{position:relative;flex:none;display:flex;flex-direction:column;align-items:center;justify-content:center;width:48px;padding:5px 4px 4px;border-radius:12px;
  background:linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,.04)),var(--ev-surface);border:1px solid var(--ev-hair);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.26);font-variant-numeric:tabular-nums;text-align:center;overflow:hidden}
.ev-card[data-theme="light"] .ev-date{background:linear-gradient(180deg,#fff,rgba(255,255,255,.55)),var(--ev-surface);box-shadow:inset 0 1px 1px #fff}
.ev-date::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--ev-brand)}
.ev-date-m{margin-top:2px;font-size:9px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--ev-tx2);line-height:1.1}
.ev-date-d{font-size:18px;font-weight:800;line-height:1.05;letter-spacing:-.02em;color:var(--ev-tx)}
.ev-date-t{margin-top:1px;font-size:9px;font-weight:600;line-height:1.1;color:var(--ev-tx2);white-space:nowrap}
.ev-main{min-width:0;flex:1 1 auto}
.ev-badges{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-bottom:2px}
.ev-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;height:18px;padding:0 7px;border-radius:999px;border:1px solid var(--ev-hair);
  background:var(--ev-surface);color:var(--ev-tx);font-size:10px;font-weight:650;line-height:1;white-space:nowrap}
.ev-chip svg{width:10px;height:10px;flex:none}
.ev-chip[data-tone="live"]{background:rgba(225,29,72,.82);border-color:rgba(255,255,255,.28);color:#fff}
.ev-chip[data-tone="cancelled"]{background:rgba(159,18,57,.82);border-color:rgba(255,255,255,.24);color:#fff}
.ev-chip[data-tone="soon"]{background:rgba(8,51,207,.68);border-color:rgba(255,255,255,.24);color:#fff}
.ev-dot{width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}
.ev-chip span{min-width:0;overflow:hidden;text-overflow:ellipsis}

.ev-title{margin:0;font-size:14.5px;line-height:1.22;font-weight:700;letter-spacing:-.01em;color:var(--ev-tx);overflow-wrap:anywhere;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ev-title[data-cancelled="true"]{text-decoration:line-through;text-decoration-thickness:1.5px;color:var(--ev-tx2)}
button.ev-title-btn{display:block;width:100%;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;border-radius:8px}
@media (hover:hover){button.ev-title-btn:hover .ev-title{text-decoration:underline;text-underline-offset:3px}}
.ev-meta{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;margin-top:3px;font-size:11.5px;line-height:1.25;color:var(--ev-tx2);min-width:0}
.ev-meta > span{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%}
.ev-meta svg{width:12px;height:12px;flex:none}
.ev-meta b{font-weight:650;color:var(--ev-tx)}
.ev-meta .ev-ell{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ev-meta .ev-verified{color:var(--ev-link)}

/* compact right cover thumbnail */
.ev-thumb{position:relative;flex:none;width:60px;height:60px;margin:0;padding:0;border:1px solid var(--ev-hair);border-radius:12px;overflow:hidden;
  background:#0B1233;color:#fff;display:flex;align-items:center;justify-content:center}
button.ev-thumb{cursor:pointer}
.ev-thumb-art{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;
  background:radial-gradient(90% 90% at 20% 100%,rgba(var(--ev-b),.55),transparent 68%),var(--ev-brand)}
.ev-thumb-art svg{width:20px;height:20px}
.ev-thumb img,.ev-thumb .ev-img{position:relative;z-index:1;display:block;width:100%;height:100%;object-fit:cover}

.ev-desc{margin:0;font-size:12px;line-height:1.35;color:var(--ev-tx2);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}

/* temporal + status */
.ev-time{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;font-weight:600;color:var(--ev-tx2)}
.ev-pill{display:inline-flex;align-items:center;gap:4px;min-height:22px;padding:0 9px;border-radius:999px;background:var(--ev-surface);border:1px solid var(--ev-hair);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.12);color:var(--ev-tx);font-size:11px;font-weight:650;font-variant-numeric:tabular-nums}
.ev-card[data-theme="light"] .ev-pill{box-shadow:inset 0 1px 1px #fff}
.ev-pill svg{width:11px;height:11px;flex:none}
.ev-pill[data-urgent="true"],.ev-pill[data-tone="live"]{background:var(--ev-danger-bg);color:var(--ev-danger);border-color:currentColor}
.ev-mystatus{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;font-weight:600;color:var(--ev-ok)}
.ev-mystatus svg{width:12px;height:12px;flex:none}
.ev-mystatus[data-kind="interested"]{color:var(--ev-link)}
.ev-mystatus[data-kind="waitlisted"]{color:var(--ev-tx2)}

/* single compact footer bar */
.ev-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding-top:6px;border-top:1px solid var(--ev-hair)}
.ev-stats{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;font-size:11.5px;color:var(--ev-tx2);font-variant-numeric:tabular-nums}
.ev-stats b{font-weight:700;color:var(--ev-tx)}

/* compact accessible 44px buttons */
.ev-actions{display:flex;align-items:center;gap:6px;flex:1 1 auto;justify-content:flex-end;min-width:0}
.ev-btn{position:relative;isolation:isolate;display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:0;min-height:44px;padding:0 11px;border-radius:12px;
  border:1px solid var(--ev-hair);background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.02)),var(--ev-surface);color:var(--ev-tx);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.22);font:inherit;font-size:12.5px;font-weight:650;line-height:1;cursor:pointer;
  transition:background-color .14s ease,transform .14s ease,filter .14s ease,border-color .14s ease}
.ev-card[data-theme="light"] .ev-btn{background:linear-gradient(180deg,#fff,rgba(255,255,255,.55)),var(--ev-surface);box-shadow:inset 0 1px 1px #fff}
.ev-btn > span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ev-btn svg{width:15px;height:15px;flex:none}
@media (hover:hover){.ev-btn:hover:not(:disabled){filter:brightness(1.08)}}
.ev-btn:active:not(:disabled){transform:scale(.97)}
.ev-btn:disabled{opacity:.55;cursor:not-allowed}
.ev-btn[aria-busy="true"]{cursor:progress}
.ev-btn[data-variant="primary"],.ev-btn[data-variant="primary-on"]{border-color:rgba(255,255,255,.3);color:#fff;
  background:
    radial-gradient(130% 95% at 16% -28%,rgba(255,255,255,.5) 0%,rgba(255,255,255,.08) 36%,transparent 58%),
    radial-gradient(80% 70% at 102% 122%,rgba(var(--ev-b),.45) 0%,transparent 62%),
    var(--ev-brand);
  background-origin:border-box;box-shadow:inset 0 1px 1px rgba(255,255,255,.55),inset 0 -10px 16px -10px rgba(5,20,120,.55),0 10px 18px -14px rgba(79,25,237,.6)}
.ev-btn[data-variant="selected"]{border-color:rgba(var(--ev-b),.55);background:linear-gradient(180deg,rgba(var(--ev-b),.22),rgba(var(--ev-b),.08)),var(--ev-surface);color:var(--ev-tx)}
.ev-btn[data-variant="selected"] svg{color:var(--ev-link)}
.ev-btn[data-variant="waitlist"]{border-style:dashed;border-color:var(--ev-tx3);background:var(--ev-surface)}
.ev-spin{width:14px;height:14px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:ev-spin .8s linear infinite;flex:none}
@keyframes ev-spin{to{transform:rotate(360deg)}}
.ev-view{min-width:110px}
.ev-card :where(button):focus-visible{outline:2px solid var(--ev-focus);outline-offset:2px}
.ev-thumb:focus-visible{outline-offset:-3px}

@media (max-width:359px){.ev-thumb{width:52px;height:52px}.ev-date{width:44px}.ev-body{padding:9px 10px}.ev-foot{flex-direction:column;align-items:stretch}.ev-actions{justify-content:stretch}.ev-btn{flex:1 1 0}}
@media (forced-colors:active){
  .ev-shell,.ev-btn,.ev-pill,.ev-chip,.ev-date,.ev-thumb{border:1px solid CanvasText;background:Canvas;color:CanvasText;box-shadow:none}
  .ev-shell::before,.ev-shell::after{display:none}
}
@media (prefers-reduced-motion:reduce){
  .ev-card *{transition:none!important}
  .ev-spin{animation:none;border-right-color:currentColor;border-style:dotted}
}
`;

(function injectEventCardStyles() {
  if (typeof document === 'undefined' || document.getElementById('arvdoul-eventcard-styles')) return;
  const el = document.createElement('style');
  el.id = 'arvdoul-eventcard-styles';
  el.textContent = EVENT_CARD_CSS;
  document.head.appendChild(el);
})();

/* ── helpers ───────────────────────────────────────────────────────────── */

/** Date, ms timestamp, ISO string, Firestore Timestamp (toDate or {seconds}) -> valid Date or null. */
const toDate = (dateish) => {
  if (dateish === null || dateish === undefined || dateish === '') return null;
  try {
    let d;
    if (dateish instanceof Date) d = dateish;
    else if (typeof dateish?.toDate === 'function') d = dateish.toDate();
    else if (typeof dateish === 'object' && typeof dateish.seconds === 'number') d = new Date(dateish.seconds * 1000 + Math.floor((dateish.nanoseconds || 0) / 1e6));
    else if (typeof dateish === 'number' || typeof dateish === 'string') d = new Date(dateish);
    else return null;
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  } catch {
    return null;
  }
};

const cleanText = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

const truncateSafe = (str, maxLen) => {
  if (!str || str.length <= maxLen) return str;
  const trimmed = str.slice(0, maxLen);
  const lastSpace = trimmed.lastIndexOf(' ');
  return lastSpace > 0 ? `${trimmed.slice(0, lastSpace)}…` : `${trimmed}…`;
};

/** A valid non-negative whole number, or null (never NaN, Infinity or negatives). */
const readCount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null);
const firstCount = (...candidates) => {
  for (const candidate of candidates) {
    const n = readCount(candidate);
    if (n !== null) return n;
  }
  return null;
};

let compactFormatter = null;
try { compactFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }); } catch { compactFormatter = null; }
const formatCompact = (n) => {
  if (n < 1000) return String(n);
  try { if (compactFormatter) return compactFormatter.format(n); } catch (error) { logIgnored('src/screens/PostCard/EventCard.jsx:261')(error); /* fall through */ }
  return n.toLocaleString('en-US');
};

const normalizeStatus = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const normalizeRsvp = (value) => {
  const v = normalizeStatus(value);
  return RSVP_STATUSES.has(v) ? v : null;
};

/** image/photo URLs only: http(s), same-origin paths, blobs and raster data URIs. */
const SAFE_IMAGE = /^(https?:\/\/|\/(?!\/)|blob:|data:image\/(?:png|jpe?g|webp|gif|avif)[;,])/i;
const safeImageUrl = (...candidates) => {
  for (const candidate of candidates) {
    const url = typeof candidate === 'string' ? candidate.trim() : '';
    if (url && SAFE_IMAGE.test(url)) return url;
  }
  return '';
};

const normalizeType = (value) => {
  const v = normalizeStatus(value).replace(/[\s-]+/g, '_');
  if (v === 'hybrid') return 'hybrid';
  if (v === 'digital' || v === 'online' || v === 'virtual') return 'digital';
  if (v === 'physical' || v === 'in_person' || v === 'inperson' || v === 'onsite' || v === 'on_site') return 'physical';
  return null; // unknown types show no type badge rather than a guess
};

const validTimeZone = (tz) => {
  if (typeof tz !== 'string' || !tz.trim()) return undefined;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }); return tz.trim(); } catch { return undefined; }
};

/** Month / day / time parts, formatted in the event's own timezone when it has a valid one. */
const formatEventParts = (date, timeZone, nowMs) => {
  const tz = timeZone;
  const build = (options) => new Intl.DateTimeFormat('en-US', tz ? { ...options, timeZone: tz } : options);
  try {
    const month = build({ month: 'short' }).format(date);
    const day = build({ day: 'numeric' }).format(date);
    const year = Number(build({ year: 'numeric' }).format(date));
    const currentYear = Number(build({ year: 'numeric' }).format(new Date(nowMs)));
    const time = build({ hour: 'numeric', minute: '2-digit' }).format(date);
    const zoneName = tz ? (build({ timeZoneName: 'short', hour: 'numeric' }).formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || '') : '';
    const full = build({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(tz ? { timeZoneName: 'short' } : {}) }).format(date);
    return { month: year !== currentYear ? `${month} ${year}` : month, day, time, zoneName, full };
  } catch {
    return null;
  }
};

/** Deterministic lifecycle. Valid dates decide; explicit cancelled/ended always win; see the file header. */
const derivePhase = (status, startMs, endMs, now) => {
  if (STATUS_CANCELLED.has(status)) return 'cancelled';
  if (STATUS_ENDED.has(status)) return 'ended';
  if (startMs === null) return STATUS_LIVE.has(status) ? 'live' : 'unscheduled';
  if (endMs !== null && endMs > startMs) {
    if (now >= endMs) return 'ended';
    return now >= startMs ? 'live' : 'upcoming';
  }
  if (now < startMs) return 'upcoming';
  if (STATUS_LIVE.has(status)) return 'live';
  return now < startMs + NO_END_LIVE_WINDOW_MS ? 'live' : 'ended';
};

/** One consistent millisecond difference -> "2d 4h", "3h 12m", "12m", "<1m". */
const describeCountdown = (diffMs) => {
  const days = Math.floor(diffMs / DAY);
  const hours = Math.floor((diffMs % DAY) / HOUR);
  const minutes = Math.floor((diffMs % HOUR) / MINUTE);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return '<1m';
};

const isOfflineError = (err) => {
  const text = `${err?.code || ''} ${err?.message || ''}`;
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || /network|offline|unavailable|timeout|failed to fetch/i.test(text);
};

const TYPE_META = {
  hybrid: { Icon: Globe, label: 'Hybrid' },
  digital: { Icon: Video, label: 'Online' },
  physical: { Icon: MapPin, label: 'In person' },
};

/* ── component ─────────────────────────────────────────────────────────── */

const EventCard = React.memo(({
  event,
  currentUser,
  tokens = {},
  userStatus,
  onRSVP,
  onOpenEvent,
  hostName = null,
  hostUsername = null,
  hostVerified = false,
}) => {
  const { blurEnabled } = useAdaptiveMaterial();
  const reducedMotion = useReducedMotion();
  const uid = useId();
  const liveRegionId = `ev-${uid.replace(/[^a-zA-Z0-9_-]/g, '')}-status`;

  const eventKey = String(event?.id ?? event?.eventId ?? '');
  const eventKeyRef = useRef(eventKey);
  eventKeyRef.current = eventKey;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // --- dates and lifecycle -------------------------------------------------
  const startDate = toDate(event?.startTime ?? event?.startDate ?? event?.date);
  const endDate = toDate(event?.endDate ?? event?.endTime);
  const startMs = startDate ? startDate.getTime() : null;
  const endMs = endDate ? endDate.getTime() : null;
  const status = normalizeStatus(event?.status);
  const timeZone = validTimeZone(event?.timezone ?? event?.timeZone);

  const [now, setNow] = useState(() => Date.now());
  const nowRef = useRef(now);
  nowRef.current = now;
  const phase = derivePhase(status, startMs, endMs, now);
  const needsClock = phase === 'upcoming' || phase === 'live';

  // One timeout chain per card. It wakes only when something visible changes, pauses while the tab is
  // hidden, and resyncs from the absolute clock when the tab resumes.
  useEffect(() => {
    if (!needsClock || startMs === null) return undefined;
    let timer = null;
    const clear = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };

    const schedule = () => {
      clear();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const t = Date.now();
      const edges = [startMs, endMs !== null && endMs > startMs ? endMs : startMs + NO_END_LIVE_WINDOW_MS].filter((edge) => edge > t);
      const untilEdge = edges.length ? Math.min(...edges) - t : Infinity;
      let untilDisplayChange = Infinity;
      if (t < startMs) {
        const remaining = startMs - t;
        untilDisplayChange = remaining >= DAY ? remaining % HOUR || HOUR : remaining % MINUTE || MINUTE;
      }
      const delay = Math.min(untilEdge, untilDisplayChange);
      if (!Number.isFinite(delay)) return;
      timer = setTimeout(() => { setNow(Date.now()); schedule(); }, Math.min(Math.max(delay + 50, 500), MAX_TIMER_MS));
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') { setNow(Date.now()); schedule(); } else clear();
    };

    // Fresh time when the event itself changes; skipped on mount so a feed does not re-render every card.
    if (Math.abs(Date.now() - nowRef.current) > 1000) setNow(Date.now());
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { clear(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [needsClock, startMs, endMs]);

  const isLive = phase === 'live';
  const isEnded = phase === 'ended';
  const isCancelled = phase === 'cancelled';
  const remainingMs = phase === 'upcoming' && startMs !== null ? startMs - now : null;
  const countdownText = remainingMs !== null ? describeCountdown(remainingMs) : '';
  const isUrgent = remainingMs !== null && remainingMs <= URGENT_MS;

  // --- event content ---------------------------------------------------------
  const title = cleanText(event?.title) || 'Untitled Event';
  const hostDisplay = cleanText(hostUsername) || cleanText(hostName) || cleanText(event?.host?.username) || cleanText(event?.host?.name)
    || cleanText(event?.authorUsername) || cleanText(event?.authorName) || null;
  const isVerified = hostVerified === true || event?.host?.verified === true;
  const location = cleanText(typeof event?.location === 'string' ? event.location : (event?.location?.name || event?.location?.address));
  const categoryLabel = cleanText(event?.category);
  const description = cleanText(event?.shortDescription) || cleanText(event?.description)
    || (cleanText(event?.content) ? truncateSafe(cleanText(event.content), 110) : '');
  const eventStats = event?.stats && typeof event.stats === 'object' ? event.stats : null;
  const attendeeCount = firstCount(event?.stats?.attendeeCount, event?.attendeeCount);
  const interestedCount = firstCount(eventStats?.interestedCount, event?.interestedCount);
  const typeKey = normalizeType(event?.type);
  const typeMeta = typeKey ? TYPE_META[typeKey] : null;
  const parts = startDate ? formatEventParts(startDate, timeZone, now) : null;

  const bannerUrl = safeImageUrl(event?.banner, event ? event.coverImage : '');
  const [failedBanner, setFailedBanner] = useState('');
  const showBanner = Boolean(bannerUrl) && failedBanner !== bannerUrl;

  // --- RSVP ----------------------------------------------------------------------
  const propStatus = normalizeRsvp(userStatus);
  const [pending, setPending] = useState(null); // { key, status }
  const [confirmed, setConfirmed] = useState(null); // { key, status, basis }
  const rsvpLock = useRef(false);

  let displayStatus = propStatus;
  if (pending && pending.key === eventKey) displayStatus = pending.status;
  else if (confirmed && confirmed.key === eventKey && confirmed.basis === propStatus) displayStatus = confirmed.status;
  const isBusy = Boolean(pending && pending.key === eventKey);

  const rsvpAvailable = event?.rsvpEnabled !== false && typeof onRSVP === 'function' && (phase === 'upcoming' || phase === 'live' || phase === 'unscheduled');
  const canOpen = typeof onOpenEvent === 'function';

  const handleRSVP = useCallback(async (nextStatus) => {
    if (rsvpLock.current) return;
    if (!currentUser) { toast.info('Sign in to RSVP'); return; }
    if (typeof onRSVP !== 'function') { onOpenEvent?.(event); return; }
    const startedFor = eventKeyRef.current;
    const previous = pending && pending.key === startedFor ? pending.status
      : (confirmed && confirmed.key === startedFor && confirmed.basis === propStatus ? confirmed.status : propStatus);
    const finalStatus = previous === nextStatus ? null : nextStatus;

    rsvpLock.current = true;
    setPending({ key: startedFor, status: finalStatus });
    try {
      await Promise.resolve(onRSVP(finalStatus));
      if (mountedRef.current && eventKeyRef.current === startedFor) {
        setConfirmed({ key: startedFor, status: finalStatus, basis: propStatus });
      }
    } catch (err) {
      __log.error('RSVP error:', err);
      if (mountedRef.current && eventKeyRef.current === startedFor) {
        toast.error(isOfflineError(err) ? 'You appear to be offline. Try again when you are connected.' : 'RSVP failed. Please try again.');
      }
    } finally {
      rsvpLock.current = false;
      if (mountedRef.current) setPending((cur) => (cur && cur.key === startedFor ? null : cur));
    }
  }, [currentUser, onRSVP, onOpenEvent, event, pending, confirmed, propStatus]);

  const handleOpen = useCallback(() => { onOpenEvent?.(event); }, [onOpenEvent, event]);

  if (!event) return null;

  // --- presentation ----------------------------------------------------------------
  const themeAttr = tokens?.isDark === true ? 'dark' : tokens?.isDark === false ? 'light' : 'auto';
  const isGoing = displayStatus === 'going';
  const isInterested = displayStatus === 'interested';
  const isWaitlisted = displayStatus === 'waitlisted';
  const cssVars = { '--ev-brand': BRAND_GRADIENT };
  if (tokens?.text) cssVars['--ev-tx'] = tokens.text;
  if (tokens?.textSecondary) cssVars['--ev-tx2'] = tokens.textSecondary;

  const myStatusText = isGoing ? "You're going" : isInterested ? "You're interested" : isWaitlisted ? "You're on the waitlist" : '';
  const phaseLabel = isCancelled ? 'Cancelled' : isEnded ? 'Ended' : isLive ? 'Live now' : '';

  const thumbInner = (
    <>
      <div className="ev-thumb-art" aria-hidden="true">
        <Calendar />
      </div>
      {showBanner && (
        <LazyImage
          src={bannerUrl}
          alt={canOpen ? '' : title}
          className="ev-img"
          onError={() => setFailedBanner(bannerUrl)}
        />
      )}
    </>
  );

  return (
    <motion.article
      className="ev-card"
      data-theme={themeAttr}
      data-phase={phase}
      data-blur={blurEnabled ? 'on' : 'off'}
      style={cssVars}
      aria-label={`Event: ${title}`}
      initial={reducedMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
      transition={{ duration: 0.16 }}
    >
      <div className="ev-shell">
        <div className="ev-inner">
          <div className="ev-body">
            <div className="ev-headline">
              <div className="ev-date" role="group" aria-label={parts ? `Starts ${parts.full}` : 'Date to be announced'}>
                <span className="ev-date-m" aria-hidden="true">{parts ? parts.month : '—'}</span>
                <span className="ev-date-d" aria-hidden="true">{parts ? parts.day : '—'}</span>
                {parts && <span className="ev-date-t" aria-hidden="true">{parts.time}</span>}
              </div>

              <div className="ev-main">
                {(isLive || isEnded || isCancelled || (phase === 'upcoming' && isUrgent) || typeMeta || categoryLabel) && (
                  <div className="ev-badges">
                    {isLive && <span className="ev-chip" data-tone="live"><span className="ev-dot" aria-hidden="true" /><span>LIVE</span></span>}
                    {isEnded && <span className="ev-chip"><span>Ended</span></span>}
                    {isCancelled && <span className="ev-chip" data-tone="cancelled"><span>Cancelled</span></span>}
                    {phase === 'upcoming' && isUrgent && <span className="ev-chip" data-tone="soon"><Clock aria-hidden="true" /><span>Soon</span></span>}
                    {typeMeta && (
                      <span className="ev-chip"><typeMeta.Icon aria-hidden="true" /><span>{typeMeta.label}</span></span>
                    )}
                    {categoryLabel && <span className="ev-chip"><span>{categoryLabel}</span></span>}
                  </div>
                )}

                {canOpen ? (
                  <button type="button" className="ev-title-btn" onClick={handleOpen}>
                    <h3 className="ev-title" data-cancelled={isCancelled || undefined}>{title}</h3>
                  </button>
                ) : (
                  <h3 className="ev-title" data-cancelled={isCancelled || undefined}>{title}</h3>
                )}

                <div className="ev-meta">
                  {hostDisplay && (
                    <span>
                      <UserCheck aria-hidden="true" />
                      <span className="ev-ell">Hosted by <b>{hostDisplay}</b></span>
                      {isVerified && (
                        <>
                          <CheckCircle className="ev-verified" aria-hidden="true" />
                          <span className="ev-sr">Verified host</span>
                        </>
                      )}
                    </span>
                  )}
                  {location && (
                    <span>
                      <MapPin aria-hidden="true" />
                      <span className="ev-ell">{location}</span>
                    </span>
                  )}
                </div>
              </div>

              {canOpen ? (
                <button type="button" className="ev-thumb" onClick={handleOpen} aria-label={`Open event ${title}${phaseLabel ? `, ${phaseLabel}` : ''}`}>
                  {thumbInner}
                </button>
              ) : (
                <div className="ev-thumb" role="group" aria-label={`Event cover${phaseLabel ? `, ${phaseLabel}` : ''}`}>{thumbInner}</div>
              )}
            </div>

            {(countdownText || isLive || isEnded || isCancelled || myStatusText || description) && (
              <div className="ev-time">
                {countdownText && (
                  <span className="ev-pill" data-urgent={isUrgent || undefined}>
                    <Clock aria-hidden="true" />
                    <span>{isUrgent ? 'Starts in ' : 'In '}{countdownText}</span>
                  </span>
                )}
                {isLive && <span className="ev-pill" data-tone="live"><span className="ev-dot" aria-hidden="true" /><span>Happening now</span></span>}
                {isEnded && <span className="ev-pill"><span>Ended</span></span>}
                {isCancelled && <span className="ev-pill" data-tone="live"><span>Cancelled</span></span>}
                <span id={liveRegionId} className="ev-mystatus" data-kind={displayStatus || undefined} role="status" aria-live="polite">
                  {myStatusText && (
                    <>
                      {isWaitlisted ? <Clock aria-hidden="true" /> : <CheckCircle aria-hidden="true" />}
                      <span>{myStatusText}</span>
                    </>
                  )}
                </span>
              </div>
            )}

            {description && <p className="ev-desc">{description}</p>}

            <div className="ev-foot">
              <div className="ev-stats">
                <span aria-label={attendeeCount === null ? 'Attendance unavailable' : `${attendeeCount.toLocaleString('en-US')} going`}>
                  <b>{attendeeCount === null ? '—' : formatCompact(attendeeCount)}</b> going
                </span>
                {interestedCount !== null && interestedCount > 0 && (
                  <span aria-label={`${interestedCount.toLocaleString('en-US')} interested`}>
                    <b>{formatCompact(interestedCount)}</b> interested
                  </span>
                )}
              </div>

              {rsvpAvailable ? (
                <div className="ev-actions" role="group" aria-label="RSVP">
                  <button
                    type="button"
                    className="ev-btn"
                    data-variant={isWaitlisted ? 'waitlist' : isGoing ? 'primary-on' : 'primary'}
                    onClick={() => handleRSVP(isWaitlisted ? 'waitlisted' : 'going')}
                    disabled={isBusy}
                    aria-pressed={isGoing || isWaitlisted}
                    aria-busy={isBusy || undefined}
                    aria-label={isWaitlisted ? 'On the waitlist. Activate to leave the waitlist.' : isGoing ? 'Going. Activate to cancel your RSVP.' : 'Mark as going'}
                  >
                    {isBusy ? <span className="ev-spin" aria-hidden="true" /> : (isGoing ? <CheckCircle aria-hidden="true" /> : isWaitlisted ? <Clock aria-hidden="true" /> : <UserCheck aria-hidden="true" />)}
                    <span>{isWaitlisted ? 'Leave waitlist' : isGoing ? 'Going' : 'Going'}</span>
                  </button>
                  <button
                    type="button"
                    className="ev-btn"
                    data-variant={isInterested ? 'selected' : undefined}
                    onClick={() => handleRSVP('interested')}
                    disabled={isBusy}
                    aria-pressed={isInterested}
                    aria-busy={isBusy || undefined}
                    aria-label={isInterested ? 'Interested. Activate to remove your interest.' : 'Mark as interested'}
                  >
                    {isInterested ? <CheckCircle aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
                    <span>Interested</span>
                  </button>
                </div>
              ) : (
                canOpen && (
                  <div className="ev-actions">
                    <button type="button" className="ev-btn ev-view" data-variant="primary" onClick={handleOpen}>
                      <span>View Event</span>
                      <ExternalLink aria-hidden="true" />
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      </div>
    </motion.article>
  );
});

EventCard.displayName = 'EventCard';
export default EventCard;
