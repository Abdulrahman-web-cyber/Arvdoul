import { logger as __log } from '../utils/Logger.js';
import LazyImage from '../components/Shared/LazyImage.jsx';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/LiveScreen.jsx
//
// End-to-end live streaming backed by liveService + Express /ws WebRTC signaling:
// broadcaster camera/mic preview & acquisition, P2P viewer video/audio playback,
// live sharded viewer counts, real-time WS + Firestore comments with pinning & moderation,
// audience roster, live analytics & history, and server-verified coin gifts & tips.

import { useState, useEffect, useRef, useCallback, useMemo, memo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '@context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { getLiveService } from '../services/liveService';
import { createRealtimeRoomClient } from '../services/realtimeRoomClient';
import { getMonetizationService } from '../services/monetizationService';
import { getUserService } from '../services/userService';
import { getSocialGraphService } from '../services/socialGraphService';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { formatCount } from '../lib/searchUtils.jsx';
import { unknownNumber } from '../lib/unknownNumber.js';
import { pickDisplayName, resolveActorName, resolveAvatarUrl } from '../services/profileReadModel.js';
import { shareUrl } from '../utils/shareUtils.js';
import { formatCoinsAsUsd } from '../shared/levelConfig.cjs';
import ScreenHeader from '../components/Shared/ScreenHeader';
import ErrorState from '../design-system/ErrorState.jsx';
import LiveDiscoveryCard, { LiveDiscoverySkeleton } from '../components/live/LiveDiscoveryCard';
import LiveMonetizationSheet from '../components/live/LiveMonetizationSheet';
import LiveStudioControlsModal from '../components/live/LiveStudioControlsModal';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Users,
  Gift,
  X,
  Send,
  PhoneOff,
  Camera,
  Eye,
  Wifi,
  Radio,
  Trash2,
  Heart,
  Coins,
  Sparkles,
  Share2,
  ShieldAlert,
  Ban,
  CheckCircle2,
  SwitchCamera,
  Pin,
  PinOff,
  SlidersHorizontal,
  History,
  TrendingUp,
  Search,
  UserPlus,
  UserCheck,
  Target,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const POLL_MS = 2500;

function mergeCommentLists(prevList, nextItems) {
  const map = new Map();
  const keyFor = (item) =>
    item?.id || `${item?.userId || 'u'}_${item?.createdAt || ''}_${item?.content || item?.comment || ''}`;
  for (const item of prevList || []) {
    if (item) map.set(keyFor(item), item);
  }
  for (const item of nextItems || []) {
    if (item) map.set(keyFor(item), item);
  }
  return Array.from(map.values())
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
    .slice(-80);
}

function formatLiveDuration(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hours, minutes, secs].map((part) => String(part).padStart(2, '0')).join(':');
}

// The elapsed clock ticks every second. Keeping it in the screen made the whole
// broadcaster/viewer tree re-render once a second; this isolated label does not.
const LiveElapsed = memo(function LiveElapsed({ startedAt }) {
  const [seconds, setSeconds] = useState(() => (
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  ));

  useEffect(() => {
    if (!startedAt) return undefined;
    setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const id = setInterval(() => {
      setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  return <>{formatLiveDuration(seconds)}</>;
});

export default function LiveScreen() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLinkStreamId = searchParams.get('stream');
  const { user } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { hasTopAppBar } = useLayoutChrome();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const { tier: materialTier, blurEnabled, motionEnabled } = useAdaptiveMaterial();

  const liveConfig = useMemo(() => {
    try {
      return getLiveService().getLiveConfig();
    } catch (e) {
      __log.warn('LiveScreen: failed to read live config', e);
      return { GIFT_TYPES: [], TIPS: { MIN: 1, MAX: 1000, STEPS: [5, 10, 20, 50, 100, 200, 500, 1000] }, CATEGORIES: ['General'] };
    }
  }, []);

  // Discovery & Lobby State
  const [lobbyTab, setLobbyTab] = useState('discover'); // 'discover' | 'studio'
  const [activeStreams, setActiveStreams] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  // Wallet Coin Balance
  const [walletBalance, setWalletBalance] = useState(null);
  const [loadingBalance, setLoadingBalance] = useState(false);

  // Studio History & Analytics
  const [studioLoading, setStudioLoading] = useState(false);
  const [studioError, setStudioError] = useState(null);
  const [studioAnalytics, setStudioAnalytics] = useState(null);
  const [studioHistory, setStudioHistory] = useState([]);

  // Pre-flight & Start/Edit Stream Modal State
  const [showStartModal, setShowStartModal] = useState(false);
  const [showEditSettingsModal, setShowEditSettingsModal] = useState(false);

  const [eligibility, setEligibility] = useState(null);
  const [eligibilityLoading, setEligibilityLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  // Pre-flight preview media (before starting stream)
  const [previewStream, setPreviewStream] = useState(null);
  const [previewError, setPreviewError] = useState(null);
  const [isPreviewMicMuted, setIsPreviewMicMuted] = useState(false);
  const [isPreviewCamOff, setIsPreviewCamOff] = useState(false);
  const [facingMode, setFacingMode] = useState('user');
  const previewStreamRef = useRef(null);
  useEffect(() => { previewStreamRef.current = previewStream; }, [previewStream]);

  // Active Broadcaster Session State
  const [myStream, setMyStream] = useState(null); // { id, title, category, visibility, monetization, pinnedComment, startedAt }
  const myStreamRef = useRef(null);
  useEffect(() => { myStreamRef.current = myStream; }, [myStream]);
  const [viewerCount, setViewerCount] = useState(null);
  const [hostEarnings, setHostEarnings] = useState({ totalGifts: 0, totalTips: 0, coinsEarned: 0, coinGoal: 0 });
  const [hostPanelTab, setHostPanelTab] = useState('chat'); // 'chat' | 'viewers'
  const [hostComments, setHostComments] = useState([]);
  const [hostCommentText, setHostCommentText] = useState('');
  const [hostViewers, setHostViewers] = useState([]);
  const [loadingHostViewers, setLoadingHostViewers] = useState(false);
  const [hostCelebration, setHostCelebration] = useState(null);
  const [endedSummary, setEndedSummary] = useState(null);
  const endedDialog = useDialogA11y({ open: Boolean(endedSummary), onClose: () => setEndedSummary(null) });

  const viewerPollRef = useRef(null);
  const hostCommentPollRef = useRef(null);

  // Broadcaster local WebRTC media state
  const [localMediaStream, setLocalMediaStream] = useState(null);
  const localMediaRef = useRef(null);
  const localVideoRef = useRef(null);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isCamOff, setIsCamOff] = useState(false);
  const roomClientRef = useRef(null);

  // Watch Theater State
  const [watching, setWatching] = useState(null); // stream object
  const [watchViewers, setWatchViewers] = useState(null);
  const [comments, setComments] = useState([]);
  const [commentText, setCommentText] = useState('');
  const [showGifts, setShowGifts] = useState(false);
  const [remoteVideoReady, setRemoteVideoReady] = useState(false);
  const [remoteHasVideoTrack, setRemoteHasVideoTrack] = useState(false);
  const [hostMediaState, setHostMediaState] = useState({ isMicMuted: false, isCamOff: false });
  const [watchFollowStatus, setWatchFollowStatus] = useState({ isFollowing: false, requestStatus: null, loading: false });
  const [floatingHearts, setFloatingHearts] = useState([]);
  const [watchCelebration, setWatchCelebration] = useState(null);
  const [showWatchSafetyMenu, setShowWatchSafetyMenu] = useState(false);
  const [confirmBlockHost, setConfirmBlockHost] = useState(false);

  const remoteVideoRef = useRef(null);
  const watchPollRef = useRef(null);
  const commentPollRef = useRef(null);
  const joinedRef = useRef(false);
  const watchClientRef = useRef(null);
  const hiddenAuthorsRef = useRef(new Set());
  const handledDeepLinkRef = useRef(null);

  const svc = () => getLiveService();
  const giftTypes = liveConfig.GIFT_TYPES || [];

  // Load current user's hidden authors for WS filtering
  useEffect(() => {
    if (!user?.uid) {
      hiddenAuthorsRef.current = new Set();
      return;
    }
    getSocialGraphService()
      .getHiddenAuthorIds(user.uid)
      .then((set) => {
        if (set instanceof Set) hiddenAuthorsRef.current = set;
      })
      .catch(logIgnored('LiveScreen.hiddenAuthors'));
  }, [user?.uid]);

  // Load & subscribe to wallet balance changes
  const loadWalletBalance = useCallback(async (forceRefresh = false) => {
    if (!user?.uid) {
      setWalletBalance(null);
      return;
    }
    setLoadingBalance(true);
    try {
      const bal = await getMonetizationService().getBalance(user.uid, { forceRefresh });
      setWalletBalance(typeof bal === 'number' ? bal : null);
    } catch (e) {
      __log.warn('[Live] failed to load coin balance', e?.message);
    } finally {
      setLoadingBalance(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    loadWalletBalance(false);
    const onBalanceUpdated = (evt) => {
      if (!evt?.detail?.userId || evt.detail.userId === user?.uid) {
        loadWalletBalance(true);
      }
    };
    window.addEventListener('arvdoul:balance_updated', onBalanceUpdated);
    return () => window.removeEventListener('arvdoul:balance_updated', onBalanceUpdated);
  }, [loadWalletBalance, user?.uid]);

  // Load Discovery Active Streams
  const loadStreams = useCallback(async () => {
    try {
      const streams = await raceWithTimeout(
        svc().getActiveLiveStreams({ limit: 30, viewerId: user?.uid }),
        10000,
        { timeoutError: 'Could not load live streams — connection timed out.' }
      );
      setActiveStreams(streams || []);
      setError(null);
    } catch (err) {
      setError(err?.message || 'Could not load live streams.');
    } finally {
      setLoading(false);
    }
  }, [user?.uid]);

  useEffect(() => { loadStreams(); }, [loadStreams]);
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadStreams();
    }, 30000);
    return () => clearInterval(id);
  }, [loadStreams]);

  // Load Creator Live Analytics & History when Studio tab opens
  const loadStudioOverview = useCallback(async () => {
    if (!user?.uid) {
      setStudioLoading(false);
      return;
    }
    setStudioLoading(true);
    setStudioError(null);
    try {
      const [analyticsRes, historyRes] = await raceWithTimeout(
        Promise.all([
          svc().getUserLiveAnalytics(user.uid, 30),
          svc().getLiveHistory(user.uid, { limit: 20 }),
        ]),
        10000,
        { timeoutError: 'Loading live analytics timed out.' }
      );
      setStudioAnalytics(analyticsRes);
      setStudioHistory(Array.isArray(historyRes) ? historyRes : []);
    } catch (err) {
      setStudioError(err?.message || 'Could not load your live analytics.');
    } finally {
      setStudioLoading(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    if (lobbyTab === 'studio' && user?.uid) {
      loadStudioOverview();
    }
  }, [lobbyTab, user?.uid, loadStudioOverview]);

  // Attach local broadcast video feed to preview element when active
  useEffect(() => {
    if (localVideoRef.current && localMediaStream) {
      localVideoRef.current.srcObject = localMediaStream;
    }
  }, [localMediaStream, myStream]);

  // Eligibility check when Go Live modal opens
  const checkEligibility = useCallback(async () => {
    if (!user?.uid) {
      setEligibilityLoading(false);
      return;
    }
    setEligibilityLoading(true);
    try {
      const res = await raceWithTimeout(
        svc().canStartLive(user.uid),
        8000,
        { timeoutError: 'Could not verify live eligibility right now.' }
      );
      setEligibility(res);
    } catch (e) {
      setEligibility({ canStart: false, reason: e?.message || 'Could not verify live eligibility.' });
    } finally {
      setEligibilityLoading(false);
    }
  }, [user?.uid]);

  const stopPreviewMedia = useCallback(() => {
    if (previewStreamRef.current) {
      previewStreamRef.current.getTracks().forEach((t) => t.stop());
      previewStreamRef.current = null;
    }
    setPreviewStream(null);
  }, []);

  const acquireCameraMic = useCallback(async (preferredFacing = 'user') => {
    if (!navigator.mediaDevices?.getUserMedia) {
      return { stream: null, videoAvailable: false, error: 'Camera/microphone not supported in this browser.' };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: preferredFacing },
        audio: true,
      });
      return { stream, videoAvailable: true, error: null };
    } catch {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
        return { stream: audioOnly, videoAvailable: false, error: 'Camera unavailable — audio-only ready.' };
      } catch {
        return { stream: null, videoAvailable: false, error: 'Camera/microphone permission denied — metadata stream ready.' };
      }
    }
  }, []);

  // Pre-flight modal lifecycle: check eligibility & open preview stream
  useEffect(() => {
    if (!showStartModal || !user?.uid) {
      stopPreviewMedia();
      return;
    }
    let cancelled = false;
    checkEligibility();
    setPreviewError(null);
    setIsPreviewMicMuted(false);
    setIsPreviewCamOff(false);
    acquireCameraMic(facingMode).then(({ stream, videoAvailable, error: errMsg }) => {
      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }
      setPreviewStream(stream);
      setIsPreviewCamOff(!videoAvailable);
      if (errMsg) setPreviewError(errMsg);
    });
    return () => {
      cancelled = true;
      stopPreviewMedia();
    };
  }, [showStartModal, user?.uid]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleTogglePreviewMic = () => {
    if (!previewStreamRef.current) return;
    const next = !isPreviewMicMuted;
    previewStreamRef.current.getAudioTracks().forEach((t) => { t.enabled = !next; });
    setIsPreviewMicMuted(next);
  };

  const handleTogglePreviewCam = () => {
    if (!previewStreamRef.current) return;
    const next = !isPreviewCamOff;
    previewStreamRef.current.getVideoTracks().forEach((t) => { t.enabled = !next; });
    setIsPreviewCamOff(next);
  };

  const handleFlipPreviewCamera = async () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    stopPreviewMedia();
    const { stream, videoAvailable, error: errMsg } = await acquireCameraMic(nextFacing);
    setPreviewStream(stream);
    setIsPreviewCamOff(!videoAvailable);
    setPreviewError(errMsg);
  };

  const stopLocalMedia = useCallback(() => {
    if (localMediaRef.current) {
      localMediaRef.current.getTracks().forEach((t) => t.stop());
      localMediaRef.current = null;
    }
    setLocalMediaStream(null);
    if (roomClientRef.current) {
      roomClientRef.current.leaveRoom();
      roomClientRef.current = null;
    }
  }, []);

  const triggerCelebration = useCallback((target, payload) => {
    const setter = target === 'host' ? setHostCelebration : setWatchCelebration;
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setter({ ...payload, _id: id });
    setTimeout(() => {
      setter((curr) => (curr && curr._id === id ? null : curr));
    }, 4500);
  }, []);

  const launchHostSession = useCallback(async ({ streamId, streamMeta, capturedStream, initialCamOff, initialMicMuted }) => {
    localMediaRef.current = capturedStream;
    setLocalMediaStream(capturedStream);
    setIsMicMuted(Boolean(initialMicMuted));
    setIsCamOff(Boolean(initialCamOff));

    const client = createRealtimeRoomClient();
    roomClientRef.current = client;

    client.subscribe((ev) => {
      if (ev.type === 'live-comment' && ev.comment) {
        if (!hiddenAuthorsRef.current.has(ev.comment.userId)) {
          setHostComments((prev) => mergeCommentLists(prev, [ev.comment]));
        }
      } else if (ev.type === 'live-comment-deleted' && ev.commentId) {
        setHostComments((prev) => prev.filter((c) => c.id !== ev.commentId));
      } else if (ev.type === 'live-gift') {
        triggerCelebration('host', {
          kind: 'gift',
          actor: resolveActorName([ev.senderName], ev.senderId || ev.userId),
          emoji: ev.emoji || '🎁',
          label: `sent ${ev.giftName || 'a gift'} (${ev.coinValue || 0} coins)`,
        });
      } else if (ev.type === 'live-tip') {
        triggerCelebration('host', {
          kind: 'tip',
          actor: resolveActorName([ev.senderName], ev.senderId || ev.userId),
          emoji: '✨',
          label: `tipped ${ev.amount || 0} coins`,
          note: ev.note || null,
        });
      }
    });

    client.joinRoom(`live:${streamId}`, {
      userId: user.uid,
      displayName: resolveActorName([user.displayName, user.username], user.uid),
      role: 'broadcaster',
      stream: capturedStream,
    });

    setMyStream({
      id: streamId,
      startedAt: streamMeta?.startTime ? new Date(streamMeta.startTime).getTime() : Date.now(),
      title: streamMeta?.title || 'Live Stream',
      category: streamMeta?.category || 'General',
      visibility: streamMeta?.visibility || 'public',
      monetization: streamMeta?.monetization || { tipsEnabled: true, giftsEnabled: true, coinGoal: 0 },
      pinnedComment: streamMeta?.pinnedComment || null,
    });
    setHostEarnings({
      totalGifts: streamMeta?.stats?.totalGifts || 0,
      totalTips: streamMeta?.stats?.totalTips || 0,
      coinsEarned: streamMeta?.stats?.coinsEarned || 0,
      coinGoal: streamMeta?.monetization?.coinGoal || 0,
    });
    setHostComments([]);
    if (viewerPollRef.current) clearInterval(viewerPollRef.current);
    if (hostCommentPollRef.current) clearInterval(hostCommentPollRef.current);

    const pollHostMetrics = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const [stream, earnings] = await Promise.all([
          svc().getLiveStream(streamId, { forceFresh: true, viewerId: user?.uid }),
          svc().getLiveEarnings(streamId, user.uid).catch(() => null),
        ]);
        setViewerCount(stream?.viewerCount ?? stream?.stats?.totalViewers ?? null);
        if (stream) {
          setMyStream((prev) => prev ? ({
            ...prev,
            title: stream.title || prev.title,
            category: stream.category || prev.category,
            monetization: stream.monetization || prev.monetization,
            pinnedComment: stream.pinnedComment ?? prev.pinnedComment,
          }) : prev);
        }
        if (earnings) {
          setHostEarnings({
            totalGifts: earnings.totalGifts || 0,
            totalTips: earnings.totalTips || 0,
            coinsEarned: earnings.coinsEarned || 0,
            coinGoal: earnings.coinGoal || stream?.monetization?.coinGoal || 0,
          });
        }
      } catch (e) {
        __log.warn('[Live] host poll failed; keeping last stats', e?.message);
      }
    };
    pollHostMetrics();
    viewerPollRef.current = setInterval(pollHostMetrics, POLL_MS);

    const pollHostComments = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const list = await svc().getLiveComments(streamId, { limit: 50, viewerId: user.uid });
        setHostComments((prev) => mergeCommentLists(prev, Array.isArray(list) ? list : []));
      } catch (e) {
        __log.warn('[Live] host comment poll failed', e?.message);
      }
    };
    pollHostComments();
    hostCommentPollRef.current = setInterval(pollHostComments, POLL_MS);
  }, [triggerCelebration, user?.displayName, user?.uid, user?.username]);

  const handleStartLive = async ({ title, category, visibility, giftsEnabled, tipsEnabled, coinGoal }) => {
    if (!user?.uid) { toast.error('Sign in to go live.'); return; }
    if (!title.trim()) { toast.error('Give your stream a title.'); return; }
    setStarting(true);
    try {
      // Reuse preview stream if active, else acquire new media
      let capturedStream = previewStreamRef.current;
      let camOff = isPreviewCamOff;
      const micMuted = isPreviewMicMuted;
      if (capturedStream) {
        previewStreamRef.current = null;
        setPreviewStream(null);
      } else {
        const res = await acquireCameraMic(facingMode);
        capturedStream = res.stream;
        camOff = !res.videoAvailable;
        if (res.error) toast.warning(res.error);
      }

      const result = await svc().startLiveStream(user.uid, {
        title: title.trim().slice(0, 120),
        category,
        visibility,
        giftsEnabled,
        tipsEnabled,
        coinGoal,
        streamerName: pickDisplayName([user.displayName, user.username], { fallback: null }),
      });
      const streamId = result?.stream?.id || result?.streamId || result?.id;
      if (!streamId) {
        capturedStream?.getTracks().forEach((t) => t.stop());
        throw new Error('Stream could not be created.');
      }

      setShowStartModal(false);
      await launchHostSession({
        streamId,
        streamMeta: result.stream,
        capturedStream,
        initialCamOff: camOff,
        initialMicMuted: micMuted,
      });
      toast.success('You are now live');
      loadStreams();
    } catch (err) {
      toast.error(err?.message || 'Could not start your stream.');
    } finally {
      setStarting(false);
    }
  };

  const handleResumeStream = async (existingStreamId) => {
    if (!user?.uid || !existingStreamId) return;
    setStarting(true);
    try {
      const existing = await svc().getLiveStream(existingStreamId, { forceFresh: true, viewerId: user?.uid });
      if (!existing || existing.status !== 'live') {
        toast.info('That stream is no longer active.');
        checkEligibility();
        return;
      }
      let capturedStream = previewStreamRef.current;
      let camOff = isPreviewCamOff;
      if (capturedStream) {
        previewStreamRef.current = null;
        setPreviewStream(null);
      } else {
        const res = await acquireCameraMic(facingMode);
        capturedStream = res.stream;
        camOff = !res.videoAvailable;
      }
      setShowStartModal(false);
      await launchHostSession({
        streamId: existingStreamId,
        streamMeta: existing,
        capturedStream,
        initialCamOff: camOff,
        initialMicMuted: isPreviewMicMuted,
      });
      toast.success('Resumed active broadcast');
    } catch (err) {
      toast.error(err?.message || 'Could not resume active stream.');
    } finally {
      setStarting(false);
    }
  };

  const handleUpdateLiveSettings = async ({ title, category, giftsEnabled, tipsEnabled, coinGoal }) => {
    if (!user?.uid || !myStream?.id) return;
    setSavingSettings(true);
    try {
      await svc().updateLiveStreamSettings(myStream.id, user.uid, {
        title,
        category,
        monetization: { giftsEnabled, tipsEnabled, coinGoal },
      });
      setMyStream((prev) => prev ? ({
        ...prev,
        title: title || prev.title,
        category: category || prev.category,
        monetization: { ...prev.monetization, giftsEnabled, tipsEnabled, coinGoal },
      }) : prev);
      setHostEarnings((prev) => ({ ...prev, coinGoal: Number(coinGoal) || 0 }));
      setShowEditSettingsModal(false);
      toast.success('Stream settings updated');
    } catch (err) {
      toast.error(err?.message || 'Could not update stream settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleStopLive = async () => {
    if (!user?.uid || !myStream) return;
    const endedId = myStream.id;
    const endedTitle = myStream.title;
    const durationSeconds = myStream.startedAt
      ? Math.max(0, Math.floor((Date.now() - myStream.startedAt) / 1000))
      : 0;
    const fallbackDuration = Math.floor(durationSeconds / 60);
    let summary = {
      id: endedId,
      title: endedTitle,
      duration: fallbackDuration,
      durationSeconds,
      totalViewers: viewerCount || 0,
      coinsEarned: hostEarnings.coinsEarned || 0,
      totalGifts: hostEarnings.totalGifts || 0,
      totalTips: hostEarnings.totalTips || 0,
    };
    try {
      const res = await svc().endLiveStream(endedId, user.uid);
      if (res?.stream) {
        summary = {
          ...summary,
          duration: res.stream.duration ?? fallbackDuration,
          totalViewers: res.stream.totalViewers ?? summary.totalViewers,
          coinsEarned: res.stream.coinsEarned ?? summary.coinsEarned,
        };
      }
      toast.success('Broadcast ended.');
    } catch {
      toast.error('Broadcast ended, but final stats could not be saved.');
    }
    if (viewerPollRef.current) clearInterval(viewerPollRef.current);
    if (hostCommentPollRef.current) clearInterval(hostCommentPollRef.current);
    stopLocalMedia();
    setMyStream(null);
    setViewerCount(null);
    setEndedSummary(summary);
    loadStreams();
    if (lobbyTab === 'studio') loadStudioOverview();
  };

  const handleToggleMic = () => {
    if (!localMediaRef.current) return;
    const nextMuted = !isMicMuted;
    localMediaRef.current.getAudioTracks().forEach((t) => { t.enabled = !nextMuted; });
    setIsMicMuted(nextMuted);
    roomClientRef.current?.broadcast('stream-media-state', { isMicMuted: nextMuted, isCamOff });
  };

  const handleToggleCam = () => {
    if (!localMediaRef.current) return;
    const nextOff = !isCamOff;
    localMediaRef.current.getVideoTracks().forEach((t) => { t.enabled = !nextOff; });
    setIsCamOff(nextOff);
    roomClientRef.current?.broadcast('stream-media-state', { isMicMuted, isCamOff: nextOff });
  };

  const handleFlipBroadcastCamera = async () => {
    if (!myStream) return;
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    const { stream: nextMedia, videoAvailable } = await acquireCameraMic(nextFacing);
    if (!nextMedia) {
      toast.error('Could not switch camera.');
      return;
    }
    nextMedia.getAudioTracks().forEach((t) => { t.enabled = !isMicMuted; });
    if (localMediaRef.current) {
      localMediaRef.current.getTracks().forEach((t) => t.stop());
    }
    localMediaRef.current = nextMedia;
    setLocalMediaStream(nextMedia);
    setIsCamOff(!videoAvailable);
    roomClientRef.current?.setLocalStream(nextMedia, 'broadcaster');
    roomClientRef.current?.broadcast('stream-media-state', { isMicMuted, isCamOff: !videoAvailable });
  };

  const handleLoadHostViewers = useCallback(async () => {
    if (!myStream?.id || !user?.uid) return;
    setLoadingHostViewers(true);
    try {
      const list = await svc().getLiveViewers(myStream.id, { viewerId: user.uid, hydrate: true, limit: 50 });
      setHostViewers(Array.isArray(list) ? list : []);
    } catch (e) {
      __log.warn('[Live] audience roster failed', e?.message);
    } finally {
      setLoadingHostViewers(false);
    }
  }, [myStream?.id, user?.uid]);

  useEffect(() => {
    if (!myStream?.id || hostPanelTab !== 'viewers') return undefined;
    handleLoadHostViewers();
    const id = setInterval(handleLoadHostViewers, 8000);
    return () => clearInterval(id);
  }, [myStream?.id, hostPanelTab, handleLoadHostViewers]);

  const handleHostSendComment = async () => {
    const text = hostCommentText.trim();
    if (!text || !myStream?.id || !user?.uid) return;
    try {
      const saved = await svc().sendLiveComment(myStream.id, user.uid, text.slice(0, 300));
      setHostCommentText('');
      if (saved) {
        setHostComments((prev) => mergeCommentLists(prev, [saved]));
        roomClientRef.current?.broadcast('live-comment', { comment: saved });
      }
    } catch (err) {
      toast.error(err?.message || 'Could not send message.');
    }
  };

  const handleHostPinComment = async (comment) => {
    if (!myStream?.id || !user?.uid) return;
    const isAlreadyPinned = myStream.pinnedComment?.id && myStream.pinnedComment.id === comment?.id;
    const nextPinned = isAlreadyPinned ? null : comment;
    try {
      await svc().updateLiveStreamSettings(myStream.id, user.uid, { pinnedComment: nextPinned });
      setMyStream((prev) => prev ? ({ ...prev, pinnedComment: nextPinned }) : prev);
      roomClientRef.current?.broadcast('live-pinned-comment', { pinnedComment: nextPinned });
      toast.success(nextPinned ? 'Comment pinned to broadcast' : 'Comment unpinned');
    } catch (err) {
      toast.error(err?.message || 'Could not update pinned comment.');
    }
  };

  const handleHostDeleteComment = async (commentId) => {
    if (!myStream?.id || !user?.uid || !commentId) return;
    try {
      await svc().deleteLiveComment(myStream.id, commentId, user.uid);
      setHostComments((prev) => prev.filter((c) => c.id !== commentId));
      roomClientRef.current?.broadcast('live-comment-deleted', { commentId });
    } catch (err) {
      toast.error(err?.message || 'Could not delete message.');
    }
  };

  // Unmount while LIVE: stop the stream server-side and clear timers + tracks
  useEffect(() => {
    return () => {
        if (viewerPollRef.current) clearInterval(viewerPollRef.current);
      if (hostCommentPollRef.current) clearInterval(hostCommentPollRef.current);
      if (previewStreamRef.current) {
        previewStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (localMediaRef.current) {
        localMediaRef.current.getTracks().forEach((t) => t.stop());
      }
      if (roomClientRef.current) {
        roomClientRef.current.leaveRoom();
      }
      if (myStreamRef.current && user?.uid) {
        svc().endLiveStream(myStreamRef.current.id, user.uid).catch((e) => {
          __log.warn('[Live] end-stream on unmount failed', e?.message);
        });
      }
    };
  }, [user?.uid]);

  const handleWatch = useCallback(async (stream) => {
    if (!user?.uid) { toast.error('Sign in to watch.'); return; }
    setWatchViewers(stream?.viewerCount ?? stream?.stats?.totalViewers ?? null);
    setWatching(stream);
    setComments([]);
    setShowGifts(false);
    setRemoteVideoReady(false);
    setRemoteHasVideoTrack(false);
    setHostMediaState({ isMicMuted: false, isCamOff: false });
    setShowWatchSafetyMenu(false);
    setConfirmBlockHost(false);
    joinedRef.current = false;
  }, [user?.uid]);

  // A live_started notification deep-links to `/live?stream={id}`.
  // Open from discovery if public, or fetch directly via getLiveStream (which supports followers visibility!).
  useEffect(() => {
    if (!deepLinkStreamId || watching || handledDeepLinkRef.current === deepLinkStreamId) return;
    const target = activeStreams.find((s) => s.id === deepLinkStreamId);
    if (target) {
      handledDeepLinkRef.current = deepLinkStreamId;
      handleWatch(target);
      return;
    }
    if (loading || !user?.uid) return;
    handledDeepLinkRef.current = deepLinkStreamId;
    svc()
      .getLiveStream(deepLinkStreamId, { forceFresh: true, viewerId: user?.uid })
      .then((stream) => {
        if (!stream) {
          toast.info('This live broadcast could not be found.');
          return;
        }
        if (stream.status === 'live') {
          handleWatch(stream);
        } else {
          toast.info('This live broadcast has ended.');
        }
      })
      .catch((err) => {
        toast.error(err?.message || 'Unable to open this live broadcast.');
      });
  }, [deepLinkStreamId, activeStreams, loading, watching, user?.uid, handleWatch]);

  // Follow status check for the currently watched host
  useEffect(() => {
    const hostId = watching?.userId;
    if (!hostId || !user?.uid || hostId === user.uid) {
      setWatchFollowStatus({ isFollowing: false, requestStatus: null, loading: false });
      return;
    }
    let active = true;
    getUserService()
      .getFollowStatus(user.uid, hostId)
      .then((res) => {
        if (!active) return;
        setWatchFollowStatus({
          isFollowing: Boolean(res?.isFollowing),
          requestStatus: res?.requestStatus || null,
          loading: false,
        });
      })
      .catch(() => {
        if (active) setWatchFollowStatus({ isFollowing: false, requestStatus: null, loading: false });
      });
    return () => { active = false; };
  }, [watching?.userId, user?.uid]);

  useEffect(() => {
    const hostId = watching?.userId;
    if (!hostId || !user?.uid) return undefined;
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail || detail.targetUserId !== hostId || !detail.followState) return;
      if (detail.actorUserId && detail.actorUserId !== user.uid) return;
      setWatchFollowStatus({
        isFollowing: detail.followState === 'following',
        requestStatus: detail.followState === 'requested' ? 'pending' : null,
        loading: false,
      });
    };
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    return () => window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
  }, [watching?.userId, user?.uid]);

  const handleToggleFollowHost = async () => {
    const hostId = watching?.userId;
    if (!hostId || !user?.uid || hostId === user.uid || watchFollowStatus.loading) return;
    const prevStatus = {
      isFollowing: Boolean(watchFollowStatus.isFollowing),
      requestStatus: watchFollowStatus.requestStatus || null,
    };
    const optimistic = prevStatus.isFollowing || prevStatus.requestStatus === 'pending'
      ? { isFollowing: false, requestStatus: null }
      : { isFollowing: true, requestStatus: null };
    setWatchFollowStatus({ ...optimistic, loading: true });
    try {
      const userSvc = getUserService();
      if (prevStatus.isFollowing) {
        await userSvc.unfollowUser(user.uid, hostId);
        setWatchFollowStatus({ isFollowing: false, requestStatus: null, loading: false });
        toast.success('Unfollowed host');
      } else if (prevStatus.requestStatus === 'pending') {
        await userSvc.cancelFollowRequest(user.uid, hostId);
        setWatchFollowStatus({ isFollowing: false, requestStatus: null, loading: false });
        toast.info('Follow request cancelled');
      } else {
        const res = await userSvc.followUser(user.uid, hostId);
        if (res?.requested || res?.requestStatus === 'pending') {
          setWatchFollowStatus({ isFollowing: false, requestStatus: 'pending', loading: false });
          toast.success('Follow request sent');
        } else {
          setWatchFollowStatus({ isFollowing: true, requestStatus: null, loading: false });
          toast.success('Following host');
        }
      }
    } catch (err) {
      toast.error(err?.message || 'Follow action failed.');
      setWatchFollowStatus({ ...prevStatus, loading: false });
    }
  };

  const spawnFloatingHeart = useCallback((emoji = '❤️') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const leftOffset = 10 + Math.round(Math.random() * 55);
    setFloatingHearts((prev) => [...prev.slice(-14), { id, emoji, leftOffset }]);
    setTimeout(() => {
      setFloatingHearts((prev) => prev.filter((h) => h.id !== id));
    }, 1600);
  }, []);

  // Watch session effect: join stream + WebRTC room + poll stream & comments
  useEffect(() => {
    const watchStreamId = watching?.id;
    if (!watchStreamId || !user?.uid) return undefined;

    if (!joinedRef.current) {
      joinedRef.current = true;
      svc().joinLiveStream(watchStreamId, user.uid).catch((e) => {
        __log.warn('[Live] join-stream failed; viewer may not be counted', e?.message);
      });
    }

    const watchClient = createRealtimeRoomClient();
    watchClientRef.current = watchClient;
    const unsubWs = watchClient.subscribe((ev) => {
      if (ev.type === 'remote-stream' && ev.stream) {
        const hasVideo = ev.stream.getVideoTracks().length > 0;
        setRemoteHasVideoTrack(hasVideo);
        setRemoteVideoReady(true);
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = ev.stream;
          remoteVideoRef.current.play?.().catch(logIgnored('src/screens/LiveScreen.jsx:watchPlay'));
        }
      } else if (ev.type === 'live-comment' && ev.comment) {
        if (!hiddenAuthorsRef.current.has(ev.comment.userId)) {
          setComments((prev) => mergeCommentLists(prev, [ev.comment]));
        }
      } else if (ev.type === 'live-comment-deleted' && ev.commentId) {
        setComments((prev) => prev.filter((c) => c.id !== ev.commentId));
      } else if (ev.type === 'live-pinned-comment') {
        setWatching((w) => w ? ({ ...w, pinnedComment: ev.pinnedComment || null }) : w);
      } else if (ev.type === 'stream-media-state') {
        setHostMediaState({
          isMicMuted: Boolean(ev.isMicMuted),
          isCamOff: Boolean(ev.isCamOff),
        });
      } else if (ev.type === 'live-reaction') {
        spawnFloatingHeart(ev.emoji || '❤️');
      } else if (ev.type === 'live-gift') {
        triggerCelebration('watch', {
          kind: 'gift',
          actor: resolveActorName([ev.senderName], ev.senderId || ev.userId),
          emoji: ev.emoji || '🎁',
          label: `sent ${ev.giftName || 'a gift'} (${ev.coinValue || 0} coins)`,
        });
      } else if (ev.type === 'live-tip') {
        triggerCelebration('watch', {
          kind: 'tip',
          actor: resolveActorName([ev.senderName], ev.senderId || ev.userId),
          emoji: '✨',
          label: `tipped ${ev.amount || 0} coins`,
          note: ev.note || null,
        });
      }
    });

    watchClient.joinRoom(`live:${watchStreamId}`, {
      userId: user.uid,
      displayName: resolveActorName([user.displayName, user.username], user.uid),
      role: 'viewer',
    });

    const loadComments = async () => {
      try {
        const list = await svc().getLiveComments(watchStreamId, { limit: 50, viewerId: user.uid });
        setComments((prev) => mergeCommentLists(prev, Array.isArray(list) ? list : []));
      } catch (e) {
        __log.warn('[Live] comment poll failed; keeping last list', e?.message);
      }
    };
    loadComments();
    commentPollRef.current = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadComments();
    }, POLL_MS);

    watchPollRef.current = setInterval(async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const fresh = await svc().getLiveStream(watchStreamId, { forceFresh: true, viewerId: user?.uid });
        if (fresh && fresh.status === 'live') {
          setWatching((w) => (w ? { ...w, ...fresh } : fresh));
          setWatchViewers(fresh.viewerCount ?? fresh.stats?.totalViewers ?? null);
        } else {
          setWatching(null);
          if (deepLinkStreamId) {
            setSearchParams({}, { replace: true });
          }
          toast.info('Stream has ended.');
        }
      } catch (e) {
        __log.warn('[Live] stream poll failed; keeping last state', e?.message);
      }
    }, POLL_MS);

    return () => {
      unsubWs();
      watchClient.leaveRoom();
      watchClientRef.current = null;
      if (commentPollRef.current) clearInterval(commentPollRef.current);
      if (watchPollRef.current) clearInterval(watchPollRef.current);
      if (joinedRef.current) {
        svc().leaveLiveStream(watchStreamId, user.uid).catch((e) => {
          __log.warn('[Live] leave-stream failed; viewer count may linger', e?.message);
        });
        joinedRef.current = false;
      }
    };
  }, [watching?.id, user?.uid, user?.displayName, user?.username, deepLinkStreamId, setSearchParams, spawnFloatingHeart, triggerCelebration]);

  const handleCloseWatch = () => {
    setWatching(null);
    if (deepLinkStreamId) {
      setSearchParams({}, { replace: true });
    }
  };

  const handleSendComment = async () => {
    const text = commentText.trim();
    if (!text || !watching || !user?.uid) return;
    try {
      const saved = await svc().sendLiveComment(watching.id, user.uid, text.slice(0, 300));
      setCommentText('');
      if (saved) {
        setComments((prev) => mergeCommentLists(prev, [saved]));
        watchClientRef.current?.broadcast('live-comment', { comment: saved });
      }
    } catch (err) {
      toast.error(err?.message || 'Could not send comment.');
    }
  };

  const handleDeleteLiveComment = async (commentId) => {
    if (!watching || !user?.uid) return;
    try {
      await svc().deleteLiveComment(watching.id, commentId, user.uid);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      watchClientRef.current?.broadcast('live-comment-deleted', { commentId });
    } catch (err) {
      toast.error(err?.message || 'Could not delete that message.');
    }
  };

  const handleSendGift = async (gift) => {
    if (!watching || !user?.uid) return false;
    try {
      const streamerId = watching.userId || watching.ownerId;
      if (!streamerId) throw new Error('Streamer unknown.');
      const res = await svc().sendLiveGift(watching.id, user.uid, streamerId, gift.id);
      if (res?.success) {
        if (typeof res.newBalance === 'number') setWalletBalance(res.newBalance);
        const senderLabel = resolveActorName([user.displayName, user.username], user.uid);
        toast.success(`${gift.emoji} ${gift.name} sent!`);
        triggerCelebration('watch', {
          kind: 'gift',
          actor: senderLabel,
          emoji: gift.emoji,
          label: `sent ${gift.name} (${gift.coinValue} coins)`,
        });
        watchClientRef.current?.broadcast('live-gift', {
          senderId: user.uid,
          senderName: senderLabel,
          giftName: gift.name,
          emoji: gift.emoji,
          coinValue: gift.coinValue,
        });
        return true;
      }
      return false;
    } catch (err) {
      toast.error(err?.message || 'Gift could not be sent.');
      return false;
    }
  };

  const handleSendTip = async (amount, note = '') => {
    if (!watching || !user?.uid) return false;
    try {
      const res = await svc().sendLiveTip(watching.id, user.uid, amount);
      if (res?.success) {
        if (typeof res.newBalance === 'number') setWalletBalance(res.newBalance);
        const senderLabel = resolveActorName([user.displayName, user.username], user.uid);
        toast.success(`Tipped ${amount} coins!`);
        triggerCelebration('watch', {
          kind: 'tip',
          actor: senderLabel,
          emoji: '✨',
          label: `tipped ${amount} coins`,
          note: note || null,
        });
        watchClientRef.current?.broadcast('live-tip', {
          senderId: user.uid,
          senderName: senderLabel,
          amount,
          note: note || null,
        });
        if (note) {
          const highlightText = `[Tip · ${amount} coins] ${note}`;
          const saved = await svc().sendLiveComment(watching.id, user.uid, highlightText).catch(() => null);
          if (saved) {
            setComments((prev) => mergeCommentLists(prev, [saved]));
            watchClientRef.current?.broadcast('live-comment', { comment: saved });
          }
        }
        return true;
      }
      return false;
    } catch (err) {
      toast.error(err?.message || 'Tip could not be sent.');
      return false;
    }
  };

  const handleSendReaction = () => {
    spawnFloatingHeart('❤️');
    watchClientRef.current?.broadcast('live-reaction', { emoji: '❤️' });
  };

  const handleShareStream = async (streamObj) => {
    if (!streamObj?.id) return;
    const url = `${window.location.origin}/live?stream=${streamObj.id}`;
    try {
      const res = await shareUrl(url, {
        title: streamObj.title || 'Live on Arvdoul',
        text: `Watch ${streamerName(streamObj)} live on Arvdoul`,
      });
      if (res.copied) toast.success('Broadcast link copied to clipboard');
      else if (res.shared) toast.success('Broadcast shared');
    } catch {
      toast.error('Could not copy broadcast link.');
    }
  };

  const handleBlockHost = async () => {
    if (!watching?.userId || !user?.uid) return;
    try {
      await getUserService().blockUser(user.uid, watching.userId);
      hiddenAuthorsRef.current.add(watching.userId);
      toast.success('Host blocked. Stream closed.');
      handleCloseWatch();
      loadStreams();
    } catch (err) {
      toast.error(err?.message || 'Could not block user.');
    }
  };

  const handleReportHost = async () => {
    if (!watching?.userId || !user?.uid) return;
    try {
      await getUserService().reportUser(
        user.uid,
        watching.userId,
        'inappropriate_live_stream',
        `Reported live stream ${watching.id}: ${watching.title || ''}`
      );
      setShowWatchSafetyMenu(false);
      toast.success('Broadcast reported to moderation.');
    } catch (err) {
      toast.error(err?.message || 'Could not submit report.');
    }
  };

  const streamerName = (stream) =>
    resolveActorName(
      [stream?.streamerName, stream?.userName, stream?.userProfile?.displayName, stream?.streamerUsername],
      stream?.userId
    );

  // Filtered discovery streams
  const filteredStreams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeStreams.filter((s) => {
      if (selectedCategory !== 'All' && (s.category || 'General') !== selectedCategory) return false;
      if (!q) return true;
      const hay = `${s.title || ''} ${s.streamerName || ''} ${s.category || ''} ${s.streamerUsername || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [activeStreams, selectedCategory, searchQuery]);

  const showRemoteVideo = remoteVideoReady && remoteHasVideoTrack && !hostMediaState.isCamOff;
  const watchSupportsMonetization =
    watching &&
    watching.userId !== user?.uid &&
    (watching.monetization?.giftsEnabled !== false || watching.monetization?.tipsEnabled !== false);
  const watchCoinGoal = Number(watching?.monetization?.coinGoal) || 0;
  const watchCoinsEarned = Number(watching?.stats?.coinsEarned) || 0;
  const watchGoalPct = watchCoinGoal > 0 ? Math.min(100, Math.round((watchCoinsEarned / watchCoinGoal) * 100)) : 0;

  const hostCoinGoal = Number(hostEarnings.coinGoal) || 0;
  const hostGoalPct = hostCoinGoal > 0 ? Math.min(100, Math.round((hostEarnings.coinsEarned / hostCoinGoal) * 100)) : 0;

  return (
    <div className={isDark ? 'min-h-[100dvh] bg-arv-canvas text-onmedia pb-24' : 'min-h-[100dvh] bg-arv-canvas text-arv-ink pb-24'}>
      {/* Header */}
      <ScreenHeader
        title="Live Broadcasts"
        subtitle={activeStreams.length > 0 ? `${formatCount(activeStreams.length)} active now` : 'Real-time creator streams'}
        onBack={hasTopAppBar ? undefined : () => navigate(-1)}
        actions={
          <div className="flex items-center gap-2 shrink-0">
            {user?.uid && (
              <button
                type="button"
                onClick={() => navigate('/coins')}
                aria-label="Wallet coin balance"
                className={
                  isDark
                    ? 'min-h-[44px] px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-semibold flex items-center gap-1.5 tabular-nums cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                    : 'min-h-[44px] px-3 py-2 rounded-xl bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border border-arv-line text-xs font-semibold flex items-center gap-1.5 tabular-nums cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                }
              >
                <Coins className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
                <span>{loadingBalance && walletBalance == null ? '…' : formatCount(walletBalance)}</span>
              </button>
            )}
            {myStream && (
              <span className="hidden sm:inline-flex px-3 py-1.5 rounded-full bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] text-xs font-semibold items-center gap-1.5 tabular-nums">
                <span className="w-2 h-2 rounded-full bg-[var(--arv-error)] animate-pulse" /> LIVE · <LiveElapsed startedAt={myStream?.startedAt} />
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowStartModal(true)}
              disabled={Boolean(myStream)}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-sm font-semibold disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <Radio className="w-4 h-4" aria-hidden="true" />
              <span>{myStream ? 'Streaming' : 'Go Live'}</span>
            </button>
          </div>
        }
      />

      {/* Broadcaster In-Stream Studio Cockpit */}
      {myStream && (
        <section aria-label="Live broadcast studio" className="max-w-6xl mx-auto px-4 pt-5">
          <div
            data-material-tier={materialTier}
            className="rounded-3xl overflow-hidden border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[var(--arv-bg-dark-glass)] text-onmedia shadow-xl"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12">
              {/* Left: Video Preview + Controls + Monetization Progress */}
              <div className="lg:col-span-7 flex flex-col border-b lg:border-b-0 lg:border-r border-white/10">
                <div className="aspect-video w-full bg-black relative flex items-center justify-center overflow-hidden">
                  {localMediaStream && !isCamOff ? (
                    <video
                      ref={localVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="text-center px-4 text-onmedia-muted text-sm">
                      <Camera className="w-9 h-9 mx-auto mb-2 opacity-60" />
                      {localMediaStream ? 'Camera paused (audio live)' : 'Broadcast active (audio/video capture disabled)'}
                    </div>
                  )}

                  {/* Top status pills */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-md bg-[var(--arv-error)] text-onmedia text-xs font-semibold tabular-nums flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                      LIVE · <LiveElapsed startedAt={myStream?.startedAt} />
                    </span>
                    <span className={`px-2.5 py-1 rounded-md border border-white/10 text-onmedia text-xs font-medium flex items-center gap-1.5 tabular-nums ${blurEnabled ? 'bg-black/70 backdrop-blur' : 'bg-[var(--arv-bg-dark-glass)]'}`}>
                      <Eye className="w-3.5 h-3.5" aria-hidden="true" /> {viewerCount ?? '—'} viewers
                    </span>
                  </div>

                  {/* Celebratory Gift / Tip Overlay for Host */}
                  <AnimatePresence>
                    {hostCelebration && (
                      <motion.div
                        initial={motionEnabled ? { y: 20, opacity: 0 } : false}
                        animate={{ y: 0, opacity: 1 }}
                        exit={motionEnabled ? { y: -12, opacity: 0 } : undefined}
                        transition={motionEnabled ? undefined : { duration: 0 }}
                        className={`absolute bottom-3 left-3 right-3 p-3 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] flex items-center gap-3 shadow-xl ${blurEnabled ? 'bg-black/90 backdrop-blur' : 'bg-black'}`}
                      >
                        <span className="text-2xl leading-none" aria-hidden="true">{hostCelebration.emoji}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-[var(--arv-warning)] truncate">
                            {hostCelebration.actor} {hostCelebration.label}
                          </p>
                          {hostCelebration.note && (
                            <p className="text-xs text-onmedia-muted mt-0.5 break-words">{hostCelebration.note}</p>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Live Earnings & Goal Bar */}
                <div className="px-4 py-3 bg-white/[0.03] border-t border-white/10 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-onmedia truncate">{myStream.title}</p>
                      <p className="text-xs text-onmedia-muted truncate">
                        {myStream.category || 'General'} · {myStream.visibility} broadcast
                      </p>
                    </div>
                    <div className="flex items-center gap-4 text-xs tabular-nums">
                      <span className="flex items-center gap-1.5 text-[var(--arv-warning)] font-semibold">
                        <Coins className="w-4 h-4" aria-hidden="true" />
                        {formatCount(hostEarnings.coinsEarned)} earned
                      </span>
                      <span className="text-onmedia-muted">
                        {formatCount(hostEarnings.totalGifts)} gifts · {formatCount(hostEarnings.totalTips)} tips
                      </span>
                    </div>
                  </div>

                  {hostCoinGoal > 0 && (
                    <div>
                      <div className="flex items-center justify-between text-[11px] text-onmedia-muted mb-1 tabular-nums">
                        <span className="flex items-center gap-1">
                          <Target className="w-3.5 h-3.5 text-[var(--arv-error)]" aria-hidden="true" /> Stream Coin Goal
                        </span>
                        <span>{formatCount(hostEarnings.coinsEarned)} / {formatCount(hostCoinGoal)} ({hostGoalPct}%)</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${hostGoalPct}%`, background: BRAND_GRADIENT }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Host Controls Bar */}
                <div className="p-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
                      onClick={handleToggleMic}
                      className="min-h-[44px] min-w-[44px] p-2.5 rounded-xl bg-white/10 hover:bg-white/15 cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      {isMicMuted ? <MicOff className="w-4 h-4 text-[var(--arv-error)]" /> : <Mic className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      aria-label={isCamOff ? 'Turn camera on' : 'Turn camera off'}
                      onClick={handleToggleCam}
                      className="min-h-[44px] min-w-[44px] p-2.5 rounded-xl bg-white/10 hover:bg-white/15 cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      {isCamOff ? <VideoOff className="w-4 h-4 text-[var(--arv-error)]" /> : <Video className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      aria-label="Switch camera"
                      onClick={handleFlipBroadcastCamera}
                      className="min-h-[44px] min-w-[44px] p-2.5 rounded-xl bg-white/10 hover:bg-white/15 cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <SwitchCamera className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Share broadcast link"
                      onClick={() => handleShareStream(myStream)}
                      className="min-h-[44px] min-w-[44px] p-2.5 rounded-xl bg-white/10 hover:bg-white/15 cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Edit broadcast settings"
                      onClick={() => setShowEditSettingsModal(true)}
                      className="min-h-[44px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 cursor-pointer flex items-center gap-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                      <span className="hidden sm:inline">Settings</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleStopLive}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-xs font-semibold flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <PhoneOff className="w-4 h-4" /> End Stream
                  </button>
                </div>
              </div>

              {/* Right: Host Live Chat & Audience Roster */}
              <div className="lg:col-span-5 flex flex-col h-[420px] lg:h-auto lg:max-h-[540px]">
                <div className="flex items-center gap-2 p-3 border-b border-white/10">
                  <button
                    type="button"
                    onClick={() => setHostPanelTab('chat')}
                    className={`flex-1 min-h-[40px] rounded-xl text-xs font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      hostPanelTab === 'chat' ? 'bg-white/15 text-onmedia' : 'text-onmedia-muted hover:text-onmedia'
                    }`}
                  >
                    Live Chat ({formatCount(hostComments.length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setHostPanelTab('viewers')}
                    className={`flex-1 min-h-[40px] rounded-xl text-xs font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      hostPanelTab === 'viewers' ? 'bg-white/15 text-onmedia' : 'text-onmedia-muted hover:text-onmedia'
                    }`}
                  >
                    Audience ({viewerCount ?? '—'})
                  </button>
                </div>

                {hostPanelTab === 'chat' ? (
                  <>
                    {myStream.pinnedComment && (
                      <div className="px-3.5 py-2 bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border-b border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] flex items-center gap-2 text-xs">
                        <Pin className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />
                        <p className="flex-1 min-w-0 truncate text-[var(--arv-warning)]">
                          <span className="font-semibold">{resolveActorName([myStream.pinnedComment.displayName], myStream.pinnedComment.userId)}: </span>
                          {myStream.pinnedComment.content}
                        </p>
                        <button
                          type="button"
                          onClick={() => handleHostPinComment(myStream.pinnedComment)}
                          aria-label="Unpin comment"
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[var(--arv-warning)] hover:text-onmedia hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          <PinOff className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
                      {hostComments.length === 0 ? (
                        <p className="text-onmedia-muted text-xs text-center pt-10">
                          Viewer chat messages will appear here in real time.
                        </p>
                      ) : (
                        hostComments.map((c, idx) => {
                          const cName = resolveActorName([c.displayName, c.userName], c.userId);
                          const isHostMsg = c.userId === user?.uid;
                          const isPinned = myStream.pinnedComment?.id && myStream.pinnedComment.id === c.id;
                          return (
                            <div key={c.id || idx} className="text-xs flex items-start gap-2 group">
                              <LazyImage
                                src={resolveAvatarUrl(c.avatar, cName, c.userId)}
                                alt=""
                                aria-hidden="true"
                                className="w-6 h-6 rounded-full object-cover shrink-0 mt-0.5"
                              />
                              <div className="flex-1 min-w-0">
                                <span className={`font-semibold ${isHostMsg ? 'text-[var(--arv-error)]' : 'text-arvdoul-purple'}`}>
                                  {cName}
                                </span>
                                {isHostMsg && (
                                  <span className="ml-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--arv-error)]">
                                    Host
                                  </span>
                                )}
                                <span className="text-onmedia-muted ml-1.5 break-words">{c.content || c.comment}</span>
                              </div>
                              {c.id && (
                                <div className="flex items-center gap-0.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleHostPinComment(c)}
                                    aria-label={isPinned ? 'Unpin comment' : 'Pin comment'}
                                    className={`min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isPinned ? 'text-[var(--arv-warning)]' : 'text-onmedia-muted hover:text-onmedia'}`}
                                  >
                                    <Pin className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleHostDeleteComment(c.id)}
                                    aria-label="Delete message"
                                    className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-onmedia-muted hover:text-[var(--arv-error)] hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>

                    <div className="p-3 border-t border-white/10 flex items-center gap-2">
                      <input
                        aria-label="Host reply input"
                        value={hostCommentText}
                        onChange={(e) => setHostCommentText(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleHostSendComment()}
                        placeholder="Reply as host…"
                        className="flex-1 min-h-[44px] px-3.5 py-2 rounded-full bg-white/10 text-xs text-onmedia placeholder:text-onmedia-muted outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      />
                      <button
                        type="button"
                        onClick={handleHostSendComment}
                        aria-label="Send host reply"
                        style={{ background: BRAND_GRADIENT }}
                        className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        <Send className="w-4 h-4" />
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px] text-onmedia-muted mb-1">
                      <span>Active viewers</span>
                      <button
                        type="button"
                        onClick={handleLoadHostViewers}
                        className="min-h-[36px] px-2.5 rounded-lg flex items-center gap-1 hover:text-onmedia hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingHostViewers ? 'animate-spin' : ''}`} /> Refresh
                      </button>
                    </div>
                    {loadingHostViewers && hostViewers.length === 0 ? (
                      <div className="space-y-2">
                        {[1, 2, 3].map((k) => (
                          <div key={k} className="h-10 rounded-xl bg-white/[0.06] animate-pulse" />
                        ))}
                      </div>
                    ) : hostViewers.length === 0 ? (
                      <p className="text-onmedia-muted text-xs text-center pt-10">
                        No active viewers in the room yet.
                      </p>
                    ) : (
                      hostViewers.map((v) => {
                        const vName = resolveActorName([v.displayName, v.username], v.userId);
                        return (
                          <div key={v.id || v.userId} className="flex items-center justify-between gap-2.5 p-2 rounded-xl bg-white/[0.04]">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <LazyImage
                                src={resolveAvatarUrl(v.avatar, vName, v.userId)}
                                alt=""
                                aria-hidden="true"
                                className="w-8 h-8 rounded-full object-cover shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1">
                                  <span className="text-xs font-semibold text-onmedia truncate">{vName}</span>
                                  {v.isVerified && <CheckCircle2 className="w-3.5 h-3.5 text-arvdoul-blue shrink-0" />}
                                </div>
                                {v.username && <p className="text-[11px] text-onmedia-muted truncate">@{v.username}</p>}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Viewer Theater Overlay (Dark cinema surface per standard media player design) */}
      <AnimatePresence>
        {watching && (
          <motion.div
            initial={motionEnabled ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={motionEnabled ? { opacity: 0 } : undefined}
            transition={motionEnabled ? undefined : { duration: 0 }}
            className="fixed inset-0 z-50 bg-black text-onmedia flex flex-col"
          >
            {/* Top Theater Bar */}
            <div className={`flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/10 ${blurEnabled ? 'bg-black/75 backdrop-blur' : 'bg-black'}`}>
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={handleCloseWatch}
                  aria-label="Close live stream"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <X className="w-5 h-5" />
                </button>

                <LazyImage
                  src={resolveAvatarUrl(watching.streamerAvatar || watching.userProfile?.photoURL, streamerName(watching), watching.userId)}
                  alt=""
                  aria-hidden="true"
                  className="w-9 h-9 rounded-full object-cover border border-white/20 shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="text-sm font-semibold truncate">{streamerName(watching)}</span>
                    {watching.streamerVerified && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-arvdoul-blue shrink-0" />
                    )}
                  </div>
                  <p className="text-[11px] text-onmedia-muted truncate">{watching.title || 'Live broadcast'}</p>
                </div>

                {watching.userId && watching.userId !== user?.uid && (
                  <button
                    type="button"
                    onClick={handleToggleFollowHost}
                    disabled={watchFollowStatus.loading}
                    className={`min-h-[40px] px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1 shrink-0 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      watchFollowStatus.isFollowing
                        ? 'bg-white/15 text-onmedia hover:bg-white/20'
                        : watchFollowStatus.requestStatus === 'pending'
                          ? 'bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)]'
                          : 'bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia'
                    }`}
                  >
                    {watchFollowStatus.isFollowing ? <UserCheck className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
                    <span>
                      {watchFollowStatus.isFollowing
                        ? 'Following'
                        : watchFollowStatus.requestStatus === 'pending'
                          ? 'Requested'
                          : 'Follow'}
                    </span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0 text-xs font-semibold tabular-nums">
                <span className="px-2.5 py-1 rounded-md bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)] flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[var(--arv-error)] animate-pulse" /> LIVE
                </span>
                <span className="px-2.5 py-1 rounded-md bg-white/10 flex items-center gap-1">
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" /> {watchViewers ?? '—'}
                </span>
                <button
                  type="button"
                  onClick={() => handleShareStream(watching)}
                  aria-label="Share broadcast"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Share2 className="w-4 h-4" />
                </button>
                {watching.userId !== user?.uid && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => { setShowWatchSafetyMenu((v) => !v); setConfirmBlockHost(false); }}
                      aria-label="Safety and report options"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <ShieldAlert className="w-4 h-4 text-onmedia-muted" />
                    </button>
                    {showWatchSafetyMenu && (
                      <div className="absolute right-0 mt-1 w-52 rounded-2xl border border-white/15 bg-[var(--arv-bg-dark-glass)] shadow-2xl p-1.5 z-40 text-xs">
                        <button
                          type="button"
                          onClick={handleReportHost}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 text-left flex items-center gap-2 text-[var(--arv-warning)] cursor-pointer"
                        >
                          <ShieldAlert className="w-4 h-4" /> Report Broadcast
                        </button>
                        {!confirmBlockHost ? (
                          <button
                            type="button"
                            onClick={() => setConfirmBlockHost(true)}
                            className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 text-left flex items-center gap-2 text-[var(--arv-error)] cursor-pointer"
                          >
                            <Ban className="w-4 h-4" /> Block Host
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleBlockHost}
                            className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] text-left flex items-center gap-2 text-[var(--arv-error)] font-semibold cursor-pointer"
                          >
                            <Ban className="w-4 h-4" /> Confirm Block Host
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Video / Stage Canvas */}
            <div className="flex-1 flex items-center justify-center px-4 relative overflow-hidden">
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                className={showRemoteVideo ? 'w-full h-full object-contain' : 'w-px h-px opacity-0 pointer-events-none absolute'}
              />

              {!showRemoteVideo && (
                <div className="text-center max-w-md z-10">
                  <div className="w-24 h-24 mx-auto mb-4 rounded-full p-1" style={{ background: BRAND_GRADIENT }}>
                    <LazyImage
                      src={resolveAvatarUrl(watching.streamerAvatar || watching.userProfile?.photoURL, streamerName(watching), watching.userId)}
                      alt={streamerName(watching)}
                      className="w-full h-full rounded-full object-cover border-2 border-black"
                    />
                  </div>
                  <h2 className="text-2xl font-bold mb-1">{streamerName(watching)}</h2>
                  <p className="text-onmedia-muted text-sm mb-3">{watching.title || 'Live stream'}</p>
                  <div className="flex items-center justify-center gap-4 text-xs text-onmedia-muted tabular-nums">
                    <span className="flex items-center gap-1"><Users className="w-4 h-4" /> {watchViewers ?? '—'} watching</span>
                    <span className="flex items-center gap-1">
                      <Wifi className="w-4 h-4 text-[var(--arv-success)]" />
                      {remoteVideoReady ? (hostMediaState.isCamOff ? 'Camera paused' : 'Audio live') : 'Connected'}
                    </span>
                  </div>
                </div>
              )}

              {/* Pinned Comment & Coin Goal Overlays */}
              <div className="absolute top-3 left-3 right-3 z-20 flex flex-col gap-2 pointer-events-none max-w-md">
                {watching.pinnedComment && (
                  <div className={`px-3.5 py-2 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] text-xs flex items-center gap-2 shadow-lg ${blurEnabled ? 'bg-black/75 backdrop-blur' : 'bg-[var(--arv-bg-dark-glass)]'}`}>
                    <Pin className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />
                    <p className="truncate text-onmedia">
                      <span className="font-semibold text-[var(--arv-warning)]">{resolveActorName([watching.pinnedComment.displayName], watching.pinnedComment.userId)}: </span>
                      {watching.pinnedComment.content}
                    </p>
                  </div>
                )}

                {watchCoinGoal > 0 && (
                  <div className={`px-3.5 py-2 rounded-2xl border border-white/15 text-[11px] shadow-lg ${blurEnabled ? 'bg-black/70 backdrop-blur' : 'bg-[var(--arv-bg-dark-glass)]'}`}>
                    <div className="flex items-center justify-between text-onmedia-muted mb-1 tabular-nums">
                      <span className="flex items-center gap-1 font-medium">
                        <Target className="w-3.5 h-3.5 text-[var(--arv-error)]" aria-hidden="true" /> Stream Goal
                      </span>
                      <span className="font-semibold">{formatCount(watchCoinsEarned)} / {formatCount(watchCoinGoal)} ({watchGoalPct}%)</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/15 overflow-hidden">
                      <div className="h-full rounded-full transition-all duration-300" style={{ width: `${watchGoalPct}%`, background: BRAND_GRADIENT }} />
                    </div>
                  </div>
                )}
              </div>

              {/* Floating Gift / Tip Celebration Banner */}
              <AnimatePresence>
                {watchCelebration && (
                  <motion.div
                    initial={motionEnabled ? { y: 24, opacity: 0, scale: 0.96 } : false}
                    animate={{ y: 0, opacity: 1, scale: 1 }}
                    exit={motionEnabled ? { y: -12, opacity: 0 } : undefined}
                    transition={motionEnabled ? undefined : { duration: 0 }}
                    className={`absolute bottom-4 left-4 right-4 sm:right-auto sm:max-w-md z-20 p-3.5 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_45%,transparent)] flex items-center gap-3 shadow-2xl ${blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_95%,transparent)] backdrop-blur' : 'bg-[var(--arv-bg-dark-glass)]'}`}
                  >
                    <span className="text-3xl leading-none" aria-hidden="true">{watchCelebration.emoji}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-[var(--arv-warning)] truncate">
                        {watchCelebration.actor} {watchCelebration.label}
                      </p>
                      {watchCelebration.note && (
                        <p className="text-xs text-onmedia mt-0.5 break-words">{watchCelebration.note}</p>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Floating Heart Reaction Pulses */}
              <div aria-hidden="true" className="absolute bottom-4 right-4 w-24 h-44 pointer-events-none overflow-hidden z-20">
                {motionEnabled && (
                  <AnimatePresence>
                    {floatingHearts.map((h) => (
                      <motion.span
                        key={h.id}
                        initial={{ y: 0, opacity: 1, scale: 0.7 }}
                        animate={{ y: -140, opacity: 0, scale: 1.25 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 1.4, ease: 'easeOut' }}
                        style={{ left: `${h.leftOffset}%` }}
                        className="absolute bottom-0 text-xl"
                      >
                        {h.emoji}
                      </motion.span>
                    ))}
                  </AnimatePresence>
                )}
              </div>
            </div>

            {/* Interactive Live Chat & Input Bar */}
            <div className="h-64 sm:h-72 flex flex-col border-t border-white/10 bg-black">
              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
                {comments.length === 0 && (
                  <p className="text-onmedia-muted text-sm text-center pt-6">No comments yet — say hello!</p>
                )}
                {comments.map((c, i) => {
                  const cName = resolveActorName([c.displayName, c.userName], c.userId);
                  const isHostAuthor = c.userId === watching?.userId;
                  return (
                    <div key={c.id || i} className="text-sm flex items-start gap-2 group">
                      <LazyImage
                        src={resolveAvatarUrl(c.avatar, cName, c.userId)}
                        alt=""
                        aria-hidden="true"
                        className="w-6 h-6 rounded-full object-cover shrink-0 mt-0.5"
                      />
                      <div className="flex-1 min-w-0">
                        <span className={`font-semibold ${isHostAuthor ? 'text-[var(--arv-error)]' : 'text-arvdoul-purple'}`}>
                          {cName}
                        </span>
                        {isHostAuthor && (
                          <span className="ml-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--arv-error)]">
                            Host
                          </span>
                        )}
                        <span className="text-onmedia-muted ml-2 break-words">{c.content || c.comment}</span>
                      </div>
                      {(user?.uid === watching?.userId || user?.uid === c.userId) && c.id && (
                        <button
                          type="button"
                          onClick={() => handleDeleteLiveComment(c.id)}
                          aria-label="Delete live chat message"
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-onmedia-muted hover:text-[var(--arv-error)] hover:bg-white/10 opacity-75 hover:opacity-100 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="p-3 flex items-center gap-2 border-t border-white/10">
                {watchSupportsMonetization && (
                  <button
                    type="button"
                    onClick={() => setShowGifts((v) => !v)}
                    aria-label="Support creator with gifts or tips"
                    className={`min-h-[44px] min-w-[44px] px-3 rounded-full flex items-center justify-center gap-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      showGifts ? 'bg-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] text-[var(--arv-warning)]' : 'bg-white/10 hover:bg-white/20 text-[var(--arv-warning)]'
                    }`}
                  >
                    <Gift className="w-5 h-5" />
                    <span className="hidden sm:inline text-xs font-semibold">Support</span>
                  </button>
                )}
                <input
                  aria-label="Live stream chat input"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSendComment()}
                  placeholder="Say something…"
                  className="flex-1 min-h-[44px] px-4 py-2.5 rounded-full bg-white/10 outline-none text-sm text-onmedia placeholder:text-onmedia-muted focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                />
                <button
                  type="button"
                  onClick={handleSendReaction}
                  aria-label="Send heart reaction"
                  className="min-h-[44px] min-w-[44px] rounded-full bg-white/10 hover:bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Heart className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={handleSendComment}
                  aria-label="Send"
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] min-w-[44px] rounded-full text-onmedia flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Send className="w-5 h-5" />
                </button>
              </div>

              <LiveMonetizationSheet
                open={Boolean(showGifts && watchSupportsMonetization)}
                onClose={() => setShowGifts(false)}
                stream={watching}
                userBalance={walletBalance}
                loadingBalance={loadingBalance}
                giftTypes={giftTypes}
                tipSteps={liveConfig.TIPS?.STEPS}
                tipMin={liveConfig.TIPS?.MIN}
                tipMax={liveConfig.TIPS?.MAX}
                onSendGift={handleSendGift}
                onSendTip={handleSendTip}
                onTopUp={() => navigate('/coins')}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Lobby Content */}
      <main className="max-w-6xl mx-auto px-4 py-6 space-y-5">
        {/* Segmented Lobby Navigation + Search */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className={isDark ? 'inline-flex p-1 rounded-2xl bg-white/[0.05] border border-white/[0.08]' : 'inline-flex p-1 rounded-2xl bg-white border border-arv-line shadow-sm'}>
            <button
              type="button"
              onClick={() => setLobbyTab('discover')}
              className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                lobbyTab === 'discover'
                  ? (isDark ? 'bg-white/15 text-onmedia' : 'bg-[var(--arv-bg-dark)] text-onmedia')
                  : (isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink')
              }`}
            >
              <Radio className="w-3.5 h-3.5 text-[var(--arv-error)]" aria-hidden="true" />
              Discover Live
            </button>
            {user?.uid && (
              <button
                type="button"
                onClick={() => setLobbyTab('studio')}
                className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  lobbyTab === 'studio'
                    ? (isDark ? 'bg-white/15 text-onmedia' : 'bg-[var(--arv-bg-dark)] text-onmedia')
                    : (isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink')
                }`}
              >
                <History className="w-3.5 h-3.5" aria-hidden="true" />
                My Studio & History
              </button>
            )}
          </div>

          {lobbyTab === 'discover' && (
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-arv-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search creators or titles…"
                aria-label="Search live broadcasts"
                className={
                  isDark
                    ? 'w-full min-h-[44px] pl-10 pr-4 py-2 rounded-2xl bg-arv-surface-raised border border-white/[0.08] text-sm text-onmedia placeholder:text-arv-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                    : 'w-full min-h-[44px] pl-10 pr-4 py-2 rounded-2xl bg-white border border-arv-line text-sm text-arv-ink placeholder:text-arv-ink-muted outline-none shadow-sm focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                }
              />
            </div>
          )}
        </div>

        {/* DISCOVER TAB */}
        {lobbyTab === 'discover' && (
          <>
            {/* Category Filter Rail */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
              {['All', ...(liveConfig.CATEGORIES || [])].map((cat) => {
                const active = selectedCategory === cat;
                return (
                  <button
                    type="button"
                    key={cat}
                    onClick={() => setSelectedCategory(cat)}
                    className={`min-h-[44px] sm:min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      active
                        ? 'bg-[var(--arv-error)] text-onmedia shadow-sm'
                        : isDark
                          ? 'bg-white/[0.06] hover:bg-white/[0.11] text-arv-ink-muted border border-white/[0.08]'
                          : 'bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink border border-arv-line'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>

            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {[1, 2, 3, 4, 5, 6].map((idx) => (
                  <LiveDiscoverySkeleton key={idx} isDark={isDark} />
                ))}
              </div>
            ) : error ? (
              <ErrorState
                title="Could not load live broadcasts"
                message={error}
                onRetry={loadStreams}
              />
            ) : filteredStreams.length === 0 ? (
              <div className={isDark ? 'text-center py-20 px-6 rounded-3xl border border-dashed border-white/15 bg-[color-mix(in_srgb,var(--arv-surface-raised)_50%,transparent)]' : 'text-center py-20 px-6 rounded-3xl border border-dashed border-arv-line bg-white/80'}>
                <Radio className="w-12 h-12 text-[color-mix(in_srgb,var(--arv-error)_75%,transparent)] mx-auto mb-4" aria-hidden="true" />
                <h2 className="text-lg font-bold mb-2">
                  {activeStreams.length === 0 ? 'No live broadcasts right now' : 'No matching live broadcasts'}
                </h2>
                <p className={isDark ? 'text-arv-ink-muted text-sm mb-6 max-w-md mx-auto' : 'text-arv-ink-secondary text-sm mb-6 max-w-md mx-auto'}>
                  {activeStreams.length === 0
                    ? 'Start a broadcast to stream video, interact with real-time chat, and receive gifts and tips.'
                    : 'Try clearing your search or choosing another category.'}
                </p>
                {activeStreams.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowStartModal(true)}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-sm font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Go Live Now
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setSearchQuery(''); setSelectedCategory('All'); }}
                    className={isDark ? 'min-h-[44px] px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-sm font-semibold cursor-pointer' : 'min-h-[44px] px-5 py-2.5 rounded-xl bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-sm font-semibold cursor-pointer'}
                  >
                    Reset Filters
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredStreams.map((stream) => (
                  <LiveDiscoveryCard
                    key={stream.id}
                    stream={stream}
                    isDark={isDark}
                    materialTier={materialTier}
                    onWatch={handleWatch}
                  />
                ))}
              </div>
            )}
          </>
        )}

        {/* MY STUDIO & HISTORY TAB */}
        {lobbyTab === 'studio' && user?.uid && (
          <div className="space-y-6">
            {studioLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className={isDark ? 'h-24 rounded-2xl bg-white/[0.06] animate-pulse' : 'h-24 rounded-2xl bg-[color-mix(in_srgb,var(--arv-surface-secondary)_80%,transparent)] animate-pulse'}
                  />
                ))}
              </div>
            ) : studioError ? (
              <ErrorState
                title="Could not load studio analytics"
                message={studioError}
                onRetry={loadStudioOverview}
              />
            ) : (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    {
                      label: 'Broadcasts (30d)',
                      value: studioAnalytics?.totalStreams ?? null,
                      icon: Radio,
                      tone: 'text-[var(--arv-error)]',
                    },
                    {
                      label: 'Total Viewers',
                      value: studioAnalytics?.totalViewers ?? null,
                      icon: Users,
                      tone: 'text-[var(--arv-info)]',
                    },
                    {
                      label: 'Coins Earned',
                      value: studioAnalytics?.totalCoins ?? null,
                      sub: studioAnalytics?.totalCoins != null ? formatCoinsAsUsd(studioAnalytics.totalCoins) : null,
                      icon: Coins,
                      tone: 'text-[var(--arv-warning)]',
                    },
                    {
                      label: 'Gifts & Tips',
                      value: studioAnalytics != null ? (studioAnalytics.totalGifts + studioAnalytics.totalTips) : null,
                      icon: Sparkles,
                      tone: 'text-[var(--arv-success)]',
                    },
                  ].map(({ label, value, sub, icon: Icon, tone }) => (
                    <div
                      key={label}
                      data-material-tier={materialTier}
                      className={
                        isDark
                          ? 'p-4 rounded-2xl border border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)]'
                          : 'p-4 rounded-2xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] bg-white shadow-sm'
                      }
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className={isDark ? 'text-xs text-arv-ink-muted font-medium' : 'text-xs text-arv-ink-secondary font-medium'}>
                          {label}
                        </span>
                        <Icon className={`w-4 h-4 ${tone}`} aria-hidden="true" />
                      </div>
                      <p className="text-2xl font-bold tabular-nums">{formatCount(value)}</p>
                      {sub && <p className={isDark ? 'text-[11px] text-arv-ink-muted mt-0.5' : 'text-[11px] text-arv-ink-secondary mt-0.5'}>{sub}</p>}
                    </div>
                  ))}
                </div>

                {/* History List */}
                <div
                  data-material-tier={materialTier}
                  className={
                    isDark
                      ? 'rounded-3xl border border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] overflow-hidden'
                      : 'rounded-3xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] bg-white shadow-sm overflow-hidden'
                  }
                >
                  <div className={isDark ? 'px-5 py-4 border-b border-white/[0.08] flex items-center justify-between' : 'px-5 py-4 border-b border-arv-line flex items-center justify-between'}>
                    <h2 className="text-sm font-bold flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-[var(--arv-error)]" aria-hidden="true" />
                      Broadcast History
                    </h2>
                    <button
                      type="button"
                      onClick={loadStudioOverview}
                      className={isDark ? 'min-h-[36px] px-2.5 rounded-lg text-xs text-arv-ink-muted hover:text-onmedia hover:bg-white/10 flex items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple' : 'min-h-[36px] px-2.5 rounded-lg text-xs text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)] flex items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'}
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Refresh
                    </button>
                  </div>

                  {studioHistory.length === 0 ? (
                    <div className="p-10 text-center">
                      <p className={isDark ? 'text-sm text-arv-ink-muted mb-4' : 'text-sm text-arv-ink-secondary mb-4'}>
                        You have not hosted any live broadcasts yet.
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowStartModal(true)}
                        className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-xs font-semibold cursor-pointer"
                      >
                        Start Your First Stream
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:divide-white/[0.06]">
                      {studioHistory.map((item) => {
                        const isLiveNow = item.status === 'live';
                        return (
                          <div key={item.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${isLiveNow ? 'bg-[var(--arv-error)] animate-pulse' : 'bg-arv-surface-secondary'}`} />
                                <p className="font-semibold text-sm truncate">{item.title || 'Untitled broadcast'}</p>
                              </div>
                              <p className={isDark ? 'text-xs text-arv-ink-muted mt-1 tabular-nums' : 'text-xs text-arv-ink-secondary mt-1 tabular-nums'}>
                                {item.category || 'General'} · {item.visibility || 'public'} · {item.duration ?? 0}m · {formatCount(item.stats?.totalViewers)} viewers · {formatCount(item.stats?.coinsEarned)} coins
                              </p>
                            </div>
                            {isLiveNow && !myStream && (
                              <button
                                type="button"
                                onClick={() => handleResumeStream(item.id)}
                                className="min-h-[40px] px-4 py-2 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-xs font-semibold cursor-pointer"
                              >
                                Resume
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* Go Live Pre-Flight Modal */}
      <LiveStudioControlsModal
        open={showStartModal}
        mode="start"
        onClose={() => setShowStartModal(false)}
        isDark={isDark}
        categories={liveConfig.CATEGORIES}
        eligibility={eligibility}
        eligibilityLoading={eligibilityLoading}
        onRetryEligibility={checkEligibility}
        onResumeStream={handleResumeStream}
        initialValues={{ title: '', category: 'General', visibility: 'public', giftsEnabled: true, tipsEnabled: true, coinGoal: 0 }}
        onSubmit={handleStartLive}
        submitting={starting}
        previewStream={previewStream}
        previewError={previewError}
        isPreviewMicMuted={isPreviewMicMuted}
        isPreviewCamOff={isPreviewCamOff}
        onTogglePreviewMic={handleTogglePreviewMic}
        onTogglePreviewCam={handleTogglePreviewCam}
        onFlipPreviewCamera={handleFlipPreviewCamera}
      />

      {/* Mid-Stream Edit Settings Modal */}
      <LiveStudioControlsModal
        open={showEditSettingsModal}
        mode="edit"
        onClose={() => setShowEditSettingsModal(false)}
        isDark={isDark}
        categories={liveConfig.CATEGORIES}
        initialValues={{
          title: myStream?.title || '',
          category: myStream?.category || 'General',
          visibility: myStream?.visibility || 'public',
          giftsEnabled: myStream?.monetization?.giftsEnabled ?? true,
          tipsEnabled: myStream?.monetization?.tipsEnabled ?? true,
          coinGoal: myStream?.monetization?.coinGoal ?? 0,
        }}
        onSubmit={handleUpdateLiveSettings}
        submitting={savingSettings}
      />

      {/* Post-Stream Summary Modal */}
      <AnimatePresence>
        {endedSummary && (
          <motion.div
            initial={motionEnabled ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={motionEnabled ? { opacity: 0 } : undefined}
            transition={motionEnabled ? undefined : { duration: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 arv-media-overlay"
            onClick={() => setEndedSummary(null)}
          >
            <motion.div
              initial={motionEnabled ? { scale: 0.96, y: 12 } : false}
              animate={{ scale: 1, y: 0 }}
              exit={motionEnabled ? { scale: 0.96, y: 12 } : undefined}
              transition={motionEnabled ? undefined : { duration: 0 }}
              ref={endedDialog.dialogRef}
              onKeyDown={endedDialog.handleKeyDown}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="live-ended-title"
              className={
                isDark
                  ? 'arv-glass-f w-full max-w-md rounded-3xl text-onmedia p-6'
                  : 'arv-glass-f w-full max-w-md rounded-3xl text-arv-ink p-6'
              }
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-[var(--arv-warning)]" /> Broadcast Summary
                </h2>
                <button
                  type="button"
                  onClick={() => setEndedSummary(null)}
                  aria-label="Close summary"
                  className={isDark ? 'min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple' : 'min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-[var(--arv-surface-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className={isDark ? 'text-sm text-arv-ink-muted mb-5 truncate' : 'text-sm text-arv-ink-secondary mb-5 truncate'}>
                <span id="live-ended-title">{endedSummary.title || 'Live Broadcast'}</span>
              </p>

              <div className="grid grid-cols-2 gap-3 mb-5">
                {[
                  { label: 'Duration', val: unknownNumber(endedSummary.durationSeconds) == null ? '—' : formatLiveDuration(endedSummary.durationSeconds), icon: Clock },
                  { label: 'Viewers', val: formatCount(endedSummary.totalViewers), icon: Users },
                  { label: 'Coins Earned', val: formatCount(endedSummary.coinsEarned), icon: Coins },
                  { label: 'Gifts & Tips', val: unknownNumber(endedSummary.totalGifts) == null || unknownNumber(endedSummary.totalTips) == null ? '—' : formatCount(Number(endedSummary.totalGifts) + Number(endedSummary.totalTips)), icon: Gift },
                ].map(({ label, val, icon: Icon }) => (
                  <div key={label} className={isDark ? 'p-3.5 rounded-2xl bg-white/[0.05] border border-white/[0.08]' : 'p-3.5 rounded-2xl bg-arv-canvas-elevated border border-arv-line'}>
                    <p className={isDark ? 'text-[11px] text-arv-ink-muted flex items-center gap-1' : 'text-[11px] text-arv-ink-secondary flex items-center gap-1'}>
                      <Icon className="w-3.5 h-3.5" /> {label}
                    </p>
                    <p className="text-xl font-bold mt-1 tabular-nums">{val}</p>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setEndedSummary(null)}
                style={{ background: BRAND_GRADIENT }}
                className="w-full min-h-[44px] py-2.5 rounded-xl text-onmedia text-sm font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Done
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
