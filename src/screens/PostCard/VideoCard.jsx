import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
// src/screens/PostCard/VideoCard.jsx

import React, {
  useState, useEffect, useRef, useCallback, useReducer, useMemo
} from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Play, Pause, Volume2, VolumeX, Maximize2, Minimize2, Settings, Share2, Info, ArrowUp, ArrowDown, Sparkles, RefreshCw } from "lucide-react";
import { FaHeart } from 'react-icons/fa6';
import levelSystemService from '../../services/levelSystemService';
import { tokens, BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useHlsVideo } from '../../hooks/useHlsVideo.js';
import { getAdaptiveTuning, getDeviceCapabilities } from '../../utils/deviceCapabilities.js';

// 1. GLOBAL FEED SCHEDULER (event‑driven, no polling, with cleanup)
class FeedEventBus {
  constructor() {
    this.listeners = new Map();
  }
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }
  off(event, fn) {
    const arr = this.listeners.get(event);
    if (arr) this.listeners.set(event, arr.filter(f => f !== fn));
  }
  emit(event, data) {
    this.listeners.get(event)?.forEach(fn => fn(data));
  }
}

class FeedScheduler {
  constructor() {
    if (FeedScheduler.instance) return FeedScheduler.instance;
    this.bus = new FeedEventBus();
    this.registry = new Map();      // postId -> { ref, element, priority, state, ratio }
    this.postIds = [];              // ordered list for O(1) index lookup
    this.activeId = null;
    this.globalMuted = false;
    this.preloadCache = new Map();   // url -> video element
    this.maxPreload = 2;
    FeedScheduler.instance = this;
  }

  _canPreload() {
    try {
      const tuning = getAdaptiveTuning();
      const caps = getDeviceCapabilities();
      return !(tuning.isLiteMode || caps.saveData || caps.networkQuality === 'poor');
    } catch {
      return true;
    }
  }

  _boostPreload(postId) {
    if (!this._canPreload()) return;
    const entry = this.registry.get(postId);
    entry?.preloadUrls?.forEach(url => this._preloadURL(url, 'metadata'));
  }

  register(postId, videoRef, element, preloadUrls = [], callbacks = {}) {
    const state = 'IDLE';
    const ratio = 0;
    this.registry.set(postId, {
      ref: videoRef,
      element,
      preloadUrls,
      state,
      ratio,
      onCardMuted: typeof callbacks?.onCardMuted === 'function' ? callbacks.onCardMuted : null,
    });
    this.postIds.push(postId);
    if (this._canPreload()) {
      preloadUrls.slice(0, 1).forEach((url) => this._preloadURL(url, 'metadata'));
    }
    this._observeElement(element, postId);
    return true;
  }

  unregister(postId) {
    const entry = this.registry.get(postId);
    entry?.observer?.disconnect();
    this.registry.delete(postId);
    const idx = this.postIds.indexOf(postId);
    if (idx !== -1) this.postIds.splice(idx, 1);
  }

  _observeElement(element, postId) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach(entry => {
          const ratio = entry.intersectionRatio;
          let newState = 'DESTROYED';
          if (ratio >= 0.75) newState = 'VISIBLE';
          else if (ratio >= 0.5) newState = 'NEAR_VISIBLE';
          else if (ratio >= 0.1) newState = 'PREFETCH';
          else if (ratio > 0) newState = 'BACKGROUND';
          else newState = 'FROZEN';
          this._updateState(postId, newState, ratio);
        });
      },
      { threshold: [0, 0.1, 0.5, 0.75, 1] }
    );
    observer.observe(element);
    const entry = this.registry.get(postId);
    if (entry) entry.observer = observer;
  }

  _updateState(postId, newState, ratio) {
    const entry = this.registry.get(postId);
    if (!entry || entry.state === newState) return;
    entry.state = newState;
    entry.ratio = ratio;
    if (newState === 'VISIBLE') {
      // highest ratio wins
      let bestId = postId;
      let bestRatio = ratio;
      for (const [id, data] of this.registry.entries()) {
        if (data.state === 'VISIBLE' && data.ratio > bestRatio) {
          bestId = id;
          bestRatio = data.ratio;
        }
      }
      if (bestId === postId) this.setActive(postId);
    } else if (newState === 'FROZEN' || newState === 'DESTROYED') {
      if (this.activeId === postId) this.clearActive();
      entry.ref.current?.pause();
      if (newState === 'DESTROYED') {
        entry.ref.current?.load(); // free memory
      }
    } else if (newState === 'PREFETCH') {
      entry.preloadUrls.forEach(url => this._preloadURL(url, 'metadata'));
    }
    this.bus.emit('stateChanged', { postId, state: newState });
  }

  setActive(postId) {
    if (this.activeId === postId) return;
    if (this.activeId) {
      const prev = this.registry.get(this.activeId);
      prev?.ref.current?.pause();
    }
    const curr = this.registry.get(postId);
    if (curr?.ref.current && !curr.ref.current.paused) {
      // already playing? avoid double play
    } else if (curr?.ref.current) {
      curr.ref.current.muted = this.globalMuted;
      curr.ref.current.play().catch((err) => {
        const msg = String(err?.message || '').toLowerCase();
        const isAutoplayBlocked =
          err?.name === 'NotAllowedError' ||
          msg.includes('notallowed') ||
          msg.includes('user did not interact');
        if (isAutoplayBlocked && curr.ref.current && !curr.ref.current.muted) {
          curr.ref.current.muted = true;
          curr.onCardMuted?.(true);
          curr.ref.current.play().catch((retryErr) => __log.warn(retryErr));
          return;
        }
        __log.warn(err);
      });
    }
    this.activeId = postId;
    this.bus.emit('activeChanged', postId);
  }

  clearActive() {
    if (this.activeId) {
      const curr = this.registry.get(this.activeId);
      curr?.ref.current?.pause();
      this.activeId = null;
      this.bus.emit('activeChanged', null);
    }
  }

  setGlobalMuted(muted) {
    this.globalMuted = muted;
    if (this.activeId) {
      const active = this.registry.get(this.activeId);
      if (active?.ref.current) active.ref.current.muted = muted;
    }
    this.bus.emit('muteChanged', muted);
  }

  _preloadURL(url, preloadType = 'metadata') {
    if (!url || this.preloadCache.has(url) || !this._canPreload()) return;
    // Never preload HLS manifests or Mux stream URLs in a raw <video> element;
    // signed Mux streams require tokenized HLS attachment via useHlsVideo.
    if (/\.m3u8(\?|$)/i.test(url) || url.includes('stream.mux.com/')) return;
    if (this.preloadCache.size >= this.maxPreload) {
      const oldest = this.preloadCache.keys().next().value;
      const oldVideo = this.preloadCache.get(oldest);
      if (oldVideo) {
        oldVideo.pause();
        oldVideo.removeAttribute('src');
        oldVideo.load();
      }
      this.preloadCache.delete(oldest);
    }
    const video = document.createElement('video');
    video.preload = preloadType === 'auto' ? 'metadata' : preloadType;
    video.src = url;
    video.load();
    this.preloadCache.set(url, video);
  }

  subscribe(event, callback) {
    this.bus.on(event, callback);
    return () => this.bus.off(event, callback);
  }

  destroy() {
    for (const { observer } of this.registry.values()) observer?.disconnect();
    for (const video of this.preloadCache.values()) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    this.preloadCache.clear();
    this.registry.clear();
    this.postIds = [];
    this.bus = null;
    FeedScheduler.instance = null;
  }
}

const feedScheduler = new FeedScheduler();

// 2. GLOBAL GESTURE MANAGER (respects active card, with cleanup)
class GestureOrchestrator {
  constructor() {
    if (GestureOrchestrator.instance) return GestureOrchestrator.instance;
    this.callbacks = new Map(); // postId -> { onTouchStart, onTouchMove, onTouchEnd }
    this.activeCardId = null;
    this._touchStartHandler = this._onTouchStart.bind(this);
    this._touchMoveHandler = this._onTouchMove.bind(this);
    this._touchEndHandler = this._onTouchEnd.bind(this);
    if (typeof window !== 'undefined') {
      window.addEventListener('touchstart', this._touchStartHandler);
      window.addEventListener('touchmove', this._touchMoveHandler);
      window.addEventListener('touchend', this._touchEndHandler);
    }
    feedScheduler.subscribe('activeChanged', (id) => { this.activeCardId = id; });
    GestureOrchestrator.instance = this;
  }

  _onTouchStart(e) {
    const cb = this.callbacks.get(this.activeCardId);
    cb?.onTouchStart(e);
  }
  _onTouchMove(e) {
    const cb = this.callbacks.get(this.activeCardId);
    cb?.onTouchMove(e);
  }
  _onTouchEnd(e) {
    const cb = this.callbacks.get(this.activeCardId);
    cb?.onTouchEnd(e);
  }

  register(postId, callbacks) {
    this.callbacks.set(postId, callbacks);
  }
  unregister(postId) {
    this.callbacks.delete(postId);
  }
  destroy() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('touchstart', this._touchStartHandler);
      window.removeEventListener('touchmove', this._touchMoveHandler);
      window.removeEventListener('touchend', this._touchEndHandler);
    }
    this.callbacks.clear();
    GestureOrchestrator.instance = null;
  }
}

const gestureOrchestrator = new GestureOrchestrator();

// 3. HELPERS & CONSTANTS (moved outside component)
const formatTime = (sec) => {
  if (!sec || isNaN(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

const haptic = (pattern = 10) => navigator.vibrate?.(pattern);

const ARVDOUL_GRADIENT = BRAND_GRADIENT;
const ARVDOUL_ACTIVE_RING = '0 0 0 1px rgba(255,255,255,0.22), 0 16px 36px -10px rgba(3,7,27,0.62)';
const SPEEDS = [0.5, 1, 1.25, 1.5, 2];
const EMPTY_QUALITIES = [];
const EMPTY_URLS = [];

const VIDEO_STATES = {
  IDLE: 'IDLE',
  PRELOADING: 'PRELOADING',
  READY: 'READY',
  PLAYING: 'PLAYING',
  BUFFERING: 'BUFFERING',
  SEEKING: 'SEEKING',
  PAUSED: 'PAUSED',
  HIDDEN: 'HIDDEN',
  FROZEN: 'FROZEN',
  DESTROYED: 'DESTROYED',
  ERROR: 'ERROR'
};

const isLowEndDevice = () => {
  if (typeof navigator === 'undefined') return false;
  const memory = navigator.deviceMemory || 4;
  const cores = navigator.hardwareConcurrency || 4;
  return memory <= 2 || cores <= 2;
};
const REDUCED_EFFECTS = isLowEndDevice();

// GestureHint component (defined once)
const GestureHint = ({ type }) => {
  const icons = { share: <Share2 className="w-5 h-5" />, details: <Info className="w-5 h-5" />, next: <ArrowUp className="w-5 h-5" />, prev: <ArrowDown className="w-5 h-5" /> };
  const labels = { share: 'Share', details: 'Details', next: 'Next Video', prev: 'Previous Video' };
  return (
    <div className="absolute bottom-24 left-1/2 -translate-x-1/2 bg-black/60 backdrop-blur rounded-full px-4 py-2 text-onmedia text-sm flex items-center gap-2 animate-fade-in-out z-50">
      {icons[type]} {labels[type]}
    </div>
  );
};

// 4. MAIN COMPONENT
const VideoCard = React.memo(({
  src,
  qualities = EMPTY_QUALITIES,
  poster,
  muxPlaybackId = null,
  playbackPolicy = null,
  canonicalPostId = null,
  onDoubleTap,
  onShare,
  onOpenDetails,
  onOpenSparks,
  onNext,
  onPrev,
  postId,
  nextVideoUrls = EMPTY_URLS,
  prevVideoUrl = null,
  onAnalytics,
  currentUser,
  isVisible = true,
}) => {
  // DOM refs
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const controlsTimer = useRef(null);
  const stallTimer = useRef(null);
  const analyticsQueue = useRef([]);
  const analyticsTimer = useRef(null);
  const qualitySwitchTimeoutId = useRef(null);
  const gestureLongPressTimer = useRef(null);
  const analyticsMaxSize = 500;
  const sessionKey = `arvdoul_video_${postId}`;
  const [isDraggingSeek, setIsDraggingSeek] = useState(false);
  const [dragProgress, setDragProgress] = useState(0);
  const seekRaf = useRef(null);

  // State machine
  const [videoState, dispatchState] = useReducer((state, action) => {
    switch (action.type) {
      case 'PLAY': return VIDEO_STATES.PLAYING;
      case 'PAUSE': return VIDEO_STATES.PAUSED;
      case 'BUFFER': return VIDEO_STATES.BUFFERING;
      case 'PLAYING_AGAIN': return VIDEO_STATES.PLAYING;
      case 'SEEK_START': return VIDEO_STATES.SEEKING;
      case 'SEEK_END': return VIDEO_STATES.PLAYING;
      case 'HIDE': return VIDEO_STATES.HIDDEN;
      case 'FREEZE': return VIDEO_STATES.FROZEN;
      case 'ERROR': return VIDEO_STATES.ERROR;
      case 'RESET': return VIDEO_STATES.IDLE;
      default: return state;
    }
  }, VIDEO_STATES.IDLE);

  // UI state
  const [showControls, setShowControls] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [selectedQuality, setSelectedQuality] = useState(() => qualities?.[0]?.label || 'auto');
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(() => feedScheduler.globalMuted);
  const [isActive, setIsActive] = useState(false);
  const [tapPosition, setTapPosition] = useState({ x: 0, y: 0 });
  const [showHeartBurst, setShowHeartBurst] = useState(false);
  const [gestureHint, setGestureHint] = useState(null);
  const [naturalAspect, setNaturalAspect] = useState(null);

  const lastWatchMilestone = useRef(0); // 0, 25, 50, 75, 100
  const telemetryRef = useRef({ startupDelay: 0, droppedFrames: 0, bufferingEvents: 0 });
  const isPlayingLock = useRef(false);

  const hlsVideoMeta = useMemo(() => ({
    id: canonicalPostId || postId,
    canonicalPostId: canonicalPostId || postId,
    muxPlaybackId,
    playbackPolicy,
    url: src,
    videoUrl: src,
    poster,
    thumbnailUrl: poster,
  }), [canonicalPostId, postId, muxPlaybackId, playbackPolicy, src, poster]);

  const {
    isBuffering: hlsBuffering,
    error: hlsError,
    qualityLevels: hlsQualityLevels,
    currentLevel: currentHlsLevel,
    setQualityLevel: setHlsQualityLevel,
    thumbnailUrl: resolvedPoster,
    refreshPlaybackUrl,
  } = useHlsVideo({
    videoRef,
    video: hlsVideoMeta,
    signedUrlCacheKey: canonicalPostId || postId,
    quality: selectedQuality,
    enabled: Boolean(qualities.length === 0 && (muxPlaybackId || src)),
  });

  // Session recovery (after metadata loaded)
  const restoreSession = useCallback(() => {
    if (!videoRef.current) return;
    const saved = sessionStorage.getItem(sessionKey);
    if (saved && videoRef.current.duration && videoRef.current.duration !== Infinity) {
      try {
        const { currentTime: savedTime, muted, playbackSpeed: savedSpeed } = JSON.parse(saved);
        videoRef.current.currentTime = Math.min(savedTime, videoRef.current.duration - 0.1);
        videoRef.current.muted = muted;
        videoRef.current.playbackRate = savedSpeed;
        setIsMuted(muted);
        setPlaybackSpeed(savedSpeed);
      } catch (e) {
        __log.warn('Video playback state restore failed', e?.message);
      }
    }
  }, [sessionKey]);

  // Analytics batching + memory limit
  const pushAnalytics = useCallback((event, data) => {
    analyticsQueue.current.push({ event, data, timestamp: Date.now() });
    if (analyticsQueue.current.length > analyticsMaxSize) analyticsQueue.current.shift();
    if (!analyticsTimer.current) {
      analyticsTimer.current = setTimeout(() => {
        onAnalytics?.('batch', { events: analyticsQueue.current });
        analyticsQueue.current = [];
        analyticsTimer.current = null;
      }, 5000);
    }
  }, [onAnalytics]);

  const flushBeacon = useCallback(() => {
    if (analyticsQueue.current.length) {
      // Flush through the real sink (`onAnalytics` -> analyticsService ->
      // metricsService). The previous implementation beaconed to a
      // `REACT_APP_ANALYTICS_ENDPOINT` URL, but no such endpoint exists
      // (Firebase Hosting rewrites everything to index.html), so the queued
      // events were discarded into the void.
      onAnalytics?.('batch', { events: analyticsQueue.current });
      analyticsQueue.current = [];
    }
  }, [onAnalytics]);

  // Visibility change handler (with cleanup)
  const visibilityHandler = useCallback(() => {
    if (document.hidden) {
      if (feedScheduler.activeId === postId) {
        videoRef.current?.pause();
        feedScheduler.clearActive();
      }
      flushBeacon();
    } else {
      // when visible again, scheduler will reactivate based on intersection
    }
  }, [postId, flushBeacon]);

  const onlineHandler = useCallback(() => {
    if (videoRef.current && videoRef.current.error) {
      videoRef.current.load();
      if (feedScheduler.activeId === postId) videoRef.current.play().catch(logIgnored('src/screens/PostCard/VideoCard.jsx:483'));
    }
  }, [postId]);

  // Lifecycle: subscriptions & cleanup
  useEffect(() => {
    const unsubActive = feedScheduler.subscribe('activeChanged', (id) => setIsActive(id === postId));
    const unsubMute = feedScheduler.subscribe('muteChanged', (muted) => {
      setIsMuted(muted);
      if (videoRef.current) videoRef.current.muted = muted;
    });
    window.addEventListener('visibilitychange', visibilityHandler);
    window.addEventListener('online', onlineHandler);
    return () => {
      unsubActive();
      unsubMute();
      window.removeEventListener('visibilitychange', visibilityHandler);
      window.removeEventListener('online', onlineHandler);
      if (analyticsTimer.current) clearTimeout(analyticsTimer.current);
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- teardown must clear the timer that is live now
      if (stallTimer.current) clearTimeout(stallTimer.current);
      if (qualitySwitchTimeoutId.current) clearTimeout(qualitySwitchTimeoutId.current);
      if (seekRaf.current) cancelAnimationFrame(seekRaf.current);
    };
  }, [postId, visibilityHandler, onlineHandler]);

  // Register with scheduler
  useEffect(() => {
    if (!postId || !videoRef.current || !containerRef.current) return;
    const urls = [...nextVideoUrls];
    if (prevVideoUrl) urls.push(prevVideoUrl);
    feedScheduler.register(postId, videoRef, containerRef.current, urls, {
      onCardMuted: () => setIsMuted(true),
    });
    videoRef.current.muted = feedScheduler.globalMuted;
    setIsMuted(feedScheduler.globalMuted);
    return () => feedScheduler.unregister(postId);
  }, [postId, nextVideoUrls, prevVideoUrl]);

  // Honor the feed row's visibility signal: a card that scrolled out of the
  // viewport window must stop playing even if the scheduler has not re-scored it.
  useEffect(() => {
    if (isVisible) return;
    const el = videoRef.current;
    if (!el) return;
    el.pause();
    if (feedScheduler.activeId === postId) feedScheduler.clearActive();
  }, [isVisible, postId]);

  // Play/pause (single call, no duplicate; declared before gestureCallbacks)
  const togglePlay = useCallback(() => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      feedScheduler.setActive(postId);
      // scheduler already calls play, so we don't call again
    } else {
      videoRef.current.pause();
      if (feedScheduler.activeId === postId) feedScheduler.clearActive();
    }
    haptic(5);
  }, [postId]);

  // Gesture registration
  const gestureCallbacks = useMemo(() => ({
    onTouchStart: (e) => {
      const touch = e.touches[0];
      gestureRef.current.startX = touch.clientX;
      gestureRef.current.startY = touch.clientY;
      gestureRef.current.startTime = Date.now();
      gestureLongPressTimer.current = setTimeout(() => {
        pushAnalytics('video_long_press', { postId });
        haptic(15);
      }, 600);
    },
    onTouchMove: (e) => {
      const touch = e.touches[0];
      const dx = Math.abs(touch.clientX - gestureRef.current.startX);
      const dy = Math.abs(touch.clientY - gestureRef.current.startY);
      if (dx > 15 || dy > 15) clearTimeout(gestureLongPressTimer.current);
    },
    onTouchEnd: (e) => {
      clearTimeout(gestureLongPressTimer.current);
      const dx = e.changedTouches[0].clientX - gestureRef.current.startX;
      const dy = e.changedTouches[0].clientY - gestureRef.current.startY;
      const dt = Date.now() - gestureRef.current.startTime;
      const velocity = Math.sqrt(dx * dx + dy * dy) / dt;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      const viewportWidth = window.innerWidth;
      const swipeThresholdX = viewportWidth * 0.1; // 10% of width
      const swipeThresholdY = window.innerHeight * 0.1;

      // Only advertise and act on a swipe when the card was actually given a
      // handler for it. PostCard renders this card without onShare/onOpenDetails/
      // onNext/onPrev, so the hints used to promise an action that never ran.
      if (absX > swipeThresholdX && absY < swipeThresholdY) {
        const horizontalHandler = dx > 0 ? onShare : onOpenDetails;
        if (horizontalHandler) {
          setGestureHint(dx > 0 ? 'share' : 'details');
          setTimeout(() => setGestureHint(null), 800);
          if (dx > 0) { onShare(); pushAnalytics('video_swipe_right_share', { postId }); }
          else { onOpenDetails(postId); pushAnalytics('video_swipe_left_details', { postId }); }
          haptic(10);
          return;
        }
      }
      if (absY > swipeThresholdY && absX < swipeThresholdX) {
        const verticalHandler = dy < 0 ? onNext : onPrev;
        if (verticalHandler) {
          setGestureHint(dy < 0 ? 'next' : 'prev');
          setTimeout(() => setGestureHint(null), 800);
          verticalHandler();
          pushAnalytics(dy < 0 ? 'video_swipe_up_next' : 'video_swipe_down_prev', { postId });
          haptic(10);
          return;
        }
      }
      if (velocity < 0.3 && absX < 10 && absY < 10) {
        togglePlay();
        return;
      }
      if (velocity > 0.5) setShowControls(true);
    }
  }), [postId, onNext, onPrev, onShare, onOpenDetails, pushAnalytics, togglePlay]);

  const gestureRef = useRef({ startX: 0, startY: 0, startTime: 0 });

  useEffect(() => {
    gestureOrchestrator.register(postId, gestureCallbacks);
    return () => gestureOrchestrator.unregister(postId);
  }, [postId, gestureCallbacks]);

  // Video event handlers (no duplicate play, proper state)
  const handlePlay = useCallback(() => {
    if (isPlayingLock.current) return;
    isPlayingLock.current = true;
    dispatchState({ type: 'PLAY' });
    pushAnalytics('video_play', { postId });
  }, [postId, pushAnalytics]);

  const handlePause = useCallback(() => {
    isPlayingLock.current = false;
    dispatchState({ type: 'PAUSE' });
    pushAnalytics('video_pause', { postId });
  }, [postId, pushAnalytics]);

  const handleTimeUpdate = useCallback(() => {
    if (!videoRef.current) return;
    // throttle UI updates to 250ms (reduce rerenders)
    if (performance.now() - (lastTimeUpdate.current || 0) > 250) {
      setCurrentTime(videoRef.current.currentTime);
      lastTimeUpdate.current = performance.now();
    }
    const dur = videoRef.current.duration;
    if (dur && isFinite(dur)) setDuration(dur);
    // watch milestones — fire once per milestone per session
    const progress = (videoRef.current.currentTime / dur) * 100;
    if (progress >= 25 && lastWatchMilestone.current < 25) {
      lastWatchMilestone.current = 25;
      pushAnalytics('micro_reaction', { postId, type: 'quarter' });
    } else if (progress >= 50 && lastWatchMilestone.current < 50) {
      lastWatchMilestone.current = 50;
      pushAnalytics('micro_reaction', { postId, type: 'half' });
    } else if (progress >= 75 && lastWatchMilestone.current < 75) {
      lastWatchMilestone.current = 75;
      pushAnalytics('micro_reaction', { postId, type: 'three_quarters' });
    } else if (progress >= 100 && lastWatchMilestone.current < 100) {
      lastWatchMilestone.current = 100;
      pushAnalytics('micro_reaction', { postId, type: 'complete' });
      // XP is server-authoritative. The postId is the idempotency source, so a
      // rewatch cannot farm XP and the award amount comes from the shared
      // XP_RULES table on the server, never from this component.
      if (currentUser?.uid && postId) {
        levelSystemService.awardExperience({ userId: currentUser.uid, action: 'video_watched', source: postId })
          .catch((err) => __log.warn('[VideoCard] XP award deferred:', err?.message));
      }
    }
  }, [postId, pushAnalytics, currentUser]);
  const lastTimeUpdate = useRef(0);

  // Buffering UI is driven by the reducer's BUFFER/PLAYING_AGAIN state (the
  // spinner reads `videoState`), so there is no second `isBuffering` flag to
  // fall out of sync with it.
  const handleWaiting = () => {
    dispatchState({ type: 'BUFFER' });
    telemetryRef.current.bufferingEvents++;
  };
  const handlePlaying = () => {
    dispatchState({ type: 'PLAYING_AGAIN' });
  };
  const handleSeeking = () => dispatchState({ type: 'SEEK_START' });
  const handleSeeked = () => dispatchState({ type: 'SEEK_END' });
  // Quality switching with validation
  const handleQualityChange = useCallback((label, qualitySrc) => {
    if (!videoRef.current || !qualitySrc) return;
    if (qualitySwitchTimeoutId.current) return;
    const wasPlaying = videoState === VIDEO_STATES.PLAYING;
    const savedTime = videoRef.current.currentTime;
    const onReady = () => {
      videoRef.current.currentTime = savedTime;
      if (wasPlaying) videoRef.current.play().catch(logIgnored('src/screens/PostCard/VideoCard.jsx:668'));
      videoRef.current.removeEventListener('loadedmetadata', onReady);
    };
    videoRef.current.addEventListener('loadedmetadata', onReady);
    videoRef.current.src = qualitySrc;
    videoRef.current.load();
    setSelectedQuality(label);
    setShowQualityMenu(false);
    pushAnalytics('quality_switch', { postId, quality: label });
    haptic(5);
    qualitySwitchTimeoutId.current = setTimeout(() => { qualitySwitchTimeoutId.current = null; }, 15000);
  }, [videoState, postId, pushAnalytics]);

  const handleError = () => {
    dispatchState({ type: 'ERROR' });
    pushAnalytics('video_error', { postId, code: videoRef.current?.error?.code });
    if (qualities.length > 1) {
      const fallback = qualities.find(q => q.label !== selectedQuality);
      if (fallback) handleQualityChange(fallback.label, fallback.src);
    }
  };
  const handleLoadedMetadata = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.videoWidth > 0 && vid.videoHeight > 0) {
      const ratio = vid.videoWidth / vid.videoHeight;
      setNaturalAspect(Math.min(16 / 9, Math.max(9 / 16, ratio)));
    }
    setDuration(vid.duration);
    vid.playbackRate = playbackSpeed;
    restoreSession();
  };

  // Mute
  const toggleMute = useCallback(() => {
    const newMuted = !videoRef.current.muted;
    videoRef.current.muted = newMuted;
    setIsMuted(newMuted);
    feedScheduler.setGlobalMuted(newMuted);
    pushAnalytics('video_mute_toggle', { postId, muted: newMuted });
    haptic(5);
  }, [postId, pushAnalytics]);

  // Seek (click + drag)
  const handleSeekStart = useCallback((e) => {
    setIsDraggingSeek(true);
    const rect = e.currentTarget.getBoundingClientRect();
    const percent = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setDragProgress(percent);
    if (seekRaf.current) cancelAnimationFrame(seekRaf.current);
    seekRaf.current = requestAnimationFrame(() => {
      const newTime = percent * duration;
      videoRef.current.currentTime = newTime;
      setCurrentTime(newTime);
      pushAnalytics('video_seek', { postId, to: newTime });
    });
  }, [duration, postId, pushAnalytics]);

  const handleSeekMove = useCallback((e) => {
    if (!isDraggingSeek) return;
    const rect = e.currentTarget.getBoundingClientRect();
    let percent = (e.clientX - rect.left) / rect.width;
    percent = Math.min(1, Math.max(0, percent));
    setDragProgress(percent);
    if (seekRaf.current) cancelAnimationFrame(seekRaf.current);
    seekRaf.current = requestAnimationFrame(() => {
      const newTime = percent * duration;
      videoRef.current.currentTime = newTime;
      setCurrentTime(newTime);
    });
  }, [isDraggingSeek, duration]);

  const handleSeekEnd = useCallback(() => {
    setIsDraggingSeek(false);
    if (seekRaf.current) cancelAnimationFrame(seekRaf.current);
    pushAnalytics('video_seek_end', { postId });
  }, [postId, pushAnalytics]);

  // Fullscreen (with catch)
  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch((err) => __log.warn('Fullscreen request failed', { error: err?.message }));
    } else {
      document.exitFullscreen()?.catch((err) => __log.warn('Exit fullscreen failed', { error: err?.message }));
    }
  }, []);

  useEffect(() => {
    const handleFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // Speed
  const cycleSpeed = useCallback(() => {
    const nextIndex = (SPEEDS.indexOf(playbackSpeed) + 1) % SPEEDS.length;
    const newSpeed = SPEEDS[nextIndex];
    setPlaybackSpeed(newSpeed);
    if (videoRef.current) videoRef.current.playbackRate = newSpeed;
    pushAnalytics('video_speed_change', { postId, speed: newSpeed });
    haptic(5);
  }, [playbackSpeed, postId, pushAnalytics]);

  // Controls visibility
  const revealControls = useCallback(() => {
    setShowControls(true);
    clearTimeout(controlsTimer.current);
    controlsTimer.current = setTimeout(() => setShowControls(false), 2000);
  }, []);

  // Double‑tap like (custom detection)
  const lastTap = useRef(0);
  const handleContainerClick = useCallback((e) => {
    const now = Date.now();
    if (now - lastTap.current < 300) {
      // double tap
      const rect = e.currentTarget.getBoundingClientRect();
      setTapPosition({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      setShowHeartBurst(true);
      setTimeout(() => setShowHeartBurst(false), 600);
      onDoubleTap?.();
      pushAnalytics('video_double_tap_like', { postId });
      haptic(10);
    }
    lastTap.current = now;
    revealControls();
  }, [onDoubleTap, pushAnalytics, postId, revealControls]);

  // Render
  const progress = isDraggingSeek ? dragProgress * 100 : (duration ? (currentTime / duration) * 100 : 0);
  const currentQualityObj = qualities?.find(q => q.label === selectedQuality);
  const currentSrc = qualities.length > 0 ? (currentQualityObj?.src || src) : undefined;
  const effectivePoster = resolvedPoster || poster;

  return (
    <div
      ref={containerRef}
      className={`relative w-full bg-arv-canvas rounded-2xl overflow-hidden transition-all duration-300 ${isActive ? 'scale-[1.005]' : 'scale-100'}`}
      style={{
        borderRadius: '1rem',
        aspectRatio: naturalAspect || '16 / 9',
        minHeight: '220px',
        maxHeight: 'min(70vh, 560px)',
        boxShadow: isActive ? ARVDOUL_ACTIVE_RING : '0 12px 28px -8px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.2)',
      }}
      onDoubleClick={handleContainerClick}
      onClick={revealControls}
      onContextMenu={(e) => e.preventDefault()}
    >
      <video
        ref={videoRef}
        src={currentSrc}
        poster={effectivePoster}
        className="w-full h-full object-contain pointer-events-none"
        style={{ transform: 'translateZ(0)', backfaceVisibility: 'hidden' }}
        playsInline
        muted={isMuted}
        onPlay={handlePlay}
        onPause={handlePause}
        onTimeUpdate={handleTimeUpdate}
        onWaiting={handleWaiting}
        onPlaying={handlePlaying}
        onSeeking={handleSeeking}
        onSeeked={handleSeeked}
        onError={handleError}
        onLoadedMetadata={handleLoadedMetadata}
      />

      {(videoState === VIDEO_STATES.BUFFERING || hlsBuffering) && !hlsError && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div
            className="w-11 h-11 rounded-full border-2 border-white/25 animate-spin"
            style={{ borderTopColor: tokens.color.brand.violet }}
          />
        </div>
      )}

      {hlsError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 backdrop-blur-sm p-4 text-center z-20">
          <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] max-w-xs">{hlsError}</p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              refreshPlaybackUrl();
            }}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full text-xs font-semibold text-onmedia cursor-pointer"
            style={{ background: ARVDOUL_GRADIENT }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry stream</span>
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); togglePlay(); }}
        className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 hover:opacity-100 transition-opacity duration-200"
        aria-label={videoState === VIDEO_STATES.PLAYING ? 'Pause video' : 'Play video'}
      >
        {videoState !== VIDEO_STATES.PLAYING && videoState !== VIDEO_STATES.BUFFERING && <Play className="w-12 h-12 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] drop-shadow-md" />}
      </button>

      <AnimatePresence>
        {gestureHint && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="absolute bottom-24 left-1/2 -translate-x-1/2 z-50"
          >
            <GestureHint type={gestureHint} />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showControls && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            transition={{ duration: 0.15 }}
            className="absolute bottom-0 left-0 right-0 px-3 pt-4 pb-2.5"
            style={{ background: 'linear-gradient(to top, var(--arv-media-overlay), transparent 80%)', backdropFilter: REDUCED_EFFECTS ? 'none' : 'blur(10px)' }}
          >
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] text-xs font-mono tabular-nums">{formatTime(currentTime)}</span>
              <div
                className="flex-1 h-2 bg-white/20 rounded-full cursor-pointer relative group"
                onMouseDown={handleSeekStart}
                onMouseMove={handleSeekMove}
                onMouseUp={handleSeekEnd}
                onTouchStart={handleSeekStart}
                onTouchMove={handleSeekMove}
                onTouchEnd={handleSeekEnd}
              >
                <div
                  className="absolute top-0 left-0 h-full rounded-full"
                  style={{ width: `${progress}%`, background: ARVDOUL_GRADIENT }}
                />
                <div
                  className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 bg-white rounded-full opacity-0 group-hover:opacity-100 transition shadow-sm"
                  style={{ left: `${progress}%`, transform: 'translate(-50%, -50%)' }}
                />
              </div>
              <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] text-xs font-mono tabular-nums">{formatTime(duration)}</span>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); togglePlay(); }}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:text-onmedia hover:bg-white/10 transition"
                  aria-label={videoState === VIDEO_STATES.PLAYING ? 'Pause' : 'Play'}
                >
                  {videoState === VIDEO_STATES.PLAYING ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); toggleMute(); }}
                  className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition hover:bg-white/10 ${!isMuted ? 'text-onmedia' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:text-onmedia'}`}
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                >
                  {isMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); cycleSpeed(); }}
                  className="min-h-[44px] px-2.5 flex items-center justify-center rounded-xl text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:text-onmedia hover:bg-white/10 transition text-xs font-mono tabular-nums"
                  aria-label={`Playback speed ${playbackSpeed}x`}
                >
                  {playbackSpeed}x
                </button>
                {qualities.length > 0 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setShowQualityMenu(!showQualityMenu); }}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:text-onmedia hover:bg-white/10 transition"
                      aria-label="Video quality"
                    >
                      <Settings className="w-5 h-5" />
                    </button>
                    <AnimatePresence>
                      {showQualityMenu && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.95 }}
                          className="absolute bottom-full left-0 mb-2 p-1.5 rounded-xl shadow-xl min-w-[96px]"
                          style={{ background: 'var(--arv-bg-dark-glass)', backdropFilter: REDUCED_EFFECTS ? 'none' : 'blur(14px)', border: '1px solid var(--arv-border-strong)' }}
                        >
                          {qualities.map(q => (
                            <button
                              type="button"
                              key={q.label}
                              onClick={() => handleQualityChange(q.label, q.src)}
                              className={`block w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold transition ${selectedQuality === q.label ? 'text-onmedia' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/10'}`}
                              style={selectedQuality === q.label ? { background: ARVDOUL_GRADIENT } : undefined}
                            >
                              {q.label}
                            </button>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
                {qualities.length === 0 && hlsQualityLevels.length > 0 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setShowQualityMenu(!showQualityMenu); }}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:text-onmedia hover:bg-white/10 transition"
                      aria-label="Stream quality"
                    >
                      <Settings className="w-5 h-5" />
                    </button>
                    <AnimatePresence>
                      {showQualityMenu && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.95 }}
                          className="absolute bottom-full left-0 mb-2 p-1.5 rounded-xl shadow-xl min-w-[96px]"
                          style={{ background: 'var(--arv-bg-dark-glass)', backdropFilter: REDUCED_EFFECTS ? 'none' : 'blur(14px)', border: '1px solid var(--arv-border-strong)' }}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setHlsQualityLevel(-1);
                              setSelectedQuality('auto');
                              setShowQualityMenu(false);
                            }}
                            className={`block w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold transition ${currentHlsLevel === -1 ? 'text-onmedia' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/10'}`}
                            style={currentHlsLevel === -1 ? { background: ARVDOUL_GRADIENT } : undefined}
                          >
                            Auto
                          </button>
                          {hlsQualityLevels.map((lvl) => (
                            <button
                              type="button"
                              key={lvl.index}
                              onClick={(e) => {
                                e.stopPropagation();
                                setHlsQualityLevel(lvl.index);
                                setSelectedQuality(lvl.label);
                                setShowQualityMenu(false);
                                pushAnalytics('quality_switch', { postId, quality: lvl.label });
                              }}
                              className={`block w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold transition ${currentHlsLevel === lvl.index ? 'text-onmedia' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/10'}`}
                              style={currentHlsLevel === lvl.index ? { background: ARVDOUL_GRADIENT } : undefined}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); toggleFullscreen(); }}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:text-onmedia hover:bg-white/10 transition"
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              >
                {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="absolute top-3 left-3 bg-[color-mix(in_srgb,var(--arv-canvas)_65%,transparent)] backdrop-blur border border-white/15 rounded-full px-2.5 py-0.5 text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] font-mono tabular-nums">
        {formatTime(duration)}
      </div>

      <div className="absolute top-2.5 right-3 flex items-center gap-1.5 z-10">
        {selectedQuality !== 'auto' && (
          <div className="bg-[color-mix(in_srgb,var(--arv-canvas)_65%,transparent)] backdrop-blur rounded-full px-2.5 py-0.5 text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] border border-white/15 font-medium">
            {selectedQuality}
          </div>
        )}
        {onOpenSparks && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenSparks();
            }}
            className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-full text-[11px] font-semibold text-onmedia bg-[color-mix(in_srgb,var(--arv-canvas)_70%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-canvas)_85%,transparent)] backdrop-blur border border-white/15 transition cursor-pointer"
          >
            <Sparkles className="w-3 h-3" />
            <span>Sparks</span>
          </button>
        )}
      </div>

      {showHeartBurst && (
        <motion.div
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1.2, opacity: [0, 1, 0] }}
          transition={{ duration: 0.5 }}
          className="absolute pointer-events-none z-50"
          style={{ left: tapPosition.x - 30, top: tapPosition.y - 30 }}
        >
          <FaHeart className="w-16 h-16 text-[var(--arv-error)] fill-current drop-shadow-2xl" />
        </motion.div>
      )}
    </div>
  );
});

VideoCard.displayName = 'VideoCard';
export default VideoCard;

// Optional: expose destroy methods for app cleanup (if needed)
export const destroyVideoEngine = () => {
  feedScheduler.destroy();
  gestureOrchestrator.destroy();
};