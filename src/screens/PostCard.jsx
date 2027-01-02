import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/PostCard.jsx
//
// Arvdoul post card: non-emissive crystal liquid glass (no glow, no ambient light), safe feed-scale
// behaviour, and identity-scoped state.
//
// Lifecycle contract: the exported <PostCard> keys its content by `post.id` and the authenticated uid,
// so switching post or account remounts the card. Every piece of per-post / per-viewer state (likes,
// reactions, follow, polls, answers, RSVP, reveal state, view/impression flags, pending writes) is
// therefore created fresh, and pending writes of the old identity are flushed by the unmount cleanup
// with the identity they were created for. No ref has to be hand-reset.

import React, { Suspense, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useReducer } from 'react';
import { lazyWithRetry } from '../utils/lazyWithRetry.js';
import { createPortal } from 'react-dom';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { patchWarmFeedPost, readLocalLikes, setLocalLike } from '../utils/localContentCache.js';
import { countersManager } from '../utils/CountersManager.js';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { tokens as brandTokens, BRAND_GRADIENT, brandRgba } from '../design-system/tokens.js';
import firestoreService from '../services/firestoreService';
import { trackAnalyticsEvent } from '../services/analyticsService';
import * as userService from '../services/userService';
let _commentServicePromise = null;
const loadCommentService = () => (_commentServicePromise ||= import('../services/commentService').then((m) => m.default || m));
let _monetizationServicePromise = null;
const loadMonetizationService = () => (_monetizationServicePromise ||= import('../services/monetizationService'));
let _advertisingServicePromise = null;
const loadAdvertisingService = () => (_advertisingServicePromise ||= import('../services/advertisingService').then((m) => m.default || m));
let _creatorEarningsServicePromise = null;
const loadCreatorEarningsService = () => (_creatorEarningsServicePromise ||= import('../services/creatorEarningsService').then((m) => m.default || m));
import { triggerHaptic } from '../utils/haptics';
import { downloadMediaFile } from '../utils/mediaDownload.js';
import { resolveActorName } from '../services/profileReadModel.js';
import { Heart, MessageCircle, Share2, Bookmark, MoreHorizontal, Gift, MapPin, Globe, CheckCircle, Zap, Crown, TrendingUp, BarChart3, Coins, Send, AlertTriangle, Download, RefreshCw, Quote, PlusCircle, Copy, X, Users, ShoppingBag, ExternalLink, Handshake, Tag, Eye, ShieldAlert, FileText, Clock, UserPlus, UserCheck } from "lucide-react";
import { FaHeart, FaWhatsapp, FaTelegram, FaTwitter, FaFacebook, FaInstagram } from 'react-icons/fa6';

// Core sub-cards loaded immediately; specialized formats lazy-loaded on demand
import TextCard from './PostCard/TextCard';
import ImageCard from './PostCard/ImageCard';
import VideoCard from './PostCard/VideoCard';
const AudioCard = lazyWithRetry(() => import('./PostCard/AudioCard'), 'AudioCard');
const PollCard = lazyWithRetry(() => import('./PostCard/PollCard'), 'PollCard');
const QuestionCard = lazyWithRetry(() => import('./PostCard/QuestionCard'), 'QuestionCard');
const EventCard = lazyWithRetry(() => import('./PostCard/EventCard'), 'EventCard');
const LinkCard = lazyWithRetry(() => import('./PostCard/LinkCard'), 'LinkCard');
import { VIRTUAL_GIFTS } from '../data/videoData';
// One count formatter for the whole app (unknown -> '—'); a local copy drifted.
import { formatCount } from '../lib/searchUtils';
import { formatRelativeTime } from '../i18n/format.js';
import { useLocaleVersion } from '../i18n/useLocale.js';
import { LazyImage } from '../components/Shared/LazyImage';
import RichText from '../components/Shared/RichText.jsx';
import { enqueueAction } from '../offline/syncEngine.js';
import { copyToClipboard, getPostUrl } from '../utils/shareUtils.js';

const cn = (...classes) => classes.filter(Boolean).join(' ');

/* ── 1. Material system ────────────────────────────────────────────────────
 * Non-emissive crystal glass: translucent navy (dark) / pearl (light) surfaces, a neutral hairline
 * border, a static neutral inner highlight and a neutral physical shadow. Nothing in this file emits
 * light: no glow shadows, no radial light gradients, no coloured halos.
 * The stylesheet is injected once for the whole feed (not once per card). Only the card shell uses
 * backdrop blur; inner surfaces are plain translucent fills so a long feed stays smooth.
 */
const POSTCARD_CSS = `
[data-pc-theme]{--pc-focus:#4D9BFF;--pc-brand:var(--arv-brand-blue);--pc-brand-press:#0449C9;--pc-danger:#FF4D67}
[data-pc-theme="dark"]{
  --pc-text:#FFFFFF;--pc-text2:rgba(255,255,255,.74);--pc-text3:rgba(255,255,255,.52);--pc-link:#6EB1FF;
  --pc-card:linear-gradient(155deg,rgba(28,40,96,.58) 0%,rgba(10,16,48,.74) 55%,rgba(6,11,34,.82) 100%);
  --pc-border:rgba(255,255,255,.14);--pc-hairline:rgba(255,255,255,.09);
  --pc-inset:inset 0 1px 1px rgba(255,255,255,.22),inset 0 -1px 0 rgba(255,255,255,.05);--pc-shadow:0 16px 36px -18px rgba(0,0,0,.68);
  --pc-surface:rgba(255,255,255,.06);--pc-surface-hover:rgba(255,255,255,.1);--pc-surface-press:rgba(255,255,255,.14);
  --pc-sheet:rgba(14,21,58,.92);--pc-scrim:rgba(1,3,12,.62);--pc-solid:var(--arv-surface-raised);--pc-warn:#F5C451;--pc-save:#6EB1FF}
[data-pc-theme="light"]{
  --pc-text:#111827;--pc-text2:rgba(15,23,42,.66);--pc-text3:rgba(15,23,42,.48);--pc-link:#0B55E0;
  --pc-card:linear-gradient(155deg,rgba(255,255,255,.92) 0%,rgba(244,247,253,.84) 100%);
  --pc-border:rgba(15,23,42,.11);--pc-hairline:rgba(15,23,42,.08);
  --pc-inset:inset 0 1px 1px #FFFFFF,inset 0 -1px 0 rgba(15,23,42,.04);--pc-shadow:0 14px 28px -18px rgba(15,23,42,.26);
  --pc-surface:rgba(15,23,42,.045);--pc-surface-hover:rgba(15,23,42,.075);--pc-surface-press:rgba(15,23,42,.11);
  --pc-sheet:rgba(255,255,255,.94);--pc-scrim:rgba(15,23,42,.4);--pc-solid:#FFFFFF;--pc-warn:#8A5A00;--pc-save:#0B55E0}

.pc-card{position:relative;width:100%;min-width:0;flex-shrink:0;box-sizing:border-box;overflow:hidden;margin:8px 0;border-radius:22px;border:1px solid var(--pc-border);background:var(--pc-card);
  box-shadow:var(--pc-inset),var(--pc-shadow);color:var(--pc-text);font-family:inherit;
  -webkit-backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));-webkit-tap-highlight-color:transparent}
@supports ((mask-composite:exclude) or (-webkit-mask-composite:xor)){
  .pc-card::before{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;z-index:0;
    background:linear-gradient(140deg,rgba(255,255,255,.42),rgba(255,255,255,.06) 32%,${brandRgba(0.36)});
    -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
    -webkit-mask-composite:xor;mask-composite:exclude;opacity:.68}
  .pc-card > *{position:relative;z-index:1}
}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.pc-card{background:var(--pc-solid)}}
@media (prefers-reduced-transparency:reduce){.pc-card{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--pc-solid)}.pc-card::before{display:none}}
html.arvdoul-lite-mode .pc-card,
html.arvdoul-lite-mode .pc-sheet,
html.arvdoul-lite-mode .pc-reactions,
html.arvdoul-lite-mode .pc-reveal{-webkit-backdrop-filter:none;backdrop-filter:none}
html.arvdoul-lite-mode .pc-card{background:var(--pc-solid);box-shadow:0 2px 10px rgba(0,0,0,.18)}
html.arvdoul-lite-mode .pc-card::before{display:none}
html.arvdoul-lite-mode .pc-sheet,
html.arvdoul-lite-mode .pc-reactions{background:var(--pc-solid)}
html.arvdoul-lite-mode .pc-reveal{background:rgba(8,12,30,.92)}
html.arvdoul-lite-mode .pc-pulse{animation:none}

[data-pc-theme] :where(button,a,select,[role="menuitem"]):focus-visible{outline:2px solid var(--pc-focus);outline-offset:2px}
.pc-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}
.pc-mono{font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace}

/* header */
.pc-head{display:flex;align-items:flex-start;gap:12px;padding:14px 12px 10px 14px}
.pc-avatar-btn{position:relative;flex:none;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:none;cursor:pointer;display:grid;place-items:center}
.pc-avatar-ring{display:grid;place-items:center;width:44px;height:44px;padding:2px;border-radius:50%;box-sizing:border-box}
.pc-avatar-ring[data-unseen="true"]{background:${BRAND_GRADIENT}}
.pc-avatar-ring[data-unseen="false"]{background:var(--pc-border)}
.pc-avatar-ring .pc-avatar{width:100%;height:100%;border:2px solid var(--pc-solid)}
.pc-avatar{width:44px;height:44px;border-radius:50%;object-fit:cover;border:1px solid var(--pc-border);background:var(--pc-surface)}
.pc-id{flex:1 1 auto;min-width:0}
.pc-name-row{display:flex;align-items:center;flex-wrap:nowrap;gap:4px 6px;min-width:0;max-width:100%;overflow:visible}
.pc-name{flex:0 1 auto;max-width:100%;min-width:0;padding:0;border:0;background:none;font:inherit;font-size:15px;line-height:1.3;font-weight:650;letter-spacing:-.005em;color:var(--pc-text);text-align:left;cursor:pointer;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-verified{width:15px;height:15px;flex:none;color:var(--pc-link)}
.pc-tag-inline{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;font-weight:650;line-height:1.2;color:var(--pc-text2);white-space:nowrap}
.pc-tag-inline svg{width:12px;height:12px;flex:none;color:var(--pc-link)}
.pc-tag{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:8px;background:var(--pc-surface);border:1px solid var(--pc-hairline);
  font-size:10.5px;font-weight:650;line-height:1;color:var(--pc-text2);white-space:nowrap}
.pc-tag svg{width:11px;height:11px;flex:none}
.pc-meta{display:flex;align-items:center;flex-wrap:wrap;gap:2px 6px;margin-top:2px;font-size:12.5px;line-height:1.35;color:var(--pc-text2);min-width:0}
.pc-meta > span,.pc-meta > time{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-meta svg{width:12px;height:12px;flex:none}
.pc-sub{display:flex;align-items:center;gap:5px;margin-top:2px;font-size:12px;line-height:1.35;color:var(--pc-text2);min-width:0}
.pc-sub svg{width:12px;height:12px;flex:none}
.pc-sub span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-head-actions{display:flex;align-items:center;gap:2px;flex:none}
.pc-icon-btn{display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:none;color:var(--pc-text2);cursor:pointer;transition:background-color .14s,color .14s}
.pc-icon-btn svg{width:18px;height:18px}
@media (hover:hover){.pc-icon-btn:hover{background:var(--pc-surface-hover);color:var(--pc-text)}}
.pc-icon-btn:active{background:var(--pc-surface-press)}

/* follow: Arvdoul DNA pill with none, follow_back, requested, following */
.pc-follow{position:relative;z-index:2;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;min-height:26px;padding:0;border:0;background:none;cursor:pointer;touch-action:manipulation;pointer-events:auto}
.pc-follow::after{content:"";position:absolute;inset:-8px 0}
.pc-follow > span{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 10px;border-radius:999px;font-size:11.5px;font-weight:650;letter-spacing:-.01em;line-height:1;white-space:nowrap;
  border:1px solid transparent;transition:transform .14s,opacity .14s,filter .14s,background-color .14s}
.pc-follow > span svg{width:12px;height:12px;flex:none}
.pc-follow[data-state="none"] > span,
.pc-follow[data-state="follow_back"] > span{background:${BRAND_GRADIENT};color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.24),0 6px 16px -6px ${brandRgba(0.45)}}
.pc-follow[data-state="following"] > span{background:var(--pc-surface);border-color:var(--pc-border);color:var(--pc-text);box-shadow:var(--pc-inset)}
.pc-follow[data-state="requested"] > span{background:var(--pc-surface);border:1px dashed var(--pc-text3);color:var(--pc-text2)}
@media (hover:hover){.pc-follow[data-state="none"]:hover:not(:disabled) > span,.pc-follow[data-state="follow_back"]:hover:not(:disabled) > span{filter:brightness(1.08);transform:translateY(-0.5px)}.pc-follow[data-state="following"]:hover:not(:disabled) > span{background:var(--pc-surface-hover)}}
.pc-follow:active:not(:disabled) > span{transform:scale(.96)}
.pc-follow:disabled{cursor:progress}
.pc-follow:disabled > span{opacity:.68}

/* neutral notices and disclosures */
.pc-note{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;margin:0 14px 10px;padding:10px 12px;border-radius:14px;
  background:var(--pc-surface);border:1px solid var(--pc-hairline);font-size:12.5px;line-height:1.4;color:var(--pc-text)}
.pc-note-main{display:flex;align-items:center;gap:8px;min-width:0;font-weight:600}
.pc-note-main svg{width:15px;height:15px;flex:none}
.pc-note-main span{min-width:0;overflow-wrap:anywhere}
.pc-note-danger svg{color:var(--pc-danger)}.pc-note-warn svg{color:var(--pc-warn)}.pc-note-link svg{color:var(--pc-link)}
.pc-pill{display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:0 8px;border-radius:8px;background:var(--pc-surface-hover);font-size:11px;font-weight:700;color:var(--pc-text2);text-transform:uppercase;letter-spacing:.02em}
.pc-cta{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;min-height:44px;padding:0 16px;border-radius:16px;background:var(--pc-brand);color:#fff;font-size:12.5px;font-weight:650;text-decoration:none;transition:background-color .14s,transform .14s}
.pc-cta svg{width:13px;height:13px}
@media (hover:hover){.pc-cta:hover{background:var(--pc-brand-press)}}
.pc-cta:active{transform:scale(.97)}
.pc-linkbtn{display:inline-flex;align-items:center;gap:4px;min-height:44px;padding:0 4px;border:0;background:none;font:inherit;font-size:12.5px;font-weight:650;color:var(--pc-link);text-decoration:none;cursor:pointer;flex:none}
.pc-linkbtn svg{width:13px;height:13px}
@media (hover:hover){.pc-linkbtn:hover{text-decoration:underline}}

/* content */
.pc-body{margin:0;padding:2px 14px 8px;font-size:15px;line-height:1.5;color:var(--pc-text);white-space:pre-line;overflow-wrap:anywhere}
.pc-tags{display:flex;flex-wrap:wrap;gap:0 10px;padding:0 14px 6px}
.pc-tags button{min-height:44px;padding:0 2px;border:0;background:none;font:inherit;font-size:13.5px;font-weight:600;color:var(--pc-link);cursor:pointer}
@media (hover:hover){.pc-tags button:hover{text-decoration:underline}}
.pc-repost-ctx{display:flex;align-items:center;gap:6px;padding:0 14px 4px;font-size:12.5px;color:var(--pc-text2)}
.pc-repost-ctx svg{width:13px;height:13px;flex:none}
.pc-embed{margin:4px 14px 8px;padding:12px;border-radius:16px;background:var(--pc-surface);border:1px solid var(--pc-hairline)}
.pc-subcard{margin:4px 14px 8px;min-width:0}
.pc-embed img{display:block;width:100%;max-height:240px;margin-top:8px;border-radius:12px;object-fit:cover}
.pc-media{position:relative}
.pc-reveal{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:16px;text-align:center;
  background:rgba(8,12,30,.62);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);color:#fff}
.pc-reveal svg{width:26px;height:26px;color:#F5C451}
.pc-reveal p{margin:0;font-size:13px;font-weight:650;line-height:1.35}
.pc-reveal button{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:0 18px;border:1px solid rgba(255,255,255,.28);border-radius:999px;background:rgba(255,255,255,.14);color:#fff;font:inherit;font-size:13px;font-weight:650;cursor:pointer}
.pc-reveal button svg{width:15px;height:15px;color:#fff}
.pc-blurred{filter:blur(22px);pointer-events:none;user-select:none}
.pc-transcript{margin:2px 14px 6px}
.pc-transcript-toggle{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:0;border:0;background:none;font:inherit;font-size:12.5px;font-weight:600;color:var(--pc-text2);cursor:pointer}
.pc-transcript-toggle svg{width:14px;height:14px}
.pc-transcript-body{padding:10px 12px;border-radius:14px;background:var(--pc-surface);border:1px solid var(--pc-hairline);font-size:13px;line-height:1.5;color:var(--pc-text)}

/* comments preview */
.pc-comments{padding:0 14px 6px}
.pc-comments-all{display:inline-flex;align-items:center;min-height:44px;padding:0;border:0;background:none;font:inherit;font-size:13px;font-weight:600;color:var(--pc-text2);cursor:pointer;font-variant-numeric:tabular-nums}
@media (hover:hover){.pc-comments-all:hover{color:var(--pc-text)}}
.pc-comment{display:flex;gap:8px;padding:4px 0}
.pc-comment img{width:26px;height:26px;flex:none;border-radius:50%;object-fit:cover}
.pc-comment p{margin:0;font-size:13px;line-height:1.4;color:var(--pc-text2);min-width:0;overflow-wrap:anywhere}
.pc-comment strong{margin-right:5px;font-weight:650;color:var(--pc-text)}

/* engagement summary + action bar */
.pc-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:34px;margin:2px 14px 0;border-top:1px solid var(--pc-hairline);font-size:12.5px;color:var(--pc-text2)}
.pc-summary-stats{display:flex;flex-wrap:wrap;align-items:center;gap:2px 14px;min-width:0;font-variant-numeric:tabular-nums}
.pc-summary-stats span{display:inline-flex;align-items:center;gap:5px}
.pc-summary-stats svg{width:13px;height:13px}
.pc-analytics-toggle{display:inline-flex;align-items:center;gap:5px;min-height:44px;padding:0 2px;border:0;background:none;font:inherit;font-size:12.5px;font-weight:600;color:var(--pc-text2);cursor:pointer;flex:none}
.pc-analytics-toggle svg{width:14px;height:14px}
.pc-analytics{margin:0 14px 8px;padding:10px 12px;border-radius:14px;background:var(--pc-surface);border:1px solid var(--pc-hairline);font-size:12.5px;color:var(--pc-text2)}
.pc-analytics-row{display:flex;justify-content:space-between;gap:12px;padding:2px 0}
.pc-analytics-row b{font-weight:650;color:var(--pc-text);font-variant-numeric:tabular-nums}
.pc-skel{display:block;height:12px;border-radius:6px;background:var(--pc-surface-hover)}
.pc-pulse{animation:pc-pulse 1.5s ease-in-out infinite}
@keyframes pc-pulse{0%,100%{opacity:1}50%{opacity:.5}}
.pc-actions{display:flex;align-items:stretch;gap:2px;padding:3px 6px 6px;border-top:1px solid var(--pc-hairline)}
.pc-act{display:flex;flex:1 1 0;min-width:0;min-height:52px;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:4px 2px;border:0;border-radius:14px;background:none;
  font:inherit;font-size:11px;font-weight:600;line-height:1.1;color:var(--pc-text2);cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none;
  transition:background-color .14s,color .14s,transform .14s}
.pc-act svg{width:20px;height:20px;flex:none}
.pc-act > span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-act-emoji{font-size:19px;line-height:20px;height:20px}
@media (hover:hover){.pc-act:hover:not(:disabled){background:var(--pc-surface-hover);color:var(--pc-text)}}
.pc-act:active:not(:disabled){background:var(--pc-surface-press);transform:scale(.97)}
.pc-act[data-holding="true"]:not(:disabled){background:var(--pc-surface-press);transform:scale(.93)}
.pc-act:disabled{opacity:.5;cursor:not-allowed}
.pc-act[aria-pressed="true"]{color:var(--pc-text)}
.pc-act[data-kind="like"][aria-pressed="true"]{color:var(--pc-danger)}
.pc-act[data-kind="save"][aria-pressed="true"]{color:var(--pc-save)}
.pc-act[aria-pressed="true"] svg{fill:currentColor}

/* overlays (portaled to <body>): one coherent sheet material */
.pc-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:flex-end;justify-content:center;background:var(--pc-scrim);color:var(--pc-text);font-family:inherit}
@media (min-width:640px){.pc-overlay{align-items:center}}
.pc-overlay-clear{background:transparent}
.pc-sheet{position:relative;width:100%;max-width:420px;max-height:88vh;max-height:88dvh;overflow-y:auto;overscroll-behavior:contain;padding:8px 16px calc(16px + env(safe-area-inset-bottom,0px));
  border-radius:26px 26px 0 0;border:1px solid var(--pc-border);border-bottom:0;background:var(--pc-sheet);box-shadow:var(--pc-inset),0 -16px 36px -24px rgba(0,0,0,.5);
  -webkit-backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate))}
@media (min-width:640px){.pc-sheet{border-radius:26px;border-bottom:1px solid var(--pc-border);padding-bottom:16px}}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.pc-sheet{background:var(--pc-solid)}}
@media (prefers-reduced-transparency:reduce){.pc-sheet{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--pc-solid)}}
.pc-grab{width:38px;height:4px;margin:0 auto 6px;border-radius:99px;background:var(--pc-text3);opacity:.5}
@media (min-width:640px){.pc-grab{display:none}}
.pc-sheet-head{display:flex;align-items:center;justify-content:space-between;min-height:44px}
.pc-sheet-head h2{margin:0;font-size:16px;line-height:1.3;font-weight:700;color:var(--pc-text)}
.pc-share-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px 4px;margin:6px 0 10px}
.pc-share-item{display:flex;flex-direction:column;align-items:center;gap:6px;min-height:76px;padding:8px 2px;border:0;border-radius:16px;background:none;font:inherit;font-size:11.5px;font-weight:600;line-height:1.2;color:var(--pc-text2);text-decoration:none;text-align:center;cursor:pointer}
.pc-share-item > i{display:grid;place-items:center;width:46px;height:46px;border-radius:50%;background:var(--pc-surface);border:1px solid var(--pc-hairline);color:var(--pc-text)}
.pc-share-item svg{width:20px;height:20px}
@media (hover:hover){.pc-share-item:hover:not([aria-disabled="true"]) > i{background:var(--pc-surface-hover)}}
.pc-share-item[aria-disabled="true"]{opacity:.5;cursor:not-allowed}
.pc-list{margin-top:4px;padding-top:6px;border-top:1px solid var(--pc-hairline)}
.pc-list-item{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;padding:0 12px;border:0;border-radius:14px;background:none;font:inherit;font-size:14.5px;font-weight:550;color:var(--pc-text);text-align:left;cursor:pointer}
.pc-list-item svg{width:19px;height:19px;flex:none;color:var(--pc-text2)}
@media (hover:hover){.pc-list-item:hover:not(:disabled){background:var(--pc-surface-hover)}}
.pc-list-item:disabled{opacity:.5;cursor:not-allowed}
.pc-reactions{position:fixed;z-index:1001;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;width:min(300px,calc(100vw - 24px));padding:10px;border-radius:22px;
  border:1px solid var(--pc-border);background:var(--pc-sheet);box-shadow:var(--pc-inset),0 14px 30px -18px rgba(0,0,0,.5);
  -webkit-backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate))}
.pc-reaction{display:flex;flex-direction:column;align-items:center;gap:2px;min-height:60px;padding:6px 2px;border:0;border-radius:14px;background:none;font:inherit;font-size:24px;line-height:1.2;cursor:pointer}
.pc-reaction small{font-size:10.5px;font-weight:600;color:var(--pc-text2)}
@media (hover:hover){.pc-reaction:hover{background:var(--pc-surface-hover)}}
.pc-reaction[aria-checked="true"]{background:var(--pc-surface-press)}
.pc-gift-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0}
.pc-gift{display:flex;flex-direction:column;align-items:center;gap:2px;min-height:84px;padding:10px;border:1px solid var(--pc-hairline);border-radius:18px;background:var(--pc-surface);font:inherit;color:var(--pc-text);cursor:pointer;transition:background-color .14s,border-color .14s}
.pc-gift[aria-checked="true"]{background:var(--pc-surface-press);border-color:var(--pc-text3)}
.pc-gift b{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:650}
.pc-gift em{display:inline-flex;align-items:center;gap:4px;font-style:normal;font-size:12px;font-weight:650;color:var(--pc-warn);font-variant-numeric:tabular-nums}
.pc-gift em svg{width:12px;height:12px}
.pc-primary{display:flex;align-items:center;justify-content:center;width:100%;min-height:50px;border:0;border-radius:16px;background:var(--pc-brand);color:#fff;font:inherit;font-size:15px;font-weight:650;cursor:pointer;transition:background-color .14s,transform .14s}
@media (hover:hover){.pc-primary:hover:not(:disabled){background:var(--pc-brand-press)}}
.pc-primary:active:not(:disabled){transform:scale(.985)}
.pc-primary:disabled{opacity:.5;cursor:not-allowed}
.pc-balance{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:13.5px;color:var(--pc-text2)}
.pc-balance b{display:inline-flex;align-items:center;gap:5px;font-weight:700;color:var(--pc-warn);font-variant-numeric:tabular-nums}
.pc-balance svg{width:14px;height:14px}
.pc-hint{margin:8px 0 0;font-size:12px;line-height:1.4;color:var(--pc-text2);text-align:center}
.pc-error{margin:8px 0;padding:24px 20px;text-align:center;border-radius:22px;border:1px solid var(--pc-border);background:var(--pc-card);box-shadow:var(--pc-inset),var(--pc-shadow);color:var(--pc-text)}
.pc-error svg{width:30px;height:30px;color:var(--pc-danger)}
.pc-error p{margin:8px 0 0;font-size:14px;font-weight:600}
.pc-error button{margin-top:12px;min-height:44px;padding:0 20px;border:0;border-radius:999px;background:var(--pc-brand);color:#fff;font:inherit;font-size:14px;font-weight:650;cursor:pointer}
.pc-heart{position:absolute;z-index:50;pointer-events:none;color:var(--pc-danger)}
.pc-heart svg{width:64px;height:64px}

@media (forced-colors:active){
  .pc-card,.pc-sheet,.pc-reactions,.pc-note,.pc-embed,.pc-error{border:1px solid CanvasText;background:Canvas;color:CanvasText;box-shadow:none}
  .pc-follow > span,.pc-cta,.pc-primary{border:1px solid CanvasText;background:ButtonFace;color:ButtonText}
}
@media (prefers-reduced-motion:reduce){
  [data-pc-theme] *{transition:none!important;animation:none!important}
}
`;

const POSTCARD_STYLE_ID = 'arvdoul-postcard-styles';
(function ensurePostCardStyles() {
  if (typeof document === 'undefined' || document.getElementById(POSTCARD_STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = POSTCARD_STYLE_ID;
  el.textContent = POSTCARD_CSS;
  document.head.appendChild(el);
})();

/*
 * Design values handed to the sub-cards as `tokens`. Every key the sub-cards may already read is kept.
 * `neonPurple` is only the flat brand fill the sub-cards use for filled bars (an alias of `brandFill`);
 * it is no longer an effect, and the old glow keys (`followGlow`, `actionBarGlow`, `actionBarBg`) are gone.
 */
const getDesignTokens = (theme) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  return {
    isDark,
    primary: isDark ? '#6EB1FF' : '#0B55E0',
    secondary: brandTokens.color.brand.blue,
    accent: '#FF2D55',
    gold: '#D4AF37',
    surface: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.045)',
    border: isDark ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.09)',
    text: isDark ? '#FFFFFF' : '#111827',
    textMuted: isDark ? 'rgba(255,255,255,0.52)' : 'rgba(0,0,0,0.48)',
    textSecondary: isDark ? 'rgba(255,255,255,0.72)' : 'rgba(0,0,0,0.62)',
    cardBg: isDark ? 'rgba(12,19,56,0.62)' : 'rgba(255,255,255,0.86)',
    cardBgAlt: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.045)',
    overlayBg: isDark ? 'rgba(1,3,12,0.62)' : 'rgba(15,23,42,0.4)',
    overlayPanel: isDark ? 'rgba(14,21,58,0.92)' : 'rgba(255,255,255,0.95)',
    overlayPanelBorder: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.1)',
    shadowDirectional: isDark ? '0 12px 26px -18px rgba(0,0,0,0.6)' : '0 12px 24px -18px rgba(15,23,42,0.24)',
    brandFill: BRAND_GRADIENT,
    neonPurple: BRAND_GRADIENT,
  };
};

/* ── 2. Shared helpers ─────────────────────────────────────────────────── */

const FOCUSABLE_SELECTOR = 'a[href],button:not([disabled]),[tabindex]:not([tabindex="-1"]),input:not([disabled]),select:not([disabled]),textarea:not([disabled])';

/** User-facing message for a failed operation. Raw service / Firebase text is never shown. */
function userMessage(err, fallback) {
  const code = String(err?.code || '').toLowerCase();
  const text = String(err?.message || '');
  if (/already voted/i.test(text) || /already-exists/i.test(code)) return 'You have already voted in this poll.';
  if (/poll.*closed|poll.*ended/i.test(text)) return 'This poll has closed.';
  if (/option not found|no poll/i.test(text)) return 'This poll option is no longer available.';
  if (/question is closed/i.test(text)) return 'This question is closed for new answers.';
  if (/answer cannot be empty/i.test(text)) return 'Please write an answer before posting.';
  if (/post has no question/i.test(text)) return 'This post cannot accept Q&A answers.';
  if (/post not found/i.test(text) || /^not-found$/i.test(code)) return 'This post is no longer available.';
  if (/answer not found/i.test(text)) return 'That answer is no longer available.';
  if (/insufficient/i.test(text) || /insufficient/i.test(code)) return 'Not enough coins.';
  if (/blocked/i.test(text)) return 'Follow unavailable for this account.';
  if (/permission-denied|unauthenticated/i.test(code) || /permission|unauthori[sz]ed|only the question author|only edit your own/i.test(text)) {
    return 'You do not have permission to do that.';
  }
  if (/rate|too-many|resource-exhausted/i.test(code + text)) return 'You are doing that too quickly. Please wait a moment.';
  if (/unavailable|network|offline|timeout|deadline|failed to fetch|load failed/i.test(code + text)) {
    return 'Connection problem. Please try again.';
  }
  if (/functions\/internal|functions\/not-found|^internal$/i.test(code) || /^internal\b/i.test(text.trim())) {
    return 'Service temporarily unavailable. Please try again.';
  }
  return fallback;
}

/** Calls a service method, failing loudly when it is missing (never a silent "success"). */
function callService(fn, ...args) {
  if (typeof fn !== 'function') throw new Error('service-unavailable');
  return fn(...args);
}

/** Only http(s) URLs and single-slash internal paths are trusted destinations. */
function safeLink(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) return { href: value, internal: true };
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return { href: url.href, internal: false };
  } catch (error) { logIgnored('src/screens/PostCard.jsx:382')(error); /* not a URL */ }
  return null;
}



/** Live reduced-motion preference (follows the OS setting for the lifetime of the card). */
function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event) => setReduced(event.matches);
    setReduced(query.matches);
    if (query.addEventListener) query.addEventListener('change', onChange);
    else query.addListener(onChange);
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', onChange);
      else query.removeListener(onChange);
    };
  }, []);
  return reduced;
}

// One scroll lock shared by every open sheet, so stacked overlays cannot restore the wrong value.
let scrollLockCount = 0;
let scrollLockPrevious = '';
function useBodyScrollLock() {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    if (scrollLockCount === 0) {
      scrollLockPrevious = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    scrollLockCount += 1;
    return () => {
      scrollLockCount -= 1;
      if (scrollLockCount === 0) document.body.style.overflow = scrollLockPrevious;
    };
  }, []);
}

/**
 * Dialog behaviour: initial focus, Escape to close, Tab trapping (optional) and focus
 * restoration to whatever opened the dialog.
 */
function useDialogA11y(panelRef, onClose, { trapTab = true } = {}) {
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const panel = panelRef.current;
    const opener = typeof document !== 'undefined' ? document.activeElement : null;
    const items = () => (panel ? Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => el.getAttribute('aria-hidden') !== 'true') : []);
    (items()[0] || panel)?.focus?.({ preventScroll: true });
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !trapTab || !panel) return;
      const list = items();
      if (!list.length) { event.preventDefault(); return; }
      const first = list[0];
      const last = list[list.length - 1];
      if (!panel.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (opener && document.contains(opener)) opener.focus?.({ preventScroll: true });
    };
  }, [panelRef, trapTab]);
}

/* ── 3. Offline queue ──────────────────────────────────────────────────── */
// The canonical `syncEngine`/`OfflineQueue` singleton owns persistence and replay; PostCard only enqueues.
async function addToOfflineQueue(action, data) {
  const typeByAction = {
    like: 'post.like',
    unlike: 'post.unlike',
    save: 'post.save',
    unsave: 'post.unsave',
    reaction: 'post.reaction',
    removeReaction: 'post.removeReaction',
  };
  const type = typeByAction[action];
  if (!type) return;
  await enqueueAction({
    type,
    payload: { postId: data.postId, userId: data.userId, reaction: data.reaction },
    priority: 'high',
    ownerUid: data.userId || null,
  });
}

/* ── 4. Error boundary ─────────────────────────────────────────────────── */
class PostErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { hasError: false, error: null }; }
  static getDerivedStateFromError(error) { return { hasError: true, error }; }
  componentDidCatch(error, errorInfo) {
    if (process.env.NODE_ENV === 'development') {
      __log.error('PostCard crashed:', error, errorInfo);
    } else {
      __log.warn('PostCard error:', error?.name || 'error');
    }
  }
  handleRetry = () => { this.setState({ hasError: false, error: null }); this.props.onRetry?.(); };
  render() {
    if (this.state.hasError) {
      return (
        <div className="pc-error" data-pc-theme={this.props.theme || 'dark'} role="alert">
          <AlertTriangle aria-hidden="true" />
          <p>
            {process.env.NODE_ENV === 'development'
              ? this.state.error?.message || 'Could not load post'
              : 'This post could not be shown.'}
          </p>
          <button type="button" onClick={this.handleRetry}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ── 5. Share sheet ────────────────────────────────────────────────────── */
const MAX_DOWNLOADS = 10;
const EXTENSION_BY_TYPE = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

const CardShareSheet = React.memo(({ url, content, onClose, onShared, onShareRollback, theme, postId, postData, isCreator, hasMedia, navigate, currentUser, allowRepost = true, allowDownload = true, allowStory = false, allowPromote = false }) => {
  const sheetRef = useRef(null);
  const busyRef = useRef(false);
  const sharedOnceRef = useRef(false);
  const [busy, setBusy] = useState(false);
  useBodyScrollLock();
  useDialogA11y(sheetRef, onClose);

  // One async action at a time: repeated taps cannot start duplicate reposts, downloads, stories or promotions.
  const runExclusive = useCallback(async (task) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await task(); } finally { busyRef.current = false; setBusy(false); }
  }, []);

  const recordShare = useCallback(async (channel = 'share') => {
    if (!postId || !currentUser?.uid || sharedOnceRef.current) return;
    if (firestoreService.hasUserSharedPost?.(postId, currentUser.uid)) {
      sharedOnceRef.current = true;
      return;
    }
    sharedOnceRef.current = true;
    onShared?.(channel);
    if (typeof firestoreService.sharePost === 'function') {
      try {
        const res = await firestoreService.sharePost(postId, currentUser.uid, { channel });
        if (res?.counted === false) {
          onShareRollback?.();
        }
      } catch {
        sharedOnceRef.current = false;
        onShareRollback?.();
        __log.warn('[PostCard] share persistence skipped');
      }
    }
  }, [postId, currentUser?.uid, onShared, onShareRollback]);

  const copyLink = useCallback(async () => {
    try {
      await copyToClipboard(url);
      void recordShare('copy');
      toast.success('Link copied');
      onClose();
    } catch (err) {
      __log.warn('[PostCard] copy link failed', { error: err?.message });
      toast.error('Copying is not available here');
    }
  }, [url, recordShare, onClose]);

  const shareNative = useCallback(async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: content, url });
        void recordShare('native');
        toast.success('Post shared');
        onClose();
        return;
      } catch (err) {
        if (err?.name === 'AbortError') { onClose(); return; }
      }
    }
    await copyLink();
  }, [content, url, recordShare, copyLink, onClose]);

  const copyForInstagram = useCallback(async () => {
    try {
      await copyToClipboard(url);
      void recordShare('instagram');
      toast.success('Link copied. Paste it in Instagram.');
      onClose();
    } catch (err) {
      __log.warn('[PostCard] instagram copy failed', { error: err?.message });
      toast.error('Copying is not available here');
    }
  }, [url, recordShare, onClose]);

  const repost = useCallback(() => runExclusive(async () => {
    if (!postId) return;
    if (!currentUser?.uid) { toast.error('Sign in to repost'); return; }
    try {
      const res = await callService(firestoreService.repostPost, postId, currentUser.uid);
      if (res?.alreadyReposted) toast.info('You already reposted this');
      else {
        // repostPost already increments the server share counter; only bump UI once if not yet counted.
        if (!sharedOnceRef.current) {
          sharedOnceRef.current = true;
          onShared?.('repost');
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
            detail: { type: 'shared', postId, viewerId: currentUser.uid, counted: true, channel: 'repost' },
          }));
        }
        toast.success('Reposted to your profile');
      }
    } catch (err) {
      toast.error(userMessage(err, 'Could not repost'));
    }
    onClose();
  }), [postId, currentUser?.uid, onShared, onClose, runExclusive]);

  const quotePost = useCallback(() => {
    if (!postId || typeof navigate !== 'function') return;
    void recordShare('quote');
    const snippet = (postData?.content || postData?.title || '').slice(0, 180);
    const params = new URLSearchParams();
    if (snippet) params.set('quote', snippet);
    navigate(`/create-post?${params.toString()}`);
    onClose();
  }, [postId, postData, navigate, recordShare, onClose]);

  const sendToFriends = useCallback(() => {
    if (!postId || typeof navigate !== 'function') return;
    void recordShare('direct');
    navigate(`/messages/new?sharePost=${encodeURIComponent(postId)}`);
    onClose();
  }, [postId, navigate, recordShare, onClose]);

  const downloadMedia = useCallback(() => runExclusive(async () => {
    const items = (Array.isArray(postData?.media) ? postData.media : []).map((m) => ({ m, link: safeLink(m?.url) })).filter((x) => x.link);
    if (!items.length) { toast.info('No media to download'); onClose(); return; }
    triggerHaptic('light');
    let done = 0;
    let failed = 0;
    for (const [index, { m, link }] of items.slice(0, MAX_DOWNLOADS).entries()) {
      try {
        const fromUrl = (link.href.split('?')[0].match(/\.([a-z0-9]{2,4})$/i) || [])[1];
        const ext = fromUrl ? fromUrl.toLowerCase() : (m?.type === 'video' ? 'mp4' : 'jpg');
        await downloadMediaFile(link.href, `arvdoul_${postId}_${index + 1}.${ext}`);
        done += 1;
      } catch (err) {
        failed += 1;
        if (items.length === 1) toast.error(err?.message || 'Download failed. The media may not allow saving.');
      }
    }
    if (done && !failed) toast.success('Download started');
    else if (done) toast.warning(`${done} downloaded, ${failed} could not be saved`);
    else toast.error('Download failed. The media may not allow saving.');
    onClose();
  }), [postData, postId, onClose, runExclusive]);

  // Only public posts can be re-shared to a story, so a story can never widen the original audience.
  const addToStory = useCallback(() => runExclusive(async () => {
    if (!currentUser?.uid) { toast.error('Sign in to add to your story'); onClose(); return; }
    const link = safeLink(postData?.media?.find((m) => m?.type === 'image')?.url);
    if (!link) { toast.error('This post has no image to add to a story'); onClose(); return; }
    try {
      const response = await fetch(link.href);
      if (!response.ok) throw new Error('http');
      const blob = await response.blob();
      const file = new File([blob], `story_${postId}.${EXTENSION_BY_TYPE[blob.type] || 'jpg'}`, { type: blob.type || 'image/jpeg' });
      const { getStoryService } = await import('../services/storyService.js');
      const res = await getStoryService().createStory({
        type: 'image',
        content: (postData?.content || '').slice(0, 100),
        mediaFile: file,
        backgroundColor: '#000000',
        textColor: '#FFFFFF',
        visibility: 'public',
      });
      if (res?.success) {
        toast.success('Added to your story');
        if (typeof navigate === 'function') navigate('/stories');
      } else if (res?.queued) {
        toast.info('Offline: your story will publish when you reconnect.');
      } else {
        toast.error('Could not add to your story');
      }
    } catch {
      toast.error('Could not add to your story');
    }
    onClose();
  }), [postData, postId, currentUser?.uid, navigate, onClose, runExclusive]);

  // The server owns the daily rate and the balance check; the client never guesses a price.
  const promotePost = useCallback(() => runExclusive(async () => {
    if (!currentUser?.uid || !postId) { toast.error('Sign in to promote this post'); onClose(); return; }
    try {
      const [{ boostPost }, { default: postService }] = await Promise.all([
        import('../services/monetizationService.js'),
        import('../services/postService.js'),
      ]);
      const post = await postService.getPost(postId, { viewerId: currentUser?.uid || null });
      const expiresAt = post?.boostData?.boostExpiresAt;
      const boostActive = post?.boostData?.isBoosted === true && (typeof expiresAt !== 'number' || expiresAt > Date.now());
      if (boostActive) { toast.info('This post is already promoted'); onClose(); return; }
      const days = 7;
      await boostPost(currentUser.uid, postId, days);
      toast.success(`Post promoted for ${days} days`);
    } catch (err) {
      const message = userMessage(err, 'Promotion failed');
      toast.error(message);
      if (/Not enough coins/.test(message) && typeof navigate === 'function') navigate('/coins');
    }
    onClose();
  }), [currentUser?.uid, postId, navigate, onClose, runExclusive]);

  const encodedUrl = encodeURIComponent(url);
  const encodedText = encodeURIComponent(content);
  const external = [
    { key: 'whatsapp', label: 'WhatsApp', Icon: FaWhatsapp, href: `https://wa.me/?text=${encodeURIComponent(`${content} ${url}`)}` },
    { key: 'telegram', label: 'Telegram', Icon: FaTelegram, href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}` },
    { key: 'x', label: 'X', Icon: FaTwitter, href: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}` },
    { key: 'facebook', label: 'Facebook', Icon: FaFacebook, href: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}` },
  ];

  return createPortal(
    <motion.div
      data-pc-theme={theme}
      className="pc-overlay"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget && !busyRef.current) onClose(); }}
    >
      <motion.div
        ref={sheetRef}
        className="pc-sheet"
        initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }}
        transition={{ type: 'spring', damping: 28, stiffness: 320 }}
        onClick={(e) => e.stopPropagation()}
        tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="pc-share-title" aria-busy={busy || undefined}
      >
        <div className="pc-grab" aria-hidden="true" />
        <div className="pc-sheet-head">
          <h2 id="pc-share-title">Share</h2>
          <button type="button" className="pc-icon-btn" onClick={onClose} aria-label="Close share options"><X aria-hidden="true" /></button>
        </div>

        <div className="pc-share-grid" role="group" aria-label="Share destinations">
          <button type="button" className="pc-share-item" onClick={shareNative}><i><Share2 aria-hidden="true" /></i><span>Share</span></button>
          <button type="button" className="pc-share-item" onClick={copyLink}><i><Copy aria-hidden="true" /></i><span>Copy link</span></button>
          {external.map(({ key, label, Icon, href }) => (
            <a
              key={key}
              className="pc-share-item"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => { recordShare(key); toast.success(`Shared to ${label}`); onClose(); }}
            >
              <i><Icon aria-hidden="true" /></i><span>{label}</span><span className="pc-sr"> (opens in a new tab)</span>
            </a>
          ))}
          <button type="button" className="pc-share-item" onClick={copyForInstagram}><i><FaInstagram aria-hidden="true" /></i><span>Instagram</span></button>
          {allowRepost && (
            <button type="button" className="pc-share-item" onClick={repost} aria-disabled={busy || undefined} disabled={busy}><i><RefreshCw aria-hidden="true" /></i><span>Repost</span></button>
          )}
        </div>

        <div className="pc-list">
          {allowRepost && (
            <button type="button" className="pc-list-item" onClick={quotePost}><Quote aria-hidden="true" /><span>Quote post</span></button>
          )}
          <button type="button" className="pc-list-item" onClick={sendToFriends}><Send aria-hidden="true" /><span>Send to friends</span></button>
          {hasMedia && allowDownload && (
            <button type="button" className="pc-list-item" onClick={downloadMedia} disabled={busy}><Download aria-hidden="true" /><span>Download media</span></button>
          )}
          {allowStory && (
            <button type="button" className="pc-list-item" onClick={addToStory} disabled={busy}><PlusCircle aria-hidden="true" /><span>Add to Vibe</span></button>
          )}
          {isCreator && allowPromote && (
            <button type="button" className="pc-list-item" onClick={promotePost} disabled={busy}><TrendingUp aria-hidden="true" /><span>Promote post</span></button>
          )}
        </div>
      </motion.div>
    </motion.div>,
    document.body
  );
});

/* ── 6. Reaction picker ────────────────────────────────────────────────── */
const REACTIONS = [
  { emoji: '❤️', label: 'Love' }, { emoji: '🔥', label: 'Fire' }, { emoji: '😂', label: 'Haha' },
  { emoji: '😮', label: 'Wow' }, { emoji: '👏', label: 'Clap' }, { emoji: '🎉', label: 'Celebrate' },
  { emoji: '😢', label: 'Sad' }, { emoji: '😡', label: 'Angry' },
];
const REACTION_LABEL_BY_EMOJI = Object.fromEntries(REACTIONS.map((r) => [r.emoji, r.label]));
const sanitizePostCardReaction = (value) => (!value || value === '👍' ? null : value);

const CardReactionsPicker = React.memo(({ onSelect, onClose, theme, targetRect, currentReaction }) => {
  const pickerRef = useRef(null);
  useDialogA11y(pickerRef, onClose, { trapTab: false });

  const style = useMemo(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 360;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 640;
    const width = Math.min(300, vw - 24);
    const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
    if (!targetRect) return { top: clamp(vh / 2 - 90, 12, vh - 200), left: (vw - width) / 2 };
    return {
      top: clamp(targetRect.top - 150, 12, vh - 200),
      left: clamp(targetRect.left + targetRect.width / 2 - width / 2, 12, vw - width - 12),
    };
  }, [targetRect]);

  // Roving focus: arrows move within the 4-column grid, Home/End jump to the ends.
  const onKeyDown = (event) => {
    const items = Array.from(pickerRef.current?.querySelectorAll('[role="menuitemradio"]') || []);
    const index = items.indexOf(document.activeElement);
    let next = null;
    if (event.key === 'ArrowRight') next = items[(index + 1) % items.length];
    else if (event.key === 'ArrowLeft') next = items[(index - 1 + items.length) % items.length];
    else if (event.key === 'ArrowDown') next = items[Math.min(index + 4, items.length - 1)];
    else if (event.key === 'ArrowUp') next = items[Math.max(index - 4, 0)];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items[items.length - 1];
    if (next) { event.preventDefault(); next.focus(); }
  };

  return createPortal(
    <motion.div
      data-pc-theme={theme}
      className="pc-overlay pc-overlay-clear"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        ref={pickerRef}
        className="pc-reactions"
        style={style}
        initial={{ scale: 0.94, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.94, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 300, damping: 25 }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        role="menu"
        aria-label="Reactions"
      >
        {REACTIONS.map((r) => (
          <button
            type="button"
            key={r.emoji}
            className="pc-reaction"
            role="menuitemradio"
            aria-checked={currentReaction === r.emoji}
            aria-label={r.label}
            onClick={() => { onSelect(r); onClose(); }}
          >
            <span aria-hidden="true">{r.emoji}</span>
            <small>{r.label}</small>
          </button>
        ))}
      </motion.div>
    </motion.div>,
    document.body
  );
});

/* ── 7. Double-tap heart (flat, no glow) ───────────────────────────────── */
const DoubleTapHeart = React.memo(({ position, onFinish, prefersReducedMotion }) => {
  useEffect(() => {
    if (prefersReducedMotion) { onFinish?.(); return undefined; }
    const timer = setTimeout(() => onFinish?.(), 600);
    return () => clearTimeout(timer);
  }, [onFinish, prefersReducedMotion]);
  if (prefersReducedMotion) return null;
  return (
    <motion.div
      className="pc-heart"
      style={{ left: position.x - 32, top: position.y - 32 }}
      initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1.5, opacity: [0, 1, 0] }} transition={{ duration: 0.6 }}
      aria-hidden="true"
    >
      <FaHeart />
    </motion.div>
  );
});

/* ── 8. Inline comment preview ─────────────────────────────────────────── */
// The block list is cached per account for a short time and bounded in size. A failed lookup is NOT
// treated as "nobody is blocked": the preview stays hidden until the list can be verified.
const SHARED_BLOCKED_IDS_TTL_MS = 15000;
const SHARED_BLOCKED_IDS_MAX = 8;
const sharedBlockedIdsCache = new Map();
if (typeof window !== 'undefined') {
  window.addEventListener('arvdoul:auth_changed', () => sharedBlockedIdsCache.clear());
}
function getSharedBlockedUserIds(uid) {
  if (!uid) return Promise.resolve(new Set());
  const now = Date.now();
  const entry = sharedBlockedIdsCache.get(uid);
  if (entry?.ids && now - entry.ts < SHARED_BLOCKED_IDS_TTL_MS) return Promise.resolve(entry.ids);
  if (entry?.promise) return entry.promise;
  const promise = Promise.resolve()
    .then(() => userService.getBlockedUserIds(uid))
    .then((res) => {
      const list = res instanceof Set ? res : (Array.isArray(res) ? res : (res?.ids || []));
      const ids = list instanceof Set ? list : new Set(list);
      sharedBlockedIdsCache.delete(uid);
      sharedBlockedIdsCache.set(uid, { ids, ts: Date.now(), promise: null });
      while (sharedBlockedIdsCache.size > SHARED_BLOCKED_IDS_MAX) {
        sharedBlockedIdsCache.delete(sharedBlockedIdsCache.keys().next().value);
      }
      return ids;
    })
    .catch(() => {
      sharedBlockedIdsCache.delete(uid);
      return null; // unknown: callers must fail closed
    });
  sharedBlockedIdsCache.set(uid, { ids: entry?.ids || null, ts: entry?.ts || 0, promise });
  return promise;
}

const InlineComments = React.memo(({ postId, totalComments, onViewAll, isVisible, currentUser }) => {
  const uid = currentUser?.uid || null;
  const [preview, setPreview] = useState([]);
  const [blockedUserIds, setBlockedUserIds] = useState(uid ? undefined : new Set()); // undefined = loading, null = unverifiable
  useEffect(() => {
    if (!uid) { setBlockedUserIds(new Set()); return undefined; }
    let cancelled = false;
    setBlockedUserIds(undefined);
    getSharedBlockedUserIds(uid).then((ids) => { if (!cancelled) setBlockedUserIds(ids); });
    return () => { cancelled = true; };
  }, [uid]);

  useEffect(() => {
    if (!isVisible || totalComments === 0 || !blockedUserIds) return undefined;
    const controller = new AbortController();
    setPreview([]);
    loadCommentService()
      .then((commentSvc) => commentSvc.getCommentsByTarget('post', postId, { limit: 2, parentId: null }, { signal: controller.signal }))
      .then((res) => { if (!controller.signal.aborted && res?.success && Array.isArray(res.comments)) setPreview(res.comments); })
      .catch(() => { __log.warn('Comment preview read failed'); });
    return () => controller.abort();
  }, [postId, isVisible, totalComments, blockedUserIds]);

  // A block is mutual: never preview a commenter the viewer blocked or who blocked them.
  const visiblePreview = useMemo(
    () => (blockedUserIds ? preview.filter((c) => !blockedUserIds.has(c.userId || c.user?.id)) : []),
    [preview, blockedUserIds]
  );
  if (!visiblePreview.length) return null;
  return (
    <div className="pc-comments">
      <button type="button" onClick={onViewAll} className="pc-comments-all">
        {typeof totalComments === 'number' ? `View all ${totalComments} comments` : 'View all comments'}
      </button>
      {visiblePreview.map((comment) => (
        <div key={comment.id} className="pc-comment">
          <LazyImage src={comment.userAvatar || '/assets/default-profile.png'} alt="" />
          <p>
            <strong>{comment.userName}</strong>
            <RichText text={comment.content} stopPropagation />
          </p>
        </div>
      ))}
    </div>
  );
});

/* ── 9. Engagement reducer ─────────────────────────────────────────────── */
// Rollbacks restore only the fields their own action changed, so a failed like can never undo a
// save, follow or newer count that arrived while the write was in flight.
const engagementReducer = (state, action) => {
  switch (action.type) {
    case 'SET_LIKED':
      return {
        ...state,
        liked: action.payload,
        reaction: null,
        likeCount: action.payload
          ? (state.likeCount == null ? 1 : state.likeCount + 1)
          : (state.likeCount == null ? null : Math.max(0, state.likeCount - 1)),
      };
    case 'SET_REACTION': {
      const normalized = sanitizePostCardReaction(action.payload);
      const newLiked = !!normalized;
      const delta = newLiked && !state.liked ? 1 : (!newLiked && state.liked ? -1 : 0);
      return {
        ...state,
        reaction: normalized,
        liked: newLiked,
        likeCount:
          delta > 0
            ? (state.likeCount == null ? 1 : state.likeCount + delta)
            : delta < 0
              ? (state.likeCount == null ? null : Math.max(0, state.likeCount + delta))
              : state.likeCount,
      };
    }
    case 'ROLLBACK_LIKE':
    case 'ROLLBACK_REACTION':
      return { ...state, liked: action.payload.liked, reaction: sanitizePostCardReaction(action.payload.reaction), likeCount: action.payload.likeCount };
    case 'HYDRATE_VIEWER_STATE': {
      const liked = Boolean(action.payload?.liked);
      const incoming = sanitizePostCardReaction(action.payload?.reaction);
      const reaction = incoming ?? (liked ? sanitizePostCardReaction(state.reaction) : null);
      return { ...state, liked, reaction, saved: Boolean(action.payload?.saved) };
    }
    case 'SET_SAVED':
      return {
        ...state,
        saved: action.payload,
        saveCount: action.payload
          ? (state.saveCount == null ? 1 : state.saveCount + 1)
          : (state.saveCount == null ? null : Math.max(0, state.saveCount - 1)),
      };
    case 'ROLLBACK_SAVE':
      return { ...state, saved: action.payload.saved, saveCount: action.payload.saveCount };
    case 'SET_FOLLOW_STATE':
      return { ...state, followState: action.payload };
    case 'UPDATE_STATS':
      return {
        ...state,
        likeCount: action.payload.likes ?? state.likeCount,
        commentCount: action.payload.comments ?? state.commentCount,
        shareCount: action.payload.shares ?? state.shareCount,
        saveCount: action.payload.saves ?? state.saveCount,
        giftCount: action.payload.gifts ?? state.giftCount,
      };
    default:
      return state;
  }
};

/* ── 10. Post card ─────────────────────────────────────────────────────── */
const LIKE_DEBOUNCE_MS = 0;
const LONG_PRESS_MS = 400;
const DOUBLE_TAP_MS = 300;

const plural = (count, one, many) => `${formatCount(count)} ${count === 1 ? one : many}`;

function extractNormalizedPostStats(post) {
  if (!post || typeof post !== 'object') return {};
  const raw = post.stats && typeof post.stats === 'object' ? post.stats : {};
  const pickFinite = (...candidates) => {
    for (const v of candidates) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    }
    return undefined;
  };
  const out = {};
  const likes = pickFinite(raw.likes, post.likesCount, post.likes);
  const comments = pickFinite(raw.comments, post.commentsCount, post.comments);
  const shares = pickFinite(raw.shares, post.sharesCount, post.shares);
  const saves = pickFinite(raw.saves, post.savesCount, post.saves);
  const gifts = pickFinite(raw.gifts, post.giftsCount, post.gifts);
  const giftValue = pickFinite(raw.giftValue, post.giftValue);
  const views = pickFinite(raw.views, post.viewsCount, post.views);
  if (likes !== undefined) out.likes = likes;
  if (comments !== undefined) out.comments = comments;
  if (shares !== undefined) out.shares = shares;
  if (saves !== undefined) out.saves = saves;
  if (gifts !== undefined) out.gifts = gifts;
  if (giftValue !== undefined) out.giftValue = giftValue;
  if (views !== undefined) out.views = views;
  return out;
}

function PostCardContent({
  post,
  currentUser,
  onOpenComments,
  onOpenOptions,
  navigate,
  _onRetry,
  isVisible = true,
  authorStanding = null,
  viewerState = null,
  initialFollowState = null,
  initialIsFollower = null,
  vibeRing = null,
  deferViewerHydration = false,
  enableRealtimeStats = false,
}) {
  const locale = useLocaleVersion();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { userProfile: authUserProfile } = useAuth();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const theme = isDark ? 'dark' : 'light';
  const tokens = useMemo(() => getDesignTokens(theme), [theme]);
  const osReducedMotion = usePrefersReducedMotion();
  const { motionEnabled, isLiteMode } = useAdaptiveMaterial();
  const prefersReducedMotion = Boolean(osReducedMotion || !motionEnabled);
  const uid = currentUser?.uid || currentUser?.id || null;
  const postId = post.id;
  const go = useCallback((path) => { if (typeof navigate === 'function') navigate(path); }, [navigate]);
  const handleInlineViewAllComments = useCallback(() => {
    onOpenComments?.(post);
  }, [onOpenComments, post]);

  // Post-surface interaction telemetry sink for the sub-cards (stable module-level function).
  const handleAnalytics = trackAnalyticsEvent;

  // Sponsored detection. A null / empty campaign id never marks an ordinary post as sponsored.
  const isAd = post.type === 'ad' || post.isAd === true;
  const activeCampaignId = post.campaignId || post.adCampaignId || null;
  const commercialDisclosure = post.commercialDisclosure || null;
  const disclosureType = commercialDisclosure?.type || commercialDisclosure?.disclosureType || 'none';
  const brandPartnerName = post.partnership?.brandPartnerName || commercialDisclosure?.brandPartnerName || '';
  const hasCommercialDisclosure = Boolean(disclosureType && disclosureType !== 'none');
  const commercialLink = safeLink(commercialDisclosure?.affiliateUrl || commercialDisclosure?.ctaUrl || '');
  const commercialCtaLabel = commercialDisclosure?.ctaLabel || 'Learn More';
  const isAdOnly = isAd && !hasCommercialDisclosure && !post.sourcePostId && post.isSponsored !== true;
  const isSponsored = !isAdOnly && (post.isSponsored === true || Boolean(post.adCampaignId) || hasCommercialDisclosure);

  const mountedRef = useRef(true);
  const [adDetails, setAdDetails] = useState(null);
  useEffect(() => {
    if (!(isSponsored && post.adCampaignId && !post.campaignId)) return undefined;
    let cancelled = false;
    loadMonetizationService()
      .then((monetizationService) => {
        if (typeof monetizationService.getAd !== 'function') return null;
        return monetizationService.getAd('feed', uid, { adId: post.adCampaignId });
      })
      .then((ad) => { if (!cancelled) setAdDetails(ad || null); })
      .catch(() => { __log.warn('Sponsored post ad detail read failed'); });
    return () => { cancelled = true; };
  }, [isSponsored, post.adCampaignId, post.campaignId, uid]);

  // Impressions: once per mounted card; a failed write re-arms the flag so a later visibility change can retry.
  const adImpressionRecordedRef = useRef(false);
  useEffect(() => {
    if (!isVisible || (!isAd && !post.adCampaignId) || !activeCampaignId || !uid || adImpressionRecordedRef.current) return;
    adImpressionRecordedRef.current = true;
    loadAdvertisingService()
      .then((advertisingService) =>
        callService(advertisingService.recordAdDeliveryEvent, {
          campaignId: activeCampaignId,
          eventType: 'impression',
          placement: post._adPlacement || 'home',
        })
      )
      .catch(() => {
        adImpressionRecordedRef.current = false;
        __log.warn('Ad impression delivery recording failed');
      });
  }, [isVisible, isAd, post.adCampaignId, post._adPlacement, activeCampaignId, uid]);

  // Author standing (verified / creator / premium) comes from the feed; a caller without it renders no badge.
  const isVerified = Boolean(authorStanding?.isVerified);
  const isCreator = Boolean(authorStanding?.isCreator);
  const isPremium = Boolean(authorStanding?.isPremium);
  const hasMedia = !!(post.media && post.media.length > 0);

  const isInitiallyLiked = useMemo(() => Boolean(uid && readLocalLikes(uid)[postId]), [postId, uid]);
  const initialLocalReaction = useMemo(() => {
    if (!uid || !postId || typeof window === 'undefined') return null;
    try {
      return sanitizePostCardReaction(window.localStorage.getItem(`arvdoul_reaction_${uid}_${postId}`));
    } catch { return null; }
  }, [postId, uid]);

  const normalizedPropStats = useMemo(
    () => extractNormalizedPostStats(post),
    [post]
  );

  const initialSeededStats = useMemo(() => {
    const base = { id: postId, stats: { ...normalizedPropStats } };
    if (typeof countersManager?.hydrateFromCache === 'function') {
      countersManager.hydrateFromCache({
        items: [base],
        collection: 'posts',
        fields: ['likes', 'comments', 'shares', 'saves', 'gifts', 'giftValue', 'views'],
        scope: 'stats',
      });
    }
    if (Object.keys(normalizedPropStats).length > 0 && typeof countersManager?.seedCachedCounts === 'function') {
      countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: normalizedPropStats });
    }
    return base.stats || {};
  }, [postId, normalizedPropStats]);

  const [engagement, dispatch] = useReducer(engagementReducer, {
    liked: Boolean(viewerState?.liked || isInitiallyLiked),
    reaction: initialLocalReaction,
    saved: Boolean(viewerState?.saved),
    followState: initialFollowState || 'none',
    likeCount: initialSeededStats.likes ?? null,
    commentCount: initialSeededStats.comments ?? null,
    shareCount: initialSeededStats.shares ?? null,
    saveCount: initialSeededStats.saves ?? null,
    giftCount: initialSeededStats.gifts ?? null,
  });
  const engagementRef = useRef(engagement);
  useEffect(() => { engagementRef.current = engagement; }, [engagement]);

  // A shard snapshot or parent re-render can arrive after an optimistic mutation
  // and still carry the pre-write count. Remember recently committed counts for
  // engagement counters so stale snapshots cannot roll the UI backwards.
  const STATS_GUARD_WINDOW_MS = 30000;
  const lastCommittedLikeRef = useRef(null);
  const lastCommittedCommentRef = useRef(null);
  const lastCommittedShareRef = useRef(null);
  const lastCommittedSaveRef = useRef(null);
  const lastCommittedGiftRef = useRef(null);
  const recentViewerActionRef = useRef({
    likedAt: 0,
    liked: null,
    savedAt: 0,
    saved: null,
    reactionAt: 0,
    reaction: null,
  });

  const dispatchGuardedStats = useCallback((stats) => {
    if (!stats || typeof stats !== 'object') return;
    const payload = { ...stats };
    const now = Date.now();
    const guard = (ref, key) => {
      const committed = ref.current;
      if (!committed || now - committed.at > STATS_GUARD_WINDOW_MS) return;
      if (!Number.isFinite(payload[key])) return;
      if (committed.mode === 'max') {
        if (payload[key] > committed.count) delete payload[key];
      } else if (payload[key] < committed.count) {
        delete payload[key];
      }
    };
    guard(lastCommittedLikeRef, 'likes');
    guard(lastCommittedCommentRef, 'comments');
    guard(lastCommittedShareRef, 'shares');
    guard(lastCommittedSaveRef, 'saves');
    guard(lastCommittedGiftRef, 'gifts');
    if (Object.keys(payload).length > 0) dispatch({ type: 'UPDATE_STATS', payload });
  }, []);

  useEffect(() => {
    if (dirtyLikeRef.current && typeof engagement.likeCount === 'number') {
      lastCommittedLikeRef.current = {
        count: engagement.likeCount,
        mode: desiredLikedRef.current ? 'min' : 'max',
        at: Date.now(),
      };
    }
    if (typeof engagement.commentCount === 'number') {
      const existingComment = lastCommittedCommentRef.current;
      if (!existingComment || Date.now() - existingComment.at > STATS_GUARD_WINDOW_MS) {
        lastCommittedCommentRef.current = { count: engagement.commentCount, mode: 'min', at: Date.now() };
      }
    }
  }, [engagement.likeCount, engagement.commentCount]);

  const targetAuthorId = post.authorId || post.userId || post.author?.id || post.creatorId || null;
  const isAuthor = Boolean(uid && targetAuthorId && uid === targetAuthorId);

  // Write-pipeline refs
  const dirtyLikeRef = useRef(false);
  const desiredLikedRef = useRef(engagement.liked);
  const pendingLikeBaselineRef = useRef(null);
  const pendingLikeCommitRef = useRef(null);
  const likeInFlightRef = useRef(false);
  const debounceLikeRef = useRef(null);
  const lastLikeAtRef = useRef(0);
  const dirtyReactionRef = useRef(false);
  const desiredReactionRef = useRef(engagement.reaction);
  const pendingReactionBaselineRef = useRef(null);
  const pendingReactionCommitRef = useRef(null);
  const reactionInFlightRef = useRef(false);
  const debounceReactionRef = useRef(null);
  const saveBusyRef = useRef(false);
  const followBusyRef = useRef(false);
  const followDirtyRef = useRef(false);
  const recentFollowActionRef = useRef({ at: 0, state: null });
  const [followBusy, setFollowBusy] = useState(false);
  const pollBusyRef = useRef(false);
  const eventBusyRef = useRef(false);
  const giftBusyRef = useRef(false);

  const isFollowerRef = useRef(
    typeof initialIsFollower === 'boolean' ? initialIsFollower : initialFollowState === 'follow_back'
  );
  // Follow state: parent-batched value wins; otherwise one lookup per card; the event bus keeps cards in sync.
  useEffect(() => {
    const recentFollow = recentFollowActionRef.current;
    const guardFollow = followDirtyRef.current || followBusyRef.current || (Date.now() - recentFollow.at < STATS_GUARD_WINDOW_MS);
    if (initialFollowState) {
      if (typeof initialIsFollower === 'boolean') {
        isFollowerRef.current = initialIsFollower;
      } else if (initialFollowState === 'follow_back') {
        isFollowerRef.current = true;
      } else if (initialFollowState === 'none' && !guardFollow) {
        isFollowerRef.current = false;
      }
      if (!guardFollow || recentFollow.state === initialFollowState) {
        dispatch({ type: 'SET_FOLLOW_STATE', payload: initialFollowState });
      }
      return undefined;
    }
    if (guardFollow) return undefined;
    if (deferViewerHydration) return undefined;
    if (!uid || !targetAuthorId || uid === targetAuthorId) return undefined;
    let cancelled = false;
    Promise.resolve()
      .then(() => userService.getFollowStatus(uid, targetAuthorId, { includeReverse: true }))
      .then((res) => {
        if (cancelled) return;
        const stillGuarded = followDirtyRef.current || followBusyRef.current || (Date.now() - recentFollowActionRef.current.at < STATS_GUARD_WINDOW_MS);
        if (stillGuarded) return;
        if (typeof res?.isFollower === 'boolean') isFollowerRef.current = res.isFollower;
        if (res?.isFollowing) dispatch({ type: 'SET_FOLLOW_STATE', payload: 'following' });
        else if (res?.requestStatus === 'pending') dispatch({ type: 'SET_FOLLOW_STATE', payload: 'requested' });
        else dispatch({ type: 'SET_FOLLOW_STATE', payload: res?.isFollower ? 'follow_back' : 'none' });
      })
      .catch(() => { /* a failed lookup leaves the card at its initial state */ });
    return () => { cancelled = true; };
  }, [initialFollowState, initialIsFollower, deferViewerHydration, uid, targetAuthorId]);

  useEffect(() => {
    if (!targetAuthorId) return undefined;
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail || detail.targetUserId !== targetAuthorId || !detail.followState) return;
      if (detail.actorUserId && uid && detail.actorUserId !== uid) return;
      if (typeof detail.isFollower === 'boolean') {
        isFollowerRef.current = detail.isFollower;
      } else if (detail.followState === 'follow_back') {
        isFollowerRef.current = true;
      }
      if (followBusyRef.current) return;
      const effectiveState = (
        detail.followState === 'none' &&
        typeof detail.isFollower !== 'boolean' &&
        isFollowerRef.current
      ) ? 'follow_back' : detail.followState;
      recentFollowActionRef.current = { at: Date.now(), state: effectiveState };
      followDirtyRef.current = false;
      dispatch({ type: 'SET_FOLLOW_STATE', payload: effectiveState });
    };
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    return () => window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
  }, [targetAuthorId, uid]);

  useEffect(() => {
    if (Object.keys(normalizedPropStats).length === 0) return;
    if (typeof countersManager?.seedCachedCounts === 'function') {
      countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: normalizedPropStats });
    }
    dispatchGuardedStats({
      likes: normalizedPropStats.likes,
      comments: normalizedPropStats.comments,
      shares: normalizedPropStats.shares,
      saves: normalizedPropStats.saves,
      gifts: normalizedPropStats.gifts,
    });
  }, [postId, normalizedPropStats, dispatchGuardedStats]);

  // Viewer like / save / reaction hydration (batched by the feed, or one read per card).
  useEffect(() => {
    if (!uid || !postId) return undefined;
    const apply = (source) => {
      const now = Date.now();
      const recent = recentViewerActionRef.current;
      const keepRecentLike = dirtyLikeRef.current || (now - recent.likedAt < STATS_GUARD_WINDOW_MS);
      const keepRecentSave = saveBusyRef.current || (now - recent.savedAt < STATS_GUARD_WINDOW_MS);
      const keepRecentReaction = dirtyReactionRef.current || (now - recent.reactionAt < STATS_GUARD_WINDOW_MS);
      const nextLiked = keepRecentLike
        ? Boolean(engagementRef.current.liked)
        : Boolean(source.liked || readLocalLikes(uid)[postId]);
      const nextSaved = keepRecentSave
        ? Boolean(engagementRef.current.saved)
        : Boolean(source.saved);
      const nextReaction = keepRecentReaction
        ? sanitizePostCardReaction(engagementRef.current.reaction)
        : sanitizePostCardReaction(source.reaction ?? initialLocalReaction);
      dispatch({
        type: 'HYDRATE_VIEWER_STATE',
        payload: {
          liked: nextLiked,
          saved: nextSaved,
          reaction: nextReaction,
        },
      });
    };
    if (viewerState?.hydrated) { apply(viewerState); return undefined; }
    if (deferViewerHydration) return undefined;
    let cancelled = false;
    Promise.resolve()
      .then(() => callService(firestoreService.getPostViewerState, postId, uid))
      .then((state) => { if (!cancelled && state && state.resolved !== false) apply(state); })
      .catch(() => { /* viewer state stays at its local defaults */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the four fields above are the only viewerState reads
  }, [uid, postId, deferViewerHydration, viewerState?.hydrated, viewerState?.liked, viewerState?.saved, viewerState?.reaction, initialLocalReaction]);

  const [ui, setUi] = useState({
    showAnalytics: false,
    showShareSheet: false,
    showReactionsPicker: false,
    showHeartBurst: false,
    tapPosition: { x: 0, y: 0 },
    giftLoading: false,
    showGiftPicker: false,
    giftBalance: undefined, // undefined = loading, null = unavailable, number = known
  });
  const lastTapRef = useRef(0);
  const longPressTimer = useRef(null);
  const longPressFiredRef = useRef(false);
  const longPressOriginRef = useRef({ x: 0, y: 0 });
  const heartTimerRef = useRef(null);
  const likeButtonRef = useRef(null);
  const [reactionsTargetRect, setReactionsTargetRect] = useState(null);
  const [isHoldingLike, setIsHoldingLike] = useState(false);

  const canComment =
    post.enableComments !== false && post.commentsEnabled !== false && post.allowComments !== false &&
    post.engagementControls?.enableComments !== false && post.engagementControls?.commentMode !== 'off';
  const canReact = post.engagementControls?.enableReactions !== false;
  const canSave = post.engagementControls?.enableSaves !== false;
  const canShare = post.engagementControls?.enableShares !== false && post.allowSharing !== false;
  const canRepost = canShare && post.distributionSettings?.allowReposts !== false;
  const canDownload = isAuthor || (post.distributionSettings?.allowDownloads !== false && post.allowDownload !== false);
  const canGift = isCreator && !isAuthor && post.enableGifts !== false && post.engagementControls?.enableGifts !== false && post.creatorPrograms?.enableGiftsForPost !== false;
  // A story can only re-share a public post (it must never widen the original audience); promotion is the author's own action.
  const canStory = post.visibility === 'public';
  const canPromote = isAuthor && isCreator;

  const safetyMeta = post.safetyAccessibility || null;
  const isSensitivePost = Boolean(safetyMeta?.isSensitiveMedia);
  const [sensitiveRevealed, setSensitiveRevealed] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);

  // Gift picker: real ledger balance each time it opens. The client never decides affordability on its own.
  useEffect(() => {
    if (!ui.showGiftPicker || !uid) return undefined;
    let cancelled = false;
    setUi((prev) => ({ ...prev, giftBalance: undefined }));
    loadMonetizationService()
      .then((monetizationService) => callService(monetizationService.getBalance, uid))
      .then((bal) => { if (!cancelled) setUi((prev) => ({ ...prev, giftBalance: typeof bal === 'number' && Number.isFinite(bal) ? bal : null })); })
      .catch(() => { if (!cancelled) setUi((prev) => ({ ...prev, giftBalance: null })); });
    return () => { cancelled = true; };
  }, [ui.showGiftPicker, uid]);

  // Live stats listener only when explicitly enabled (e.g. PostDetails) while visible.
  const lastSyncedStatsRef = useRef({});
  useEffect(() => {
    if (!postId || !isVisible || !enableRealtimeStats || typeof firestoreService.subscribeToPostStats !== 'function') return undefined;
    let active = true;
    const unsub = firestoreService.subscribeToPostStats(postId, (stats) => {
      if (!active) return;
      dispatchGuardedStats(stats);
      if (stats && typeof stats === 'object') {
        countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats });
        const prev = lastSyncedStatsRef.current || {};
        let changed = false;
        for (const field of ['likes', 'comments', 'shares', 'saves', 'gifts', 'giftValue', 'views']) {
          if (typeof stats[field] === 'number' && Number.isFinite(stats[field]) && prev[field] !== stats[field]) {
            changed = true;
            break;
          }
        }
        if (changed) {
          lastSyncedStatsRef.current = { ...prev, ...stats };
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arvdoul:post_stats_synced', { detail: { postId, stats } }));
          }
        }
      }
    });
    return () => {
      active = false;
      if (typeof unsub === 'function') unsub();
    };
  }, [postId, isVisible, enableRealtimeStats, dispatchGuardedStats]);

  // Cross-surface mutations (a comment added from the drawer, an edit, a poll
  // vote) arrive as window events. The card previously ignored them, so its
  // counts stayed stale until remount. Like/share are deliberately excluded:
  // this card already applies those optimistically and the service re-emits them.
  const refreshQuestionRef = useRef(null);

  useEffect(() => {
    if (!postId || typeof window === 'undefined') return undefined;
    const handlePostMutated = (event) => {
      const detail = event?.detail;
      if (!detail || detail.postId !== postId) return;
      if (detail.type === 'comment_added') {
        const current = engagementRef.current.commentCount;
        const nextCount = current == null ? null : current + 1;
        if (nextCount != null) {
          lastCommittedCommentRef.current = { count: nextCount, mode: 'min', at: Date.now() };
          if (uid) patchWarmFeedPost(uid, postId, (p) => ({ ...p, stats: { ...(p.stats || {}), comments: nextCount } }));
        }
        dispatchGuardedStats({ comments: nextCount });
      } else if (detail.type === 'comment_deleted') {
        const current = engagementRef.current.commentCount;
        const nextCount = current == null ? null : Math.max(0, current - 1);
        if (nextCount != null) {
          lastCommittedCommentRef.current = { count: nextCount, mode: 'max', at: Date.now() };
          if (uid) patchWarmFeedPost(uid, postId, (p) => ({ ...p, stats: { ...(p.stats || {}), comments: nextCount } }));
        }
        dispatchGuardedStats({ comments: nextCount });
      } else if ((detail.type === 'liked' || detail.type === 'unliked') && (!detail.viewerId || detail.viewerId === uid)) {
        const now = Date.now();
        if (!dirtyLikeRef.current && now - recentViewerActionRef.current.likedAt > 2000) {
          const targetLiked = detail.type === 'liked';
          if (engagementRef.current.liked !== targetLiked) {
            dispatch({ type: 'SET_LIKED', payload: targetLiked });
          }
          if (typeof detail.stats?.likes === 'number') {
            lastCommittedLikeRef.current = { count: detail.stats.likes, mode: targetLiked ? 'min' : 'max', at: now };
            dispatchGuardedStats({ likes: detail.stats.likes });
          }
        }
      } else if (detail.type === 'shared' && detail.counted === true && !lastCommittedShareRef.current) {
        const current = engagementRef.current.shareCount;
        const explicitShares = typeof detail.stats?.shares === 'number' ? detail.stats.shares : null;
        const nextCount = explicitShares != null ? explicitShares : (current == null ? 1 : current + 1);
        lastCommittedShareRef.current = { count: nextCount, mode: 'min', at: Date.now() };
        dispatchGuardedStats({ shares: nextCount });
      } else if ((detail.type === 'saved' || detail.type === 'unsaved') && (!detail.viewerId || detail.viewerId === uid)) {
        const now = Date.now();
        if (!saveBusyRef.current && now - recentViewerActionRef.current.savedAt > STATS_GUARD_WINDOW_MS) {
          const targetSaved = detail.type === 'saved';
          if (engagementRef.current.saved !== targetSaved) {
            dispatch({ type: 'SET_SAVED', payload: targetSaved });
          }
        }
        if (typeof detail.stats?.saves === 'number') {
          dispatchGuardedStats({ saves: detail.stats.saves });
        }
      } else if (detail.type === 'updated' && detail.updates?.stats) {
        dispatchGuardedStats(detail.updates.stats);
      } else if (detail.type === 'poll_voted' && detail.poll) {
        setLivePoll((prev) => ({
          ...(prev || post.poll || {}),
          ...(Array.isArray(detail.poll.options) ? { options: detail.poll.options } : {}),
          ...(typeof detail.poll.totalVotes === 'number' ? { totalVotes: detail.poll.totalVotes } : {}),
        }));
      } else if (detail.type === 'question_updated') {
        if (detail.question) {
          setLiveQuestion(detail.question);
        } else {
          refreshQuestionRef.current?.();
        }
      }
    };
    window.addEventListener('arvdoul:post_mutated', handlePostMutated);
    return () => window.removeEventListener('arvdoul:post_mutated', handlePostMutated);
  }, [postId, uid, post.poll, dispatchGuardedStats]);

  // View impression: once per mounted card, never for the author; a failure re-arms for a later retry.
  const viewRecordedRef = useRef(false);
  useEffect(() => {
    if (!isVisible || !postId || viewRecordedRef.current || !uid || uid === targetAuthorId) return;
    viewRecordedRef.current = true;
    Promise.resolve()
      .then(() => callService(firestoreService.recordPostView, postId, uid))
      .catch(() => {
        viewRecordedRef.current = false;
        __log.warn('Post view not recorded');
      });
  }, [isVisible, postId, targetAuthorId, uid]);

  // Author analytics (author only, only while the panel is open).
  const [postAnalytics, setPostAnalytics] = useState(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState(false);
  const [analyticsNonce, setAnalyticsNonce] = useState(0);
  useEffect(() => {
    if (!ui.showAnalytics || !isAuthor || !postId) return undefined;
    let cancelled = false;
    setAnalyticsLoading(true);
    setAnalyticsError(false);
    Promise.resolve()
      .then(() => callService(firestoreService.getPostAnalytics, postId))
      .then((res) => {
        if (cancelled) return;
        if (res?.success && res.analytics) {
          setPostAnalytics(res.analytics);
          setAnalyticsError(false);
        } else {
          setPostAnalytics(null);
          setAnalyticsError(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPostAnalytics(null);
          setAnalyticsError(true);
        }
      })
      .finally(() => { if (!cancelled) setAnalyticsLoading(false); });
    return () => { cancelled = true; };
  }, [ui.showAnalytics, isAuthor, postId, analyticsNonce]);

  // Poll
  const [userPollVotes, setUserPollVotes] = useState([]);
  const userPollVotesRef = useRef(userPollVotes);
  useEffect(() => { userPollVotesRef.current = userPollVotes; }, [userPollVotes]);
  useEffect(() => {
    if (post.type !== 'poll' || !postId || !uid) { setUserPollVotes([]); return undefined; }
    let cancelled = false;
    Promise.resolve()
      .then(() => callService(firestoreService.getUserPollVote, postId, uid, {
        allowMultiple: post.poll?.allowMultiple === true,
        optionCount: Array.isArray(post.poll?.options) ? post.poll.options.length : 10,
        optionIds: Array.isArray(post.poll?.options) ? post.poll.options.map((opt, idx) => opt?.id ?? `opt_${idx}`).filter(Boolean) : [],
      }))
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res?.optionIds) && res.optionIds.length > 0) setUserPollVotes(res.optionIds);
        else if (res?.optionId) setUserPollVotes([res.optionId]);
        else if (res?.optionIndex != null) setUserPollVotes([`opt_${res.optionIndex}`]);
        else setUserPollVotes([]);
      })
      .catch(() => { if (!cancelled) setUserPollVotes([]); });
    return () => { cancelled = true; };
  }, [post.type, postId, post.poll?.allowMultiple, post.poll?.options, uid]);

  const [livePoll, setLivePoll] = useState(post.poll || null);
  useEffect(() => {
    if (!post.poll) { setLivePoll(null); return; }
    setLivePoll((prev) => {
      if (!prev) return post.poll;
      const prevTotal = typeof prev.totalVotes === 'number' ? prev.totalVotes : 0;
      const nextTotal = typeof post.poll.totalVotes === 'number' ? post.poll.totalVotes : 0;
      return prevTotal > nextTotal ? prev : post.poll;
    });
  }, [post.poll]);

  const pollWithVote = useMemo(() => {
    const activePoll = livePoll || post.poll;
    return activePoll
      ? { ...activePoll, userVote: userPollVotes.length === 0 ? null : (activePoll?.allowMultiple ? userPollVotes : userPollVotes[0]) }
      : null;
  }, [livePoll, post.poll, userPollVotes]);

  // Event RSVP
  const [eventUserStatus, setEventUserStatus] = useState(null);
  const [eventStatsOverride, setEventStatsOverride] = useState(null);
  const [linkedEventExists, setLinkedEventExists] = useState(() => (post.event?.id ? null : false));
  const eventUserStatusRef = useRef(eventUserStatus);
  useEffect(() => { eventUserStatusRef.current = eventUserStatus; }, [eventUserStatus]);
  useEffect(() => {
    const linkedId = post.event?.id;
    if (post.type !== 'event' || !linkedId) {
      setLinkedEventExists(false);
      return undefined;
    }
    if (!isVisible) return undefined;
    let cancelled = false;
    import('../services/eventService.js')
      .then(({ getEventService }) => getEventService().getEvent(linkedId, { viewerId: uid }))
      .then((ev) => {
        if (cancelled) return;
        if (!ev) {
          setLinkedEventExists(false);
          return;
        }
        setLinkedEventExists(true);
        const regStatus = uid ? ev.attendees?.[uid]?.status : null;
        if (regStatus === 'registered' || regStatus === 'checked_in') setEventUserStatus('going');
        else if (regStatus === 'waitlist' || regStatus === 'waitlisted') setEventUserStatus('waitlisted');
        else if (regStatus === 'interested') setEventUserStatus('interested');
        else setEventUserStatus(null);
        if (ev.stats) setEventStatsOverride(ev.stats);
      })
      .catch(logIgnored('src/screens/PostCard.jsx:eventHydration'));
    return () => { cancelled = true; };
  }, [post.type, post.event?.id, uid, isVisible]);

  // RSVP: the status follows the service result, and counts are re-read from the event itself afterwards.
  // Nothing is adjusted locally, so a stale or concurrent change can never leave an invented count.
  const handleEventRSVP = useCallback(async (newStatus) => {
    const linkedId = post.event?.id;
    if (!uid || !linkedId) {
      if (linkedId) go(`/event/${encodeURIComponent(linkedId)}`);
      return;
    }
    if (eventBusyRef.current) return;
    eventBusyRef.current = true;
    try {
      const { getEventService } = await import('../services/eventService.js');
      const eventSvc = getEventService();
      const prevStatus = eventUserStatusRef.current;
      if (newStatus === null) {
        if (prevStatus === 'going' || prevStatus === 'waitlisted' || prevStatus === 'interested') {
          await callService(eventSvc.cancelRegistration, linkedId, uid);
          if (mountedRef.current) setEventUserStatus(null);
        }
      } else if (newStatus === 'interested') {
        await callService(eventSvc.registerForEvent, linkedId, uid, 'general', 'interested');
        if (mountedRef.current) setEventUserStatus('interested');
      } else {
        const res = await callService(eventSvc.registerForEvent, linkedId, uid, 'general', 'going');
        if (res?.status === 'waitlisted') {
          if (mountedRef.current) setEventUserStatus('waitlisted');
          toast.info('Event is full — added to waitlist');
        } else if (mountedRef.current) {
          setEventUserStatus('going');
        }
      }
      try {
        const ev = await eventSvc.getEvent(linkedId);
        if (mountedRef.current && ev?.stats) setEventStatsOverride(ev.stats);
      } catch (error) { logIgnored('src/screens/PostCard.jsx:1701')(error); /* counts stay as last confirmed */ }
    } catch (err) {
      throw new Error(userMessage(err, 'Could not update your RSVP'));
    } finally {
      eventBusyRef.current = false;
    }
  }, [uid, post.event?.id, go]);

  // Questions & answers
  const normalizePostQuestion = useCallback((raw) => {
    if (!raw) {
      if (post.type === 'question' && post.content) {
        return { text: post.content, bounty: 0, closed: false, answers: [] };
      }
      return null;
    }
    if (typeof raw === 'string') return { text: raw, bounty: 0, closed: false, answers: [] };
    return raw;
  }, [post.type, post.content]);
  const [liveQuestion, setLiveQuestion] = useState(() => normalizePostQuestion(post.question));
  useEffect(() => {
    const normalized = normalizePostQuestion(post.question);
    if (!normalized) { setLiveQuestion(null); return; }
    setLiveQuestion((prev) => {
      if (!prev || typeof prev !== 'object') return normalized;
      const prevCount = Array.isArray(prev.answers) ? prev.answers.length : 0;
      const nextCount = Array.isArray(normalized.answers) ? normalized.answers.length : 0;
      return prevCount > nextCount ? prev : normalized;
    });
  }, [post.question, normalizePostQuestion]);

  const refreshQuestionFromServer = useCallback(async () => {
    if (!postId) return;
    try {
      const fresh = await callService(firestoreService.getPost, postId, { cacheFirst: false });
      const updatedQuestion = fresh?.post?.question || (fresh?.post?.type === 'question' ? fresh?.post?.content : null) || fresh?.question;
      if (updatedQuestion && mountedRef.current) setLiveQuestion(normalizePostQuestion(updatedQuestion));
    } catch (err) {
      logIgnored('src/screens/PostCard.jsx:refreshQuestionFromServer')(err);
    }
  }, [postId, normalizePostQuestion]);
  refreshQuestionRef.current = refreshQuestionFromServer;

  const [answerVotes, setAnswerVotes] = useState({});
  useEffect(() => {
    if (post.type !== 'question' || !postId || !uid) { setAnswerVotes({}); return undefined; }
    let cancelled = false;
    Promise.resolve()
      .then(() => callService(firestoreService.getMyAnswerVotes, postId, uid))
      .then((res) => { if (!cancelled) setAnswerVotes(res?.votes || {}); })
      .catch(() => { if (!cancelled) setAnswerVotes({}); });
    return () => { cancelled = true; };
  }, [post.type, postId, uid]);

  const questionWithVotes = useMemo(() => {
    const q = liveQuestion || normalizePostQuestion(post.question);
    if (!q || typeof q !== 'object') return q;
    const answers = Array.isArray(q.answers) ? q.answers.map((a) => ({ ...a, userVote: answerVotes[a.id] ?? null })) : q.answers;
    return { ...q, answers };
  }, [liveQuestion, post.question, normalizePostQuestion, answerVotes]);

  const handleAddAnswer = useCallback(async (answerText, idempotencyKey) => {
    if (!uid) throw new Error('Sign in to answer');
    let res;
    try { res = await callService(firestoreService.addAnswer, postId, answerText, idempotencyKey); }
    catch (err) { throw new Error(userMessage(err, 'Could not post your answer')); }
    if (mountedRef.current) {
      const createdAnswer = {
        id: res?.answerId || idempotencyKey || `ans_${Date.now()}`,
        userId: uid,
        userName: currentUser?.displayName || authUserProfile?.displayName || null,
        userPhoto: currentUser?.photoURL || authUserProfile?.photoURL || null,
        answer: answerText,
        upvotes: 0,
        downvotes: 0,
        isBest: false,
        createdAt: new Date().toISOString(),
      };
      setLiveQuestion((prev) => {
        const base = prev || normalizePostQuestion(post.question) || { text: '', bounty: 0, closed: false, answers: [] };
        const existing = Array.isArray(base.answers) ? base.answers : [];
        if (existing.some((a) => a.id === createdAnswer.id)) return base;
        const nextQuestion = { ...base, answers: [createdAnswer, ...existing] };
        patchWarmFeedPost(uid, postId, { question: nextQuestion });
        return nextQuestion;
      });
    }
    await refreshQuestionFromServer();
  }, [uid, postId, currentUser, authUserProfile, post.question, normalizePostQuestion, refreshQuestionFromServer]);

  const handleAnswerVote = useCallback(async (answerId, direction) => {
    if (!uid) throw new Error('Sign in to vote');
    let res;
    try { res = await callService(firestoreService.voteAnswer, postId, answerId, direction); }
    catch (err) { throw new Error(userMessage(err, 'Could not record your vote')); }
    if (!mountedRef.current) return;
    setAnswerVotes((prev) => {
      const next = { ...prev };
      if (res?.vote) next[answerId] = res.vote; else delete next[answerId];
      return next;
    });
    if (res?.answer) {
      setLiveQuestion((prev) => {
        const base = prev || post.question;
        if (!base || !Array.isArray(base.answers)) return base;
        const nextQuestion = { ...base, answers: base.answers.map((a) => (a.id === answerId ? { ...a, ...res.answer } : a)) };
        patchWarmFeedPost(uid, postId, { question: nextQuestion });
        return nextQuestion;
      });
    }
  }, [uid, postId, post.question]);

  const handleEditAnswer = useCallback(async (answerId, answerText) => {
    if (!uid) throw new Error('Sign in to edit answers');
    try { await callService(firestoreService.editAnswer, postId, answerId, answerText); }
    catch (err) { throw new Error(userMessage(err, 'Could not edit your answer')); }
    if (mountedRef.current) {
      setLiveQuestion((prev) => {
        const base = prev || post.question;
        if (!base || !Array.isArray(base.answers)) return base;
        const nextQuestion = {
          ...base,
          answers: base.answers.map((a) => (a.id === answerId ? { ...a, answer: answerText, editedAt: new Date().toISOString() } : a)),
        };
        patchWarmFeedPost(uid, postId, { question: nextQuestion });
        return nextQuestion;
      });
    }
    await refreshQuestionFromServer();
  }, [uid, postId, post.question, refreshQuestionFromServer]);

  const handleDeleteAnswer = useCallback(async (answerId) => {
    if (!uid) throw new Error('Sign in to delete answers');
    try { await callService(firestoreService.deleteAnswer, postId, answerId); }
    catch (err) { throw new Error(userMessage(err, 'Could not delete the answer')); }
    if (mountedRef.current) {
      setLiveQuestion((prev) => {
        const base = prev || post.question;
        if (!base || !Array.isArray(base.answers)) return base;
        const nextQuestion = {
          ...base,
          answers: base.answers.filter((a) => a.id !== answerId),
        };
        patchWarmFeedPost(uid, postId, { question: nextQuestion });
        return nextQuestion;
      });
    }
    await refreshQuestionFromServer();
  }, [uid, postId, post.question, refreshQuestionFromServer]);

  const handleMarkBest = useCallback(async (answerId) => {
    if (!uid) throw new Error('Sign in to mark best answer');
    try { await callService(firestoreService.acceptAnswer, postId, answerId); }
    catch (err) { throw new Error(userMessage(err, 'Could not mark the best answer')); }
    if (mountedRef.current) {
      setLiveQuestion((prev) => {
        const base = prev || post.question;
        if (!base || !Array.isArray(base.answers)) return base;
        const nextQuestion = {
          ...base,
          closed: true,
          acceptedAnswerId: answerId,
          answers: base.answers.map((a) => ({ ...a, isBest: a.id === answerId })),
        };
        patchWarmFeedPost(uid, postId, { question: nextQuestion });
        return nextQuestion;
      });
    }
    await refreshQuestionFromServer();
  }, [uid, postId, post.question, refreshQuestionFromServer]);

  // Reports go through the canonical rate-limited, de-duplicated server path.
  const handleReportPost = useCallback(async (reason = 'Inappropriate content', details = '', options = {}) => {
    const throwOnError = options?.throwOnError === true;
    if (!uid) {
      if (throwOnError) throw new Error('Sign in to report');
      toast.error('Sign in to report');
      return;
    }
    try {
      const { callFunction, FUNCTIONS } = await import('../services/callableService.js');
      await callFunction(FUNCTIONS.REPORT_POST, { targetId: postId, reason, details });
      toast.success('Report submitted');
    } catch (err) {
      const msg = userMessage(err, 'Report failed');
      if (throwOnError) throw new Error(msg);
      toast.error(msg);
    }
  }, [uid, postId]);
  const handleReportAnswer = useCallback(
    (answerId) => handleReportPost('Inappropriate answer', answerId ? `Reported answer ${answerId} from a Q&A post` : 'Reported from a Q&A answer'),
    [handleReportPost]
  );
  const handleReportImage = useCallback(
    () => handleReportPost('Inappropriate image', 'Reported from a post image', { throwOnError: true }),
    [handleReportPost]
  );

  // Unmount: stop timers and flush pending writes with the identity they were created for.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (heartTimerRef.current) clearTimeout(heartTimerRef.current);
      if (longPressTimer.current) clearTimeout(longPressTimer.current);
      if (debounceLikeRef.current || typeof pendingLikeCommitRef.current === 'function') {
        if (debounceLikeRef.current) {
          clearTimeout(debounceLikeRef.current);
          debounceLikeRef.current = null;
        }
        if (typeof pendingLikeCommitRef.current === 'function') pendingLikeCommitRef.current();
      }
      if (debounceReactionRef.current || typeof pendingReactionCommitRef.current === 'function') {
        if (debounceReactionRef.current) {
          clearTimeout(debounceReactionRef.current);
          debounceReactionRef.current = null;
        }
        if (typeof pendingReactionCommitRef.current === 'function') pendingReactionCommitRef.current();
      }
    };
  }, []);

  const toastIfMounted = useCallback((fn, message) => { if (mountedRef.current) fn(message); }, []);

  // Likes: optimistic, instant on first tap, and serialized so only the latest desired state is ever final.
  const handleLikeClick = useCallback(() => {
    if (!canReact) return;
    if (!uid) { toast.error('Please sign in to like posts'); return; }
    const now = Date.now();
    if (now - lastLikeAtRef.current < 40) return;
    lastLikeAtRef.current = now;

    if (!dirtyLikeRef.current) {
      const { liked, reaction, likeCount } = engagementRef.current;
      pendingLikeBaselineRef.current = { liked, reaction, likeCount };
    }
    const newLiked = !engagementRef.current.liked;
    const optimisticLikeCount = newLiked
      ? (engagementRef.current.likeCount == null ? 1 : engagementRef.current.likeCount + 1)
      : (engagementRef.current.likeCount == null ? null : Math.max(0, engagementRef.current.likeCount - 1));
    dirtyLikeRef.current = true;
    desiredLikedRef.current = newLiked;
    recentViewerActionRef.current.likedAt = now;
    recentViewerActionRef.current.liked = newLiked;
    if (optimisticLikeCount != null) {
      lastCommittedLikeRef.current = {
        count: optimisticLikeCount,
        mode: newLiked ? 'min' : 'max',
        at: now,
      };
      if (typeof countersManager?.seedCachedCounts === 'function') {
        countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: { likes: optimisticLikeCount } });
      }
      patchWarmFeedPost(uid, postId, (p) => ({
        ...p,
        stats: { ...(p.stats || {}), likes: optimisticLikeCount },
      }));
    }
    dispatch({ type: 'SET_LIKED', payload: newLiked });
    triggerHaptic('light');
    setLocalLike(uid, postId, newLiked);

    const rollbackLike = (reason) => {
      const baseline = pendingLikeBaselineRef.current;
      dirtyLikeRef.current = false;
      pendingLikeBaselineRef.current = null;
      recentViewerActionRef.current.likedAt = 0;
      recentViewerActionRef.current.liked = null;
      if (baseline) {
        desiredLikedRef.current = baseline.liked;
        setLocalLike(uid, postId, baseline.liked);
        if (baseline.likeCount != null) {
          lastCommittedLikeRef.current = {
            count: baseline.likeCount,
            mode: baseline.liked ? 'min' : 'max',
            at: Date.now(),
          };
        }
        if (mountedRef.current) dispatch({ type: 'ROLLBACK_LIKE', payload: baseline });
      }
      if (mountedRef.current) {
        toast.error(reason || 'Could not update like. Please try again.', { id: `post_like_${postId}` });
      }
    };

    const flushLikeWrite = async () => {
      pendingLikeCommitRef.current = null;
      if (likeInFlightRef.current) return;
      likeInFlightRef.current = true;
      try {
        for (;;) {
          const targetLiked = desiredLikedRef.current;
          const baseline = pendingLikeBaselineRef.current;
          let res;
          if (navigator.onLine) {
            res = targetLiked
              ? await callService(firestoreService.likePost, postId, uid)
              : await callService(firestoreService.unlikePost, postId, uid);
          } else {
            await addToOfflineQueue(targetLiked ? 'like' : 'unlike', { postId, userId: uid });
            if (mountedRef.current) {
              toast.info('Like saved offline and will sync when back online', { id: `post_like_${postId}` });
            }
          }
          if (res && res.success === false && !res.localOnly) {
            rollbackLike(userMessage({ message: res.error }, 'Could not update like'));
            break;
          }
          if (desiredLikedRef.current === targetLiked) {
            dirtyLikeRef.current = false;
            pendingLikeBaselineRef.current = null;
            recentViewerActionRef.current.likedAt = Date.now();
            recentViewerActionRef.current.liked = targetLiked;
            const committedCount = engagementRef.current.likeCount;
            if (!res?.localOnly && typeof committedCount === 'number') {
              if (typeof countersManager?.seedCachedCounts === 'function') {
                countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: { likes: committedCount } });
              }
              patchWarmFeedPost(uid, postId, (p) => ({
                ...p,
                stats: { ...(p.stats || {}), likes: committedCount },
              }));
            }
            if (!res?.alreadyLiked && !res?.localOnly && baseline && baseline.liked !== targetLiked) {
              import('../store/profileStore.js')
                .then(({ useProfileStore }) => {
                  useProfileStore.getState().adjustPostLikes?.(postId, targetLiked ? 1 : -1);
                })
                .catch(logIgnored('src/screens/PostCard.jsx:adjustPostLikes'));
            }
            break;
          }
        }
      } catch (err) {
        rollbackLike(userMessage(err, 'Could not update like'));
      } finally {
        likeInFlightRef.current = false;
      }
    };

    pendingLikeCommitRef.current = flushLikeWrite;
    if (debounceLikeRef.current) {
      clearTimeout(debounceLikeRef.current);
      debounceLikeRef.current = null;
    }
    if (LIKE_DEBOUNCE_MS > 0) {
      debounceLikeRef.current = setTimeout(() => { debounceLikeRef.current = null; flushLikeWrite(); }, LIKE_DEBOUNCE_MS);
    } else {
      void flushLikeWrite();
    }
  }, [canReact, uid, postId]);

  // Reactions: the same serialized pipeline; rollback restores only the reaction fields.
  const handleReaction = useCallback((reaction) => {
    if (!canReact) return;
    if (!uid) { toast.error('Please sign in to react to posts'); return; }
    const emoji = typeof reaction === 'string' ? reaction : reaction.emoji;
    const current = dirtyReactionRef.current ? desiredReactionRef.current : engagementRef.current.reaction;
    const newReaction = current === emoji ? null : emoji;
    if (!dirtyReactionRef.current) {
      const { liked, reaction: r, likeCount } = engagementRef.current;
      pendingReactionBaselineRef.current = { liked, reaction: r, likeCount };
    }
    const now = Date.now();
    dirtyReactionRef.current = true;
    desiredReactionRef.current = newReaction;
    recentViewerActionRef.current.reactionAt = now;
    recentViewerActionRef.current.reaction = newReaction;
    recentViewerActionRef.current.likedAt = now;
    recentViewerActionRef.current.liked = Boolean(newReaction);
    dispatch({ type: 'SET_REACTION', payload: newReaction });
    triggerHaptic('light');

    const reactionKey = `arvdoul_reaction_${uid}_${postId}`;
    const persist = (value) => {
      try {
        if (value) localStorage.setItem(reactionKey, value); else localStorage.removeItem(reactionKey);
      } catch (error) { logIgnored('src/screens/PostCard.jsx:2078')(error); /* local reaction cache is best effort */ }
    };
    persist(newReaction);

    const rollbackReaction = (reason) => {
      const baseline = pendingReactionBaselineRef.current;
      dirtyReactionRef.current = false;
      pendingReactionBaselineRef.current = null;
      recentViewerActionRef.current.reactionAt = 0;
      recentViewerActionRef.current.likedAt = 0;
      if (baseline) {
        desiredReactionRef.current = baseline.reaction;
        persist(baseline.reaction);
        if (mountedRef.current) dispatch({ type: 'ROLLBACK_REACTION', payload: baseline });
      }
      if (reason && reason !== 'Could not update reaction') {
        toastIfMounted(toast.error, reason);
      } else {
        toastIfMounted(toast.error, 'Could not update reaction');
      }
    };

    const flushReactionWrite = async () => {
      pendingReactionCommitRef.current = null;
      if (reactionInFlightRef.current) return;
      reactionInFlightRef.current = true;
      try {
        for (;;) {
          const target = desiredReactionRef.current;
          let res;
          if (navigator.onLine) {
            res = target
              ? await callService(firestoreService.addReaction, postId, uid, target)
              : await callService(firestoreService.removeReaction, postId, uid);
          } else {
            await addToOfflineQueue(target ? 'reaction' : 'removeReaction', { postId, userId: uid, reaction: target || undefined });
          }
          if (res && res.success === false && !res.localOnly) {
            rollbackReaction(userMessage({ message: res.error }, 'Could not update reaction'));
            break;
          }
          if (desiredReactionRef.current === target) {
            dirtyReactionRef.current = false;
            pendingReactionBaselineRef.current = null;
            recentViewerActionRef.current.reactionAt = Date.now();
            recentViewerActionRef.current.reaction = target;
            break;
          }
        }
      } catch (err) {
        rollbackReaction(userMessage(err, 'Could not update reaction'));
      } finally {
        reactionInFlightRef.current = false;
      }
    };

    pendingReactionCommitRef.current = flushReactionWrite;
    if (debounceReactionRef.current) {
      clearTimeout(debounceReactionRef.current);
      debounceReactionRef.current = null;
    }
    if (LIKE_DEBOUNCE_MS > 0) {
      debounceReactionRef.current = setTimeout(() => { debounceReactionRef.current = null; flushReactionWrite(); }, LIKE_DEBOUNCE_MS);
    } else {
      void flushReactionWrite();
    }
  }, [canReact, uid, postId, toastIfMounted]);

  // Poll vote: the service result is the source of truth; a missing service or a failure is surfaced, never shown as a vote.
  const handlePollVote = useCallback(async (votePostId, optionId) => {
    if (!uid) { toast.error('Sign in to vote'); throw new Error('Sign in to vote'); }
    if (pollBusyRef.current) throw new Error('A vote is already being sent');
    const activePoll = livePoll || post.poll;
    const options = Array.isArray(activePoll?.options) ? activePoll.options : [];
    const index = options.findIndex((o, idx) => (typeof o === 'string' ? `opt_${idx}` : (o?.id ?? `opt_${idx}`)) === optionId);
    if (index < 0) throw new Error('Option not found');
    const isMultiple = activePoll?.allowMultiple === true;
    const matchedOpt = options[index];
    const votedOptionId = typeof matchedOpt === 'string' ? `opt_${index}` : (matchedOpt?.id ?? `opt_${index}`);

    pollBusyRef.current = true;
    try {
      let res;
      try { res = await callService(firestoreService.voteOnPoll, votePostId, uid, index, isMultiple, votedOptionId); }
      catch (err) { throw new Error(userMessage(err, 'Could not record your vote')); }
      if (res && res.success === false) throw new Error('Could not record your vote');
      if (mountedRef.current && (Array.isArray(res?.options) || typeof res?.totalVotes === 'number')) {
        setLivePoll((prev) => {
          const nextPoll = {
            ...(prev || post.poll || {}),
            ...(Array.isArray(res?.options) ? { options: res.options } : {}),
            ...(typeof res?.totalVotes === 'number' ? { totalVotes: res.totalVotes } : {}),
          };
          patchWarmFeedPost(uid, votePostId, { poll: nextPoll });
          return nextPoll;
        });
      }
      if (res?.alreadyVoted) {
        const reconciledIds = Array.isArray(res?.existingOptionIds) && res.existingOptionIds.length > 0 ? res.existingOptionIds : null;
        if (mountedRef.current) {
          if (reconciledIds) setUserPollVotes(reconciledIds);
          else setUserPollVotes((prev) => (isMultiple ? Array.from(new Set([...prev, votedOptionId])) : [votedOptionId]));
        }
        toastIfMounted(toast.info, 'You already voted on this poll');
        return { alreadyVoted: true, options: res?.options, totalVotes: res?.totalVotes, userVote: reconciledIds };
      }
      const nextVotes = isMultiple ? Array.from(new Set([...userPollVotesRef.current, votedOptionId])) : [votedOptionId];
      if (mountedRef.current) setUserPollVotes(nextVotes);
      return { alreadyVoted: false, options: res?.options, totalVotes: res?.totalVotes, userVote: nextVotes };
    } finally {
      pollBusyRef.current = false;
    }
  }, [uid, livePoll, post.poll, toastIfMounted]);

  const handleSave = useCallback(async (options = {}) => {
    const throwOnError = options?.throwOnError === true;
    if (!canSave) {
      if (throwOnError) throw new Error('Saving is disabled for this post');
      return;
    }
    if (!uid) {
      if (throwOnError) throw new Error('Sign in to save posts');
      toast.error('Sign in to save posts');
      return;
    }
    if (saveBusyRef.current) return;
    saveBusyRef.current = true;
    const previous = engagementRef.current.saved;
    const prevSaveCount = engagementRef.current.saveCount;
    const newSaved = !previous;
    const optimisticSaveCount = prevSaveCount == null ? null : Math.max(0, prevSaveCount + (newSaved ? 1 : -1));
    recentViewerActionRef.current.savedAt = Date.now();
    recentViewerActionRef.current.saved = newSaved;
    if (optimisticSaveCount != null) {
      lastCommittedSaveRef.current = {
        count: optimisticSaveCount,
        mode: newSaved ? 'min' : 'max',
        at: Date.now(),
      };
    }
    dispatch({ type: 'SET_SAVED', payload: newSaved });
    triggerHaptic('light');
    try {
      if (navigator.onLine) {
        const saveRes = newSaved
          ? await callService(firestoreService.savePost, postId, uid)
          : await callService(firestoreService.unsavePost, postId, uid);
        if (saveRes && saveRes.success === false && !saveRes.localOnly) {
          throw new Error(saveRes.error || 'Could not update saved posts');
        }
        if (optimisticSaveCount != null) {
          if (typeof countersManager?.seedCachedCounts === 'function') {
            countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: { saves: optimisticSaveCount } });
          }
          patchWarmFeedPost(uid, postId, (p) => ({
            ...p,
            stats: { ...(p.stats || {}), saves: optimisticSaveCount },
          }));
        }
        toastIfMounted(toast.success, newSaved ? 'Saved' : 'Removed from saved');
      } else {
        await addToOfflineQueue(newSaved ? 'save' : 'unsave', { postId, userId: uid });
        toastIfMounted(toast.info, newSaved ? 'Save queued — will sync when online' : 'Unsave queued — will sync when online');
      }
    } catch (err) {
      recentViewerActionRef.current.savedAt = 0;
      recentViewerActionRef.current.saved = null;
      if (prevSaveCount != null) {
        lastCommittedSaveRef.current = {
          count: prevSaveCount,
          mode: previous ? 'min' : 'max',
          at: Date.now(),
        };
      }
      if (mountedRef.current) {
        dispatch({ type: 'ROLLBACK_SAVE', payload: { saved: previous, saveCount: prevSaveCount } });
      }
      const msg = userMessage(err, 'Could not update saved posts');
      if (throwOnError) throw new Error(msg);
      toastIfMounted(toast.error, msg);
    } finally {
      saveBusyRef.current = false;
    }
  }, [canSave, uid, postId, toastIfMounted]);

  const handleFollow = useCallback(async (e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    if (!uid) { toast.error('Sign in to follow'); return; }
    if (!targetAuthorId || uid === targetAuthorId) { toast.error('Cannot follow this account'); return; }
    if (followBusyRef.current) return;
    followBusyRef.current = true;
    followDirtyRef.current = true;
    setFollowBusy(true);
    const previous = engagementRef.current.followState;
    const isFollowing = previous === 'following';
    const isRequested = previous === 'requested';
    const optimisticNext = (isFollowing || isRequested)
      ? (isFollowerRef.current ? 'follow_back' : 'none')
      : (post.authorIsPrivate === true ? 'requested' : 'following');
    recentFollowActionRef.current = { at: Date.now(), state: optimisticNext };
    dispatch({ type: 'SET_FOLLOW_STATE', payload: optimisticNext });
    window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
      detail: { actorUserId: uid, targetUserId: targetAuthorId, followState: optimisticNext, isFollower: isFollowerRef.current },
    }));
    triggerHaptic('medium');
    try {
      let finalState = optimisticNext;
      if (isFollowing || isRequested) {
        const res = isFollowing
          ? await callService(userService.unfollowUser, uid, targetAuthorId)
          : await callService(userService.cancelFollowRequest, uid, targetAuthorId);
        if (res && res.success === false) {
          throw new Error(res.error || 'Could not update follow');
        }
        finalState = isFollowerRef.current ? 'follow_back' : 'none';
        recentFollowActionRef.current = { at: Date.now(), state: finalState };
        if (mountedRef.current) dispatch({ type: 'SET_FOLLOW_STATE', payload: finalState });
        if (typeof initialIsFollower !== 'boolean' && !isFollowerRef.current) {
          void userService.getFollowStatus(uid, targetAuthorId, { includeReverse: true })
            .then((rev) => {
              if (rev?.isFollower !== true) return;
              isFollowerRef.current = true;
              if (engagementRef.current.followState !== 'none') return;
              recentFollowActionRef.current = { at: Date.now(), state: 'follow_back' };
              if (mountedRef.current) dispatch({ type: 'SET_FOLLOW_STATE', payload: 'follow_back' });
              window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
                detail: { actorUserId: uid, targetUserId: targetAuthorId, followState: 'follow_back', isFollower: true },
              }));
            })
            .catch(() => { /* keep cached reverse state on transient error */ });
        }
        if (res?.queued) {
          toastIfMounted(toast.info, isFollowing ? 'Unfollow queued — will sync when online' : 'Cancellation queued — will sync when online');
        } else {
          toastIfMounted(toast.info, isFollowing ? 'Unfollowed' : 'Follow request cancelled');
        }
      } else {
        const res = await callService(userService.followUser, uid, targetAuthorId);
        if (res && res.success === false) {
          throw new Error(res.error || 'Could not update follow');
        }
        // A private account turns a follow into a pending request, not an edge.
        if (res?.requested || res?.requestStatus === 'pending') {
          finalState = 'requested';
          recentFollowActionRef.current = { at: Date.now(), state: 'requested' };
          if (mountedRef.current) dispatch({ type: 'SET_FOLLOW_STATE', payload: 'requested' });
          toastIfMounted(res?.queued ? toast.info : toast.success, res?.queued ? 'Follow request queued — will sync when online' : 'Follow request sent');
        } else {
          finalState = 'following';
          recentFollowActionRef.current = { at: Date.now(), state: 'following' };
          if (mountedRef.current) dispatch({ type: 'SET_FOLLOW_STATE', payload: 'following' });
          if (res?.queued) {
            toastIfMounted(toast.info, 'Follow queued — will sync when online');
          } else {
            toastIfMounted(toast.success, res?.alreadyFollowing ? 'Already following' : 'Following');
          }
        }
      }
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: { actorUserId: uid, targetUserId: targetAuthorId, followState: finalState, isFollower: isFollowerRef.current },
      }));
    } catch (err) {
      recentFollowActionRef.current = { at: 0, state: null };
      if (mountedRef.current) dispatch({ type: 'SET_FOLLOW_STATE', payload: previous });
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: { actorUserId: uid, targetUserId: targetAuthorId, followState: previous, isFollower: isFollowerRef.current },
      }));
      toastIfMounted(toast.error, userMessage(err, 'Could not update follow'));
    } finally {
      followDirtyRef.current = false;
      followBusyRef.current = false;
      if (mountedRef.current) setFollowBusy(false);
    }
  }, [uid, targetAuthorId, post.authorIsPrivate, initialIsFollower, toastIfMounted]);

  // Overlays are mutually exclusive.
  const openOverlay = useCallback((name) => {
    setUi((prev) => ({
      ...prev,
      showShareSheet: name === 'share',
      showReactionsPicker: name === 'reactions',
      showGiftPicker: name === 'gift',
    }));
  }, []);
  const closeShareSheet = useCallback(() => setUi((prev) => ({ ...prev, showShareSheet: false })), []);
  const closeGiftPicker = useCallback(() => setUi((prev) => ({ ...prev, showGiftPicker: false })), []);
  const closeReactionsPicker = useCallback(() => {
    longPressFiredRef.current = false;
    setUi((prev) => ({ ...prev, showReactionsPicker: false }));
  }, []);

  const handleShare = useCallback(() => {
    if (!canShare) { toast.info('Sharing is disabled for this post'); return; }
    if (!uid) { toast.error('Sign in to share'); return; }
    openOverlay('share');
  }, [canShare, uid, openOverlay]);

  const isEffectivelyLiked = useCallback(
    () => (dirtyLikeRef.current ? Boolean(desiredLikedRef.current) : Boolean(engagementRef.current.liked)),
    []
  );
  const handleChildImageSave = useCallback(() => handleSave({ throwOnError: true }), [handleSave]);
  const handleChildImageShare = useCallback(async () => {
    if (!canShare) throw new Error('Sharing is disabled for this post');
    if (!uid) throw new Error('Sign in to share');
    openOverlay('share');
  }, [canShare, uid, openOverlay]);
  const handleChildImageLike = useCallback(async () => {
    if (!canReact) throw new Error('Reactions are disabled for this post');
    if (!uid) throw new Error('Please sign in to like posts');
    handleLikeClick();
  }, [canReact, uid, handleLikeClick]);
  const handleEnsureLiked = useCallback(async () => {
    if (!canReact) throw new Error('Reactions are disabled for this post');
    if (!uid) throw new Error('Please sign in to like posts');
    if (!isEffectivelyLiked()) handleLikeClick();
  }, [canReact, uid, isEffectivelyLiked, handleLikeClick]);
  const handleVideoDoubleTap = useCallback(() => {
    if (!canReact) return;
    if (!uid) { toast.error('Please sign in to like posts'); return; }
    if (!isEffectivelyLiked()) handleLikeClick();
  }, [canReact, uid, isEffectivelyLiked, handleLikeClick]);

  const handleOpenSparks = useCallback(() => {
    go(`/sparks/${encodeURIComponent(post.canonicalPostId || postId)}`);
  }, [go, post.canonicalPostId, postId]);

  const handleSendGift = useCallback(async (giftType = 'rose') => {
    if (!canGift) return;
    if (!uid) { toast.error('Sign in to send gifts'); return; }
    if (giftBusyRef.current) return;
    giftBusyRef.current = true;
    setUi((prev) => ({ ...prev, giftLoading: true }));
    triggerHaptic('medium');
    try {
      // The coin value is resolved server-side from the gift catalog; the client only names the gift.
      const monetizationService = await loadMonetizationService();
      const res = await callService(monetizationService.sendGift, uid, postId, giftType);
      if (res?.success) {
        if (mountedRef.current) {
          const nextGiftCount = (engagementRef.current.giftCount ?? 0) + 1;
          lastCommittedGiftRef.current = { count: nextGiftCount, mode: 'min', at: Date.now() };
          dispatchGuardedStats({ gifts: nextGiftCount });
          setUi((prev) => ({ ...prev, showGiftPicker: false }));
        }
        const gift = VIRTUAL_GIFTS.find((g) => g.type === giftType);
        toastIfMounted(toast.success, `Sent ${gift?.name || 'your gift'}!`);
      } else {
        toastIfMounted(toast.error, 'Gift could not be sent');
      }
    } catch (err) {
      toastIfMounted(toast.error, userMessage(err, 'Gift could not be sent'));
    } finally {
      giftBusyRef.current = false;
      if (mountedRef.current) setUi((prev) => ({ ...prev, giftLoading: false }));
    }
  }, [canGift, uid, postId, toastIfMounted, dispatchGuardedStats]);

  // Double tap on the card body likes the post; taps on controls and text selections never count.
  const handleContainerClick = useCallback((e) => {
    if (!canReact) return;
    const interactiveEl = e.target?.closest?.('button, a, input, select, textarea, label, [role="button"], [role="menuitem"], [role="menuitemradio"], [contenteditable="true"], audio, video, .no-double-tap');
    if (interactiveEl && interactiveEl !== e.currentTarget) { lastTapRef.current = 0; return; }
    if (typeof window !== 'undefined' && String(window.getSelection?.() || '').length > 0) { lastTapRef.current = 0; return; }
    const now = Date.now();
    if (now - lastTapRef.current < DOUBLE_TAP_MS) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      setUi((prev) => ({ ...prev, tapPosition: { x: e.clientX - rect.left, y: e.clientY - rect.top }, showHeartBurst: true }));
      if (heartTimerRef.current) clearTimeout(heartTimerRef.current);
      heartTimerRef.current = setTimeout(() => setUi((prev) => ({ ...prev, showHeartBurst: false })), 600);
      if (!uid) { toast.error('Please sign in to like posts'); }
      else if (!isEffectivelyLiked()) { handleLikeClick(); }
    }
    lastTapRef.current = now;
  }, [canReact, uid, isEffectivelyLiked, handleLikeClick]);

  // Long press (pointer events cover mouse, touch and pen once). The click that ends a long press is swallowed.
  const openReactionsTray = useCallback(() => {
    const rect = likeButtonRef.current?.getBoundingClientRect() || null;
    setReactionsTargetRect(rect);
    openOverlay('reactions');
    triggerHaptic('medium');
  }, [openOverlay]);
  const startLongPress = useCallback((e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    longPressFiredRef.current = false;
    longPressOriginRef.current = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    setIsHoldingLike(true);
    longPressTimer.current = setTimeout(() => {
      longPressTimer.current = null;
      longPressFiredRef.current = true;
      setIsHoldingLike(false);
      openReactionsTray();
    }, LONG_PRESS_MS);
  }, [openReactionsTray]);
  const moveLongPress = useCallback((e) => {
    if (!longPressTimer.current) return;
    const dx = (e.clientX ?? 0) - longPressOriginRef.current.x;
    const dy = (e.clientY ?? 0) - longPressOriginRef.current.y;
    if (Math.hypot(dx, dy) > 12) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
      setIsHoldingLike(false);
    }
  }, []);
  const cancelLongPress = useCallback(() => {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    setIsHoldingLike(false);
  }, []);
  const onLikeButtonClick = useCallback((e) => {
    if (longPressFiredRef.current) { longPressFiredRef.current = false; e.preventDefault(); return; }
    handleLikeClick();
  }, [handleLikeClick]);
  const onLikeContextMenu = useCallback((e) => {
    e.preventDefault();
    cancelLongPress();
    openReactionsTray();
  }, [cancelLongPress, openReactionsTray]);
  const onLikeKeyDown = useCallback((e) => {
    if (e.key === 'r' || e.key === 'R' || e.key === 'ArrowUp' || (e.shiftKey && e.key === 'Enter')) {
      e.preventDefault();
      openReactionsTray();
    }
  }, [openReactionsTray]);
  const handleReactionSelect = useCallback((reaction) => {
    handleReaction(reaction);
    triggerHaptic('light');
  }, [handleReaction]);

  const postedDate = useMemo(() => {
    const date = post.createdAt?.toDate?.() || (post.createdAt ? new Date(post.createdAt) : null);
    return date && !Number.isNaN(date.getTime()) ? date : null;
  }, [post.createdAt]);
  const postedDateTime = useMemo(() => {
    if (!postedDate) return null;
    return formatRelativeTime(postedDate, { locale });
  }, [postedDate, locale]);

  const normalizedLink = useMemo(() => {
    const raw = post.link;
    if (!raw) return null;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      return {
        url: trimmed,
        title: post.linkTitle || post.title || undefined,
        description: post.linkDescription || undefined,
        image: post.linkImage || post.thumbnailUrl || undefined,
      };
    }
    if (typeof raw === 'object' && raw.url) return raw;
    return null;
  }, [post.link, post.linkTitle, post.title, post.linkDescription, post.linkImage, post.thumbnailUrl]);

  const isTextOnly = post.type === 'text' && (!post.media || post.media.length === 0);
  const isImage = post.type === 'image' || (post.media?.length > 0 && post.type !== 'video' && post.type !== 'audio');
  const isVideo = post.type === 'video';
  const isAudio = post.type === 'audio';
  const isPoll = post.type === 'poll' && post.poll;
  const isQuestion = post.type === 'question' && Boolean(post.question || post.content);
  const isEvent = post.type === 'event' && post.event;
  const isLink = post.type === 'link' && Boolean(normalizedLink);
  const isRepost = post.type === 'repost' && Boolean(post.originalPostId);

  const ctaText = adDetails?.cta || post.cta || post.ctaText || 'Learn More';
  const ctaTarget = safeLink(adDetails?.link || normalizedLink?.url || post.link || post.ctaLink);
  const sensitiveBlocked = isSensitivePost && !sensitiveRevealed && (isImage || isVideo);

  const hashtags = useMemo(() => {
    const seen = new Set();
    return (Array.isArray(post.hashtags) ? post.hashtags : [])
      .map((raw) => String(raw || '').replace(/^#/, '').trim())
      .filter((tag) => tag && !seen.has(tag) && seen.add(tag));
  }, [post.hashtags]);

  const authorName = post.authorName || 'Arvdoul member';
  const openAuthor = useCallback(() => {
    const authorId = post.authorId || post.userId || post.author?.id || post.creatorId || null;
    if (authorId) go(`/profile/${encodeURIComponent(authorId)}`);
  }, [go, post.authorId, post.userId, post.author?.id, post.creatorId]);
  const handleAuthorClick = useCallback((event) => {
    event?.stopPropagation?.();
    openAuthor();
  }, [openAuthor]);
  const shareUrl = useMemo(() => {
    try {
      return getPostUrl(postId, { isVideo, canonicalPostId: post.canonicalPostId });
    } catch {
      return '';
    }
  }, [postId, isVideo, post.canonicalPostId]);

  const hasSummary = [engagement.likeCount, engagement.commentCount, engagement.shareCount, engagement.saveCount, engagement.giftCount].some((n) => typeof n === 'number' && n > 0);
  const likeLabel = `${engagement.liked ? 'Unlike' : 'Like'}${typeof engagement.likeCount === 'number' && engagement.likeCount > 0 ? `, ${plural(engagement.likeCount, 'like', 'likes')}` : ''}`;
  const followState = engagement.followState;
  const followLabelText = followState === 'following'
    ? 'Following'
    : followState === 'requested'
      ? 'Requested'
      : followState === 'follow_back'
        ? 'Follow back'
        : 'Follow';
  const followAria = followState === 'following'
    ? `Unfollow ${authorName}`
    : followState === 'requested'
      ? `Cancel follow request to ${authorName}`
      : followState === 'follow_back'
        ? `Follow back ${authorName}`
        : `Follow ${authorName}`;

  const mediaBlurProps = sensitiveBlocked ? { 'aria-hidden': 'true', inert: '' } : {};

  return (
    <motion.article
      data-pc-theme={theme}
      data-lite-mode={isLiteMode ? 'true' : undefined}
      className="pc-card"
      aria-label={`Post by ${authorName}`}
      initial={prefersReducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
      transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.16 }}
      onClick={handleContainerClick}
    >
      {/* AUTHOR */}
      <header className="pc-head">
        <button
          type="button"
          className="pc-avatar-btn"
          onClick={(e) => {
            if (vibeRing?.hasStory && targetAuthorId && typeof navigate === 'function') {
              e?.stopPropagation?.();
              go(`/stories?user=${encodeURIComponent(targetAuthorId)}`);
              return;
            }
            handleAuthorClick(e);
          }}
          aria-label={vibeRing?.hasStory ? `View ${authorName}'s Vibe` : `Visit ${authorName}'s profile`}
        >
          {vibeRing?.hasStory ? (
            <span className="pc-avatar-ring" data-unseen={vibeRing?.hasUnseen ? 'true' : 'false'}>
              <LazyImage src={userService.getAvatarUrl(targetAuthorId, post.authorName, post.authorPhoto)} alt="" className="pc-avatar" />
            </span>
          ) : (
            <LazyImage src={userService.getAvatarUrl(targetAuthorId, post.authorName, post.authorPhoto)} alt="" className="pc-avatar" />
          )}
        </button>
        <div className="pc-id">
          <div className="pc-name-row">
            <button
              type="button"
              className="pc-name"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleAuthorClick}
            >
              {authorName}
            </button>
            {isVerified && <CheckCircle className="pc-verified" role="img" aria-label="Verified" />}
            {!isAuthor && uid && targetAuthorId && (
              <button
                type="button"
                className="pc-follow"
                data-state={followState}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onClick={handleFollow}
                aria-busy={followBusy || undefined}
                aria-label={followAria}
              >
                <span>
                  {followState === 'following' ? (
                    <UserCheck aria-hidden="true" />
                  ) : followState === 'requested' ? (
                    <Clock aria-hidden="true" />
                  ) : (
                    <UserPlus aria-hidden="true" />
                  )}
                  {followLabelText}
                </span>
              </button>
            )}
            {isAdOnly && <span className="pc-tag">Ad</span>}
            {isSponsored && <span className="pc-tag">Sponsored</span>}
          </div>
          <div className="pc-meta">
            {post.authorUsername && <span>@{post.authorUsername}</span>}
            {isPremium && (
              <>
                {post.authorUsername && <span aria-hidden="true">·</span>}
                <span className="pc-tag-inline"><Crown aria-hidden="true" />Premium</span>
              </>
            )}
            {isCreator && (
              <>
                {(post.authorUsername || isPremium) && <span aria-hidden="true">·</span>}
                <span className="pc-tag-inline"><Zap aria-hidden="true" />Creator</span>
              </>
            )}
            {postedDateTime && (
              <>
                {(post.authorUsername || isPremium || isCreator) && <span aria-hidden="true">·</span>}
                <time dateTime={postedDate?.toISOString()}>{postedDateTime}</time>
              </>
            )}
            {post.visibility === 'public' && <><Globe aria-hidden="true" /><span className="pc-sr">Public</span></>}
            {post.visibility === 'followers' && <><Users aria-hidden="true" /><span className="pc-sr">Followers only</span></>}
          </div>
          {post.location && (
            <div className="pc-sub">
              <MapPin aria-hidden="true" />
              <span>{typeof post.location === 'string' ? post.location : (post.location.name || post.location.label || '')}</span>
            </div>
          )}
          {Array.isArray(post.identityMeta?.collaborators) && post.identityMeta.collaborators.length > 0 && (
            <div className="pc-sub">
              <Users aria-hidden="true" />
              <span>
                with {post.identityMeta.collaborators.slice(0, 3).map((c) => (typeof c === 'string' ? c : resolveActorName([c.displayName, c.username], c.id || c.uid))).join(', ')}
              </span>
            </div>
          )}
        </div>
        <div className="pc-head-actions">
          <button
            type="button"
            className="pc-icon-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onOpenOptions?.(post)}
            aria-label="Post options"
          >
            <MoreHorizontal aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* SAFETY & DISCLOSURES */}
      {(safetyMeta?.contentWarning || (safetyMeta?.ageRating && safetyMeta.ageRating !== 'all')) && (
        <div className="pc-note pc-note-danger">
          <div className="pc-note-main">
            <ShieldAlert aria-hidden="true" />
            <span>{safetyMeta.contentWarning || 'Sensitive / age-restricted content'}</span>
          </div>
          {safetyMeta?.ageRating && safetyMeta.ageRating !== 'all' && <span className="pc-pill">{safetyMeta.ageRating}</span>}
        </div>
      )}

      {hasCommercialDisclosure && (
        <div className="pc-note pc-note-warn">
          <div className="pc-note-main">
            <Handshake aria-hidden="true" />
            <span>
              {disclosureType === 'paid_partnership' && brandPartnerName ? `Paid partnership with ${brandPartnerName}`
                : disclosureType === 'paid_partnership' ? 'Paid partnership'
                : disclosureType === 'sponsored_ad' || disclosureType === 'sponsored' ? 'Sponsored content'
                : disclosureType === 'own_promotion' ? 'Own brand / self-promotion'
                : disclosureType === 'gifted' ? 'Gifted product'
                : disclosureType === 'affiliate' ? 'Affiliate disclosure'
                : 'Promotional content'}
            </span>
          </div>
          {commercialDisclosure?.promoCode && <span className="pc-pill pc-mono">Code: {commercialDisclosure.promoCode}</span>}
        </div>
      )}

      {(commercialDisclosure?.productTag || commercialLink) && (
        <div className="pc-note pc-note-link">
          <div className="pc-note-main">
            <Tag aria-hidden="true" />
            <span>{commercialDisclosure?.productTag || commercialDisclosure?.affiliateLabel || 'Featured partner link'}</span>
          </div>
          {commercialLink && (
            <a
              className="pc-linkbtn"
              href={commercialLink.href}
              target={commercialLink.internal ? undefined : '_blank'}
              rel={commercialLink.internal ? undefined : 'noopener noreferrer sponsored'}
              onClick={(e) => {
                e.stopPropagation();
                if (commercialDisclosure?.affiliateLinkId && uid) {
                  loadCreatorEarningsService()
                    .then((creatorEarningsService) => callService(creatorEarningsService.trackAffiliateConversion, commercialDisclosure.affiliateLinkId, 'click'))
                    .catch(() => __log.warn('Affiliate click tracking failed'));
                }
                if (commercialLink.internal && typeof navigate === 'function') { e.preventDefault(); navigate(commercialLink.href); }
              }}
            >
              <span>{commercialCtaLabel}</span>
              <ExternalLink aria-hidden="true" />
              {!commercialLink.internal && <span className="pc-sr"> (opens in a new tab)</span>}
            </a>
          )}
        </div>
      )}

      {(isSponsored || isAdOnly) && (adDetails || (isAd && ctaTarget)) && (
        <div className="pc-note pc-note-link">
          <div className="pc-note-main">
            <ShoppingBag aria-hidden="true" />
            <span>{adDetails?.title || post.title || (isAdOnly ? 'Promoted Ad' : 'Sponsored')}</span>
          </div>
          {ctaTarget && (
            <a
              className="pc-cta"
              href={ctaTarget.href}
              target={ctaTarget.internal ? undefined : '_blank'}
              rel={ctaTarget.internal ? undefined : 'noopener noreferrer sponsored'}
              onClick={(e) => {
                e.stopPropagation();
                if (activeCampaignId && uid) {
                  loadAdvertisingService()
                    .then((advertisingService) => Promise.all([
                      callService(advertisingService.recordAdDeliveryEvent, { campaignId: activeCampaignId, eventType: 'click', placement: 'home' }),
                      callService(advertisingService.trackAdConversion, { campaignId: activeCampaignId, eventType: 'click' }),
                    ]))
                    .catch(() => __log.warn('Ad click tracking failed'));
                }
                if (ctaTarget.internal && typeof navigate === 'function') { e.preventDefault(); navigate(ctaTarget.href); }
              }}
            >
              <span>{ctaText}</span>
              <ExternalLink aria-hidden="true" />
              {!ctaTarget.internal && <span className="pc-sr"> (opens in a new tab)</span>}
            </a>
          )}
        </div>
      )}

      {/* REPOST */}
      {isRepost && (
        <div className="pc-repost-ctx">
          <RefreshCw aria-hidden="true" />
          <span>{authorName} reposted{post.originalAuthorName ? ` ${post.originalAuthorName}'s post` : ' a post'}</span>
        </div>
      )}
      {isRepost && (
        <div className="pc-embed">
          <div className="flex items-center gap-2">
            <LazyImage src={userService.getAvatarUrl(post.originalAuthorId, post.originalAuthorName, null)} alt="" className="w-6 h-6 rounded-full object-cover" />
            <span style={{ color: tokens.text, fontSize: 13, fontWeight: 650 }}>{post.originalAuthorName || resolveActorName([], post.originalAuthorId)}</span>
          </div>
          {post.originalContent && (
            <p className="whitespace-pre-line break-words" style={{ color: tokens.text, fontSize: 14, margin: '8px 0 0' }}>
              <RichText text={post.originalContent} onNavigate={navigate} stopPropagation />
            </p>
          )}
          {post.originalMedia?.length > 0 && (
            <LazyImage src={post.originalMedia[0]?.url || post.originalMedia[0]?.thumbnail} alt="" loading="lazy" />
          )}
          {post.originalPostId && (
            <button type="button" className="pc-linkbtn" onClick={() => go(`/post/${encodeURIComponent(post.originalPostId)}`)}>View original post</button>
          )}
        </div>
      )}

      {/* CONTENT */}
      {isTextOnly && <TextCard content={post.content} tokens={tokens} isDark={isDark} postId={postId} onAnalytics={handleAnalytics} onNavigate={navigate} />}
      {!isRepost && !isTextOnly && post.content && (
        <p className="pc-body"><RichText text={post.content} onNavigate={navigate} stopPropagation /></p>
      )}
      {hashtags.length > 0 && (
        <div className="pc-tags">
          {hashtags.map((tag) => (
            <button key={tag} type="button" onClick={(e) => { e.stopPropagation(); go(`/search?q=${encodeURIComponent(`#${tag}`)}`); }}>#{tag}</button>
          ))}
        </div>
      )}

      {/* MEDIA */}
      <div className="pc-media">
        <div className={cn(sensitiveBlocked && 'pc-blurred')} {...mediaBlurProps}>
          {isImage && (
            <ImageCard
              images={post.media}
              onDoubleTap={canReact ? handleEnsureLiked : undefined}
              onLike={canReact ? handleChildImageLike : undefined}
              onSave={canSave ? handleChildImageSave : undefined}
              onReport={handleReportImage}
              onShare={canShare ? handleChildImageShare : undefined}
              postId={postId}
              onAnalytics={handleAnalytics}
              disableReactions={!canReact}
              disableSave={!canSave}
              disableShare={!canShare}
              disableDownload={!canDownload}
            />
          )}
          {isVideo && (
            <VideoCard
              src={post.media?.[0]?.url || post.videoUrl || post.video?.url}
              poster={post.media?.[0]?.thumbnailUrl || post.media?.[0]?.thumbnail || post.thumbnailUrl || post.video?.thumbnail}
              muxPlaybackId={post.muxPlaybackId || post.media?.[0]?.muxPlaybackId || null}
              playbackPolicy={post.playbackPolicy || post.media?.[0]?.playbackPolicy || null}
              canonicalPostId={post.canonicalPostId || postId}
              onOpenSparks={typeof navigate === 'function' ? handleOpenSparks : undefined}
              onShare={canShare ? handleChildImageShare : undefined}
              onOpenDetails={typeof navigate === 'function' ? () => go(`/post/${encodeURIComponent(post.canonicalPostId || postId)}`) : undefined}
              isVisible={isVisible && !sensitiveBlocked}
              onDoubleTap={canReact ? handleVideoDoubleTap : undefined}
              postId={postId}
              currentUser={currentUser}
              onAnalytics={handleAnalytics}
            />
          )}
        </div>
        {sensitiveBlocked && (
          <div className="pc-reveal" role="group" aria-label="Sensitive content warning">
            <ShieldAlert aria-hidden="true" />
            <p>{safetyMeta?.contentWarning || 'Sensitive content'}</p>
            <button type="button" onClick={(e) => { e.stopPropagation(); setSensitiveRevealed(true); }}>
              <Eye aria-hidden="true" />
              <span>Show content</span>
            </button>
          </div>
        )}
      </div>

      {(isAudio || isPoll || isQuestion || isEvent || isLink) && (
        <Suspense fallback={<div className="pc-skel pc-pulse" style={{ height: 84, borderRadius: 14, marginTop: 8 }} aria-hidden="true" />}>
          {isAudio && (
            <div className="pc-subcard">
              <AudioCard
                audio={{
                  ...(post.audio || {}),
                  ...(post.media?.[0] || {}),
                  url: post.media?.[0]?.url || post.audio?.url,
                  name: post.audio?.title || post.media?.[0]?.title || post.media?.[0]?.name || 'Untitled Audio',
                  coverUrl: post.media?.[0]?.coverUrl || post.audio?.coverUrl || post.thumbnailUrl || null,
                }}
                isVisible={isVisible}
                tokens={tokens}
                postId={postId}
                authorName={post.authorName}
              />
            </div>
          )}
          {isPoll && (
            <div className="pc-subcard">
              <PollCard
                poll={pollWithVote}
                postId={postId}
                currentUser={currentUser}
                tokens={tokens}
                isPollClosed={Boolean(pollWithVote?.isClosed || pollWithVote?.closed)}
                onVote={handlePollVote}
                onAnalytics={handleAnalytics}
              />
            </div>
          )}
          {isQuestion && (
            <div className="pc-subcard">
              <QuestionCard
                question={questionWithVotes}
                postId={postId}
                currentUser={currentUser}
                tokens={tokens}
                isAuthor={isAuthor}
                answers={questionWithVotes?.answers || []}
                userReputation={typeof authUserProfile?.reputation === 'number' ? authUserProfile.reputation : (typeof currentUser?.reputation === 'number' ? currentUser.reputation : null)}
                onSubmitAnswer={handleAddAnswer}
                onVote={handleAnswerVote}
                onMarkBest={handleMarkBest}
                onEditAnswer={handleEditAnswer}
                onDeleteAnswer={handleDeleteAnswer}
                onReport={handleReportAnswer}
              />
            </div>
          )}
          {isEvent && (
            <div className="pc-subcard">
              <EventCard
                event={eventStatsOverride ? { ...post.event, stats: eventStatsOverride } : post.event}
                currentUser={currentUser}
                tokens={tokens}
                userStatus={eventUserStatus}
                onRSVP={post.event?.id && post.event?.rsvpEnabled !== false && linkedEventExists !== false ? handleEventRSVP : undefined}
                hostName={post.authorName}
                hostUsername={post.authorUsername}
                hostVerified={isVerified}
                onOpenEvent={post.event?.id && linkedEventExists !== false ? () => go(`/event/${encodeURIComponent(post.event.id)}`) : undefined}
              />
            </div>
          )}
          {isLink && <LinkCard link={normalizedLink} tokens={tokens} postId={postId} onAnalytics={handleAnalytics} />}
        </Suspense>
      )}

      {(safetyMeta?.captionsText || safetyMeta?.transcriptText) && (
        <div className="pc-transcript">
          <button type="button" className="pc-transcript-toggle" aria-expanded={showTranscript} onClick={(e) => { e.stopPropagation(); setShowTranscript((prev) => !prev); }}>
            <FileText aria-hidden="true" />
            <span>{showTranscript ? 'Hide captions & transcript' : 'Show captions & transcript'}</span>
          </button>
          {showTranscript && (
            <div className="pc-transcript-body">
              {safetyMeta.captionsText && <p style={{ margin: 0 }}>{safetyMeta.captionsText}</p>}
              {safetyMeta.transcriptText && <p style={{ margin: '6px 0 0', color: 'var(--pc-text2)' }}>{safetyMeta.transcriptText}</p>}
            </div>
          )}
        </div>
      )}

      {canComment && (
        <InlineComments postId={postId} totalComments={engagement.commentCount} onViewAll={handleInlineViewAllComments} isVisible={isVisible} currentUser={currentUser} />
      )}

      {/* ENGAGEMENT SUMMARY: only counts the post actually has */}
      {(hasSummary || isAuthor) && (
        <div className="pc-summary">
          <div className="pc-summary-stats">
            {typeof engagement.likeCount === 'number' && engagement.likeCount > 0 && <span><Heart aria-hidden="true" />{plural(engagement.likeCount, 'like', 'likes')}</span>}
            {typeof engagement.commentCount === 'number' && engagement.commentCount > 0 && <span>{plural(engagement.commentCount, 'comment', 'comments')}</span>}
            {typeof engagement.shareCount === 'number' && engagement.shareCount > 0 && <span>{plural(engagement.shareCount, 'share', 'shares')}</span>}
            {typeof engagement.saveCount === 'number' && engagement.saveCount > 0 && <span><Bookmark aria-hidden="true" />{plural(engagement.saveCount, 'save', 'saves')}</span>}
            {typeof engagement.giftCount === 'number' && engagement.giftCount > 0 && <span>{plural(engagement.giftCount, 'gift', 'gifts')}</span>}
          </div>
          {isAuthor && (
            <button
              type="button"
              className="pc-analytics-toggle"
              aria-expanded={ui.showAnalytics}
              onClick={(e) => {
                e.stopPropagation();
                setUi((prev) => ({ ...prev, showAnalytics: !prev.showAnalytics }));
              }}
            >
              <BarChart3 aria-hidden="true" />
              <span>Analytics</span>
            </button>
          )}
        </div>
      )}

      <AnimatePresence initial={false}>
        {ui.showAnalytics && isAuthor && (
          <motion.div initial={prefersReducedMotion ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} style={{ overflow: 'hidden' }}>
            <div className="pc-analytics" role="region" aria-label="Post analytics" aria-busy={analyticsLoading || undefined}>
              {analyticsLoading ? (
                <div aria-live="polite">
                  <span className="pc-sr">Loading analytics</span>
                  {[0, 1, 2, 3].map((i) => <span key={i} className="pc-skel pc-pulse" style={{ margin: '8px 0', width: `${70 - i * 8}%` }} />)}
                </div>
              ) : postAnalytics && !analyticsError ? (
                [['Views', postAnalytics.totalViews], ['Likes', postAnalytics.totalLikes], ['Comments', postAnalytics.totalComments], ['Shares', postAnalytics.totalShares]].map(([label, value]) => (
                  <div key={label} className="pc-analytics-row"><span>{label}</span><b>{typeof value === 'number' ? value.toLocaleString() : '—'}</b></div>
                ))
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Analytics unavailable</span>
                  <button
                    type="button"
                    className="pc-linkbtn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAnalyticsNonce((n) => n + 1);
                    }}
                  >
                    <RefreshCw aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ACTIONS */}
      <div className="pc-actions" role="group" aria-label="Post actions">
        {canReact && (
          <button
            type="button"
            ref={likeButtonRef}
            className="pc-act"
            data-kind="like"
            data-holding={isHoldingLike ? 'true' : undefined}
            onClick={onLikeButtonClick}
            onPointerDown={startLongPress}
            onPointerMove={moveLongPress}
            onPointerUp={cancelLongPress}
            onPointerLeave={cancelLongPress}
            onPointerCancel={cancelLongPress}
            onContextMenu={onLikeContextMenu}
            onKeyDown={onLikeKeyDown}
            title="Tap to like · Hold for reactions"
            aria-label={`${likeLabel}. Hold for reactions`}
            aria-haspopup="menu"
            aria-expanded={ui.showReactionsPicker}
            aria-pressed={engagement.liked}
          >
            {engagement.reaction ? <span className="pc-act-emoji" aria-hidden="true">{engagement.reaction}</span> : <Heart aria-hidden="true" />}
            <span>{REACTION_LABEL_BY_EMOJI[engagement.reaction] || (engagement.liked ? 'Liked' : 'Like')}</span>
          </button>
        )}
        {canComment && (
          <button type="button" className="pc-act" onClick={(e) => { e.stopPropagation(); onOpenComments?.(post); }} aria-label={typeof engagement.commentCount === 'number' && engagement.commentCount > 0 ? `Comment, ${plural(engagement.commentCount, 'comment', 'comments')}` : 'Comment'}>
            <MessageCircle aria-hidden="true" />
            <span>Comment</span>
          </button>
        )}
        {canShare && (
          <button type="button" className="pc-act" onClick={(e) => { e.stopPropagation(); handleShare(); }} aria-label={typeof engagement.shareCount === 'number' && engagement.shareCount > 0 ? `Share, ${plural(engagement.shareCount, 'share', 'shares')}` : 'Share'}>
            <Share2 aria-hidden="true" />
            <span>Share</span>
          </button>
        )}
        {canSave && (
          <button type="button" className="pc-act" data-kind="save" onClick={(e) => { e.stopPropagation(); handleSave(); }} aria-label={engagement.saved ? 'Remove from saved' : 'Save post'} aria-pressed={engagement.saved}>
            <Bookmark aria-hidden="true" />
            <span>{engagement.saved ? 'Saved' : 'Save'}</span>
          </button>
        )}
        {canGift && (
          <button type="button" className="pc-act" onClick={(e) => { e.stopPropagation(); openOverlay('gift'); }} disabled={ui.giftLoading} aria-haspopup="dialog" aria-label="Send a gift">
            <Gift aria-hidden="true" />
            <span>Gift</span>
          </button>
        )}
      </div>

      {/* OVERLAYS */}
      <AnimatePresence>
        {ui.showHeartBurst && (
          <DoubleTapHeart position={ui.tapPosition} onFinish={() => setUi((prev) => ({ ...prev, showHeartBurst: false }))} prefersReducedMotion={prefersReducedMotion} />
        )}
        {ui.showReactionsPicker && canReact && (
          <CardReactionsPicker onSelect={handleReactionSelect} onClose={closeReactionsPicker} theme={theme} targetRect={reactionsTargetRect} currentReaction={engagement.reaction} />
        )}
        {ui.showShareSheet && canShare && (
          <CardShareSheet
            url={shareUrl}
            content={post.content?.substring(0, 100) || 'Check out this post'}
            onClose={closeShareSheet}
            onShared={() => {
              if (uid && firestoreService.hasUserSharedPost?.(postId, uid) && lastCommittedShareRef.current) return;
              if (lastCommittedShareRef.current && Date.now() - lastCommittedShareRef.current.at < 60000) return;
              const nextShareCount = engagementRef.current.shareCount == null ? 1 : engagementRef.current.shareCount + 1;
              lastCommittedShareRef.current = { count: nextShareCount, mode: 'min', at: Date.now() };
              dispatchGuardedStats({ shares: nextShareCount });
              if (typeof countersManager?.seedCachedCounts === 'function') {
                countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: { shares: nextShareCount } });
              }
              if (uid) {
                patchWarmFeedPost(uid, postId, (p) => ({
                  ...p,
                  stats: { ...(p.stats || {}), shares: nextShareCount },
                }));
              }
            }}
            onShareRollback={() => {
              const committed = lastCommittedShareRef.current;
              if (!committed) return;
              lastCommittedShareRef.current = null;
              const rolledBack = Math.max(0, (committed.count || 1) - 1);
              dispatch({ type: 'UPDATE_STATS', payload: { shares: rolledBack } });
              if (typeof countersManager?.seedCachedCounts === 'function') {
                countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: { shares: rolledBack } });
              }
              if (uid) {
                patchWarmFeedPost(uid, postId, (p) => ({
                  ...p,
                  stats: { ...(p.stats || {}), shares: rolledBack },
                }));
              }
            }}
            theme={theme}
            postId={postId}
            postData={post}
            isCreator={isCreator}
            hasMedia={hasMedia}
            navigate={navigate}
            currentUser={currentUser}
            allowRepost={canRepost}
            allowDownload={canDownload}
            allowStory={canStory}
            allowPromote={canPromote}
          />
        )}
        {ui.showGiftPicker && (
          <CardGiftPicker
            tokens={tokens}
            theme={theme}
            balance={ui.giftBalance}
            sending={ui.giftLoading}
            onClose={closeGiftPicker}
            onSelect={handleSendGift}
          />
        )}
      </AnimatePresence>
    </motion.article>
  );
}

/* ── 11. Gift picker ───────────────────────────────────────────────────── */
// Balance: undefined = still loading (send disabled), null = unavailable (the server decides),
// number = confirmed. The client never treats an unknown balance as proof of affordability.
const CardGiftPicker = ({ onSelect, onClose, sending, balance, theme }) => {
  const sheetRef = useRef(null);
  const [selected, setSelected] = useState(VIRTUAL_GIFTS[0]);
  useBodyScrollLock();
  useDialogA11y(sheetRef, sending ? undefined : onClose);
  const balanceLoading = balance === undefined;
  const balanceKnown = typeof balance === 'number';
  const canAfford = balanceKnown ? balance >= selected.coins : true;
  const disabled = sending || balanceLoading || !canAfford;

  return createPortal(
    <motion.div
      data-pc-theme={theme}
      className="pc-overlay"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget && !sending) onClose(); }}
    >
      <motion.div
        ref={sheetRef}
        className="pc-sheet"
        initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }}
        transition={{ type: 'spring', damping: 28, stiffness: 320 }}
        onClick={(e) => e.stopPropagation()}
        tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="pc-gift-title" aria-busy={sending || undefined}
      >
        <div className="pc-grab" aria-hidden="true" />
        <div className="pc-sheet-head">
          <h2 id="pc-gift-title">Send a gift</h2>
          <button type="button" className="pc-icon-btn" onClick={onClose} disabled={sending} aria-label="Close gift picker"><X aria-hidden="true" /></button>
        </div>
        <div className="pc-balance" aria-live="polite">
          <span>Your balance</span>
          {balanceLoading ? (
            <span className="pc-skel pc-pulse" style={{ width: 56, display: 'inline-block' }}><span className="pc-sr">Checking balance</span></span>
          ) : (
            <b><Coins aria-hidden="true" />{balanceKnown ? balance.toLocaleString() : 'Unavailable'}</b>
          )}
        </div>
        <div className="pc-gift-grid" role="radiogroup" aria-label="Gifts">
          {VIRTUAL_GIFTS.map((gift) => (
            <button
              key={gift.type}
              type="button"
              role="radio"
              aria-checked={selected.type === gift.type}
              className="pc-gift"
              onClick={() => setSelected(gift)}
            >
              <span style={{ fontSize: 26, lineHeight: 1.2 }} aria-hidden="true">{gift.emoji}</span>
              <b>{gift.name}</b>
              <em>{gift.coins}<Coins aria-hidden="true" /><span className="pc-sr"> coins</span></em>
            </button>
          ))}
        </div>
        <button type="button" className="pc-primary" disabled={disabled} onClick={() => onSelect(selected.type)}>
          {sending ? 'Sending…' : balanceLoading ? 'Checking balance…' : canAfford ? `Send ${selected.name}` : 'Not enough coins'}
        </button>
        {balance === null && <p className="pc-hint">Your balance could not be checked. We will confirm it when you send.</p>}
      </motion.div>
    </motion.div>,
    document.body
  );
};

/** Skeleton with the card's real geometry, for feeds that want a placeholder before data arrives. */
export const PostCardSkeleton = ({ theme = 'dark' }) => (
  <div data-pc-theme={theme === 'dark' || theme === 'midnight' ? 'dark' : 'light'} className="pc-card" aria-hidden="true">
    <div className="pc-head">
      <span className="pc-avatar pc-pulse" style={{ display: 'block' }} />
      <div className="pc-id">
        <span className="pc-skel pc-pulse" style={{ width: '45%', marginTop: 6 }} />
        <span className="pc-skel pc-pulse" style={{ width: '30%', marginTop: 8 }} />
      </div>
    </div>
    <div style={{ padding: '4px 14px 14px' }}>
      <span className="pc-skel pc-pulse" style={{ width: '92%', marginBottom: 8 }} />
      <span className="pc-skel pc-pulse" style={{ width: '70%', marginBottom: 14 }} />
      <span className="pc-skel pc-pulse" style={{ height: 180, borderRadius: 16 }} />
    </div>
    <div className="pc-actions" style={{ minHeight: 58 }} />
  </div>
);

function PostCardRouterBridge(props) {
  const routerNavigate = useNavigate();
  const effectiveNavigate = typeof props.navigate === 'function' ? props.navigate : routerNavigate;
  return <PostCardContent {...props} navigate={effectiveNavigate} />;
}

/**
 * Default export. The content is keyed by post and viewer, so a card that is recycled for another post or
 * another account starts from a clean slate (see the lifecycle contract at the top of this file).
 */
export default function PostCard(props) {
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const inRouter = useInRouterContext();
  const { post, currentUser } = props;
  if (!post || !post.id) return null;
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const identityKey = `${post.id}:${currentUser?.uid || 'anon'}`;
  const useBridge = inRouter && typeof props.navigate !== 'function';
  return (
    <PostErrorBoundary key={identityKey} onRetry={props.onRetry} theme={isDark ? 'dark' : 'light'}>
      {useBridge ? (
        <PostCardRouterBridge key={identityKey} {...props} />
      ) : (
        <PostCardContent key={identityKey} {...props} />
      )}
    </PostErrorBoundary>
  );
}
