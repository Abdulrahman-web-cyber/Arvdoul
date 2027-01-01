import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/CreateStory.jsx
//
// Arvdoul Vibes Studio (Part 1 Core Experience):
//   - Create Image, Video, Text (and Audio) Vibes
//   - Lazy permission-aware camera (idle / requesting / granted / denied / unavailable)
//   - Strict client validation via vibeContracts.js
//   - Image editing (aspect crop, rotate, brightness, contrast, fit/fill)
//   - Video editing (trim start/end <= 60s, mute toggle, cover frame picker)
//   - Multi-element draggable/styled Text Overlays + non-destructive Brush/Eraser drawing
//   - Shared-renderer inline Preview (<VibePreviewModal /> -> <VibeRenderer />)
//   - 6-tier Audience + Close Circle & Selected Users picker (<VibeAudienceModal />)
//   - IndexedDB Drafts & crash recovery (vibeDraftService) + honest Upload Lifecycle overlay

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { evaluateContentSafety } from '../utils/contentSafety.js';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { cn } from '../lib/utils';
import {
  X, Zap, RefreshCw, RotateCcw, Sliders, Type, Smile, Music, BarChart2, HelpCircle,
  AtSign, MapPin, Link2, Timer, ChevronRight, Sparkles, Send, Check,
  Video, Square, Image as ImageIcon, Mic, Camera, Eye, Scissors,
  Brush, Shield, Save, FolderOpen, Trash2, Copy, Search, AlignLeft, AlignCenter, AlignRight, Calendar,
  Award, SlidersHorizontal, Play, Pause
} from 'lucide-react';
import { getStoryService } from '../services/storyService';
import { resolveActorName } from '../services/profileReadModel.js';
import settingsService from '../services/settingsService.js';
import GIFPicker from '../components/Shared/GIFPicker';
import { useFeatureFlag } from '../hooks/useFeatureFlag.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';
import { LazyImage } from '../components/Shared/LazyImage';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import {
  extractHashtags,
  extractMentions,
  resolveHandleToUser,
  resolveHandlesToUsers,
  mergeTaggedUsers,
} from '../utils/entityParser.js';
import {
  VIBE_AUDIENCES,
  VIBE_TEXT_BACKGROUNDS,
  VIBE_FONT_OPTIONS,
  VIBE_LIMITS,
  VIBE_STICKER_LIMITS,
  VIBE_UPLOAD_STATES,
  VIBE_POLICY_SCOPE_OPTIONS,
  VIBE_DEFAULT_SETTINGS,
  getAudienceMeta,
  getVibeFontCss,
  inferVibeMediaKindAndMime,
  validateVibeEvent,
  validateVibeMedia,
  validateVibeText,
  validateVibeCaption,
  validateVibePoll,
  validateVibeQuiz,
  validateVibeLink,
  validateVibeLocation,
  validateVibeCountdown,
  validateVibePrompt,
  validateAudienceSelection,
  sanitizeTextOverlays,
  sanitizeDrawingPaths,
  createVibeIdempotencyKey,
} from '../config/vibeContracts.js';
import vibeDraftService from '../services/vibeDraftService.js';
import { VibeDrawingStage, VibeDrawingToolbar } from '../components/vibes/studio/VibeDrawingCanvas.jsx';
import VibeMediaEditorPanel, { bakeEditedImageFile } from '../components/vibes/studio/VibeMediaEditorPanel.jsx';
import { VibeDraggableOverlaysStage, VibeTextOverlayPanel } from '../components/vibes/studio/VibeTextOverlayEditor.jsx';
import VibeAudienceModal from '../components/vibes/studio/VibeAudienceModal.jsx';
import { VibePreviewModal, VibePublishOverlay } from '../components/vibes/studio/VibePreviewAndPublishModals.jsx';
import { emitSyncProgress } from '../utils/syncProgress.js';

const CREATIVE_TOOLS = [
  { id: 'adjust', label: 'Crop & Edit', icon: Scissors },
  { id: 'overlays', label: 'Text Layer', icon: Type },
  { id: 'freehand', label: 'Brush', icon: Brush },
  { id: 'text', label: 'Caption', icon: Type },
  { id: 'stickers', label: 'Stickers', icon: Smile },
  { id: 'music', label: 'Music', icon: Music },
  { id: 'gif', label: 'GIF', icon: Sparkles },
  { id: 'poll', label: 'Poll', icon: BarChart2 },
  { id: 'quiz', label: 'Quiz', icon: Award },
  { id: 'emoji_slider', label: 'Slider', icon: SlidersHorizontal },
  { id: 'question', label: 'Q&A', icon: HelpCircle },
  { id: 'mention', label: 'Mention', icon: AtSign },
  { id: 'location', label: 'Location', icon: MapPin },
  { id: 'link', label: 'Link', icon: Link2 },
  { id: 'timer', label: 'Countdown', icon: Timer },
];

const CAPTURE_MODES = ['STORY', 'TEXT', 'PHOTO', 'VIDEO', 'AUDIO', 'EVENT'];

const DEFAULT_MEDIA_EDITS = {
  aspectRatio: 'original',
  rotation: 0,
  brightness: 100,
  contrast: 100,
  fitMode: 'contain',
  trimStart: 0,
  trimEnd: null,
  muted: false,
  coverUrl: null,
};

function probeMediaDuration(url, kind) {
  return new Promise((resolve) => {
    try {
      const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
      el.preload = 'metadata';
      const cleanup = () => {
        el.onloadedmetadata = null;
        el.onerror = null;
      };
      el.onloadedmetadata = () => {
        const dur = Number(el.duration);
        cleanup();
        resolve(Number.isFinite(dur) && dur > 0 ? dur : (kind === 'video' ? 15 : 10));
      };
      el.onerror = () => {
        cleanup();
        resolve(kind === 'video' ? 15 : 10);
      };
      el.src = url;
    } catch {
      resolve(kind === 'video' ? 15 : 10);
    }
  });
}

export default function CreateStory() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  // Mode & Camera Permission State (lazy initialization — no surprise prompt on load)
  const [activeMode, setActiveMode] = useState('STORY');
  const [zoomLevel, setZoomLevel] = useState('1x');
  const [flashMode, setFlashMode] = useState('auto');
  const [facingMode, setFacingMode] = useState('user');
  const [cameraPermission, setCameraPermission] = useState('idle'); // idle | requesting | granted | denied | unavailable
  const [torchSupported, setTorchSupported] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  // Content & Studio Editing State
  const [activeTool, setActiveTool] = useState(null);
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [storyText, setStoryText] = useState('');
  const [backgroundGradient, setBackgroundGradient] = useState(VIBE_TEXT_BACKGROUNDS[0].background);
  const [textColor, setTextColor] = useState(VIBE_TEXT_BACKGROUNDS[0].textColor);
  const [textFont, setTextFont] = useState('display');
  const [textAlign, setTextAlign] = useState('center');

  // Repositionable Overlays + Non-destructive Drawing State
  const [textOverlays, setTextOverlays] = useState([]);
  const [selectedOverlayId, setSelectedOverlayId] = useState(null);
  const [drawingPaths, setDrawingPaths] = useState([]);
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [brushColor, setBrushColor] = useState('#FFFFFF');
  const [brushSize, setBrushSize] = useState(8);
  const [brushMode, setBrushMode] = useState('draw');

  // Media File & Editor State
  const [mediaFile, setMediaFile] = useState(null);
  const [mediaType, setMediaType] = useState('image');
  const [mediaDuration, setMediaDuration] = useState(5);
  const [nativeDuration, setNativeDuration] = useState(15);
  const [capturedPreview, setCapturedPreview] = useState(null);
  const [mediaEdits, setMediaEdits] = useState(DEFAULT_MEDIA_EDITS);

  // Stickers & Extras
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOption1, setPollOption1] = useState('Yes');
  const [pollOption2, setPollOption2] = useState('No');
  const [quizQuestion, setQuizQuestion] = useState('');
  const [quizOptions, setQuizOptions] = useState(['', '']);
  const [quizCorrectOption, setQuizCorrectOption] = useState(0);
  const [sliderPrompt, setSliderPrompt] = useState('');
  const [sliderEmoji, setSliderEmoji] = useState('🔥');
  const [questionPrompt, setQuestionPrompt] = useState('');
  const [selectedMusic, setSelectedMusic] = useState(null);
  const musicLibraryEnabled = useFeatureFlag('stories.music_library');
  const [musicTracks, setMusicTracks] = useState([]);
  const [musicLoading, setMusicLoading] = useState(false);
  const [musicError, setMusicError] = useState(null);
  const [previewMusicId, setPreviewMusicId] = useState(null);
  const [selectedGif, setSelectedGif] = useState(null);
  const [linkUrl, setLinkUrl] = useState('');
  const [storyLocation, setStoryLocation] = useState('');
  const [mentionHandle, setMentionHandle] = useState('');
  const [mentionSuggestions, setMentionSuggestions] = useState([]);
  const [mentionSearchLoading, setMentionSearchLoading] = useState(false);
  const [storyTimer, setStoryTimer] = useState(0);
  const [countdownTitle, setCountdownTitle] = useState('');

  // Event Vibe State
  const [eventTitle, setEventTitle] = useState('');
  const [eventStartsAt, setEventStartsAt] = useState('');
  const [eventLocation, setEventLocation] = useState('');
  const [eventCtaText, setEventCtaText] = useState('RSVP / Details');
  const [eventCtaUrl, setEventCtaUrl] = useState('');
  const [eventDescription, setEventDescription] = useState('');

  // Audio Mic Recording State
  const [audioPermission, setAudioPermission] = useState('idle'); // idle | requesting | granted | denied | unavailable

  // Audience & Preview & Publish State
  const cachedVibePrefs = settingsService.getCachedSettings?.(user?.uid)?.vibes || {};
  const [audience, setAudience] = useState('public');
  const [selectedUsers, setSelectedUsers] = useState([]);
  const [audienceModalOpen, setAudienceModalOpen] = useState(false);
  const [audienceModalTab, setAudienceModalTab] = useState('audience');
  const [whoCanReply, setWhoCanReply] = useState(() => cachedVibePrefs.whoCanReply || VIBE_DEFAULT_SETTINGS.whoCanReply);
  const [whoCanReact, setWhoCanReact] = useState(() => cachedVibePrefs.whoCanReact || VIBE_DEFAULT_SETTINGS.whoCanReact);
  const [whoCanShare, setWhoCanShare] = useState(() => cachedVibePrefs.whoCanShare || VIBE_DEFAULT_SETTINGS.whoCanShare);
  const [whoCanSendGifts, setWhoCanSendGifts] = useState(() => cachedVibePrefs.whoCanSendGifts || VIBE_DEFAULT_SETTINGS.whoCanSendGifts);
  const policiesTouchedRef = useRef(false);
  const [queueStatus, setQueueStatus] = useState({ pending: 0, failed: 0 });
  const [retryingQueue, setRetryingQueue] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [uploadState, setUploadState] = useState(VIBE_UPLOAD_STATES.IDLE);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState(null);
  const [isDragOverStage, setIsDragOverStage] = useState(false);

  // Drafts State
  const [activeDraftId, setActiveDraftId] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => createVibeIdempotencyKey('user'));
  const [savedDrafts, setSavedDrafts] = useState([]);
  const [draftsDrawerOpen, setDraftsDrawerOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState('');
  const [draftSort, setDraftSort] = useState('recent');
  const [pendingDeleteDraftId, setPendingDeleteDraftId] = useState(null);
  const closeDraftsDrawer = useCallback(() => {
    setDraftsDrawerOpen(false);
    setPendingDeleteDraftId(null);
    setDraftQuery('');
  }, []);
  const draftsDialog = useDialogA11y({ open: draftsDrawerOpen, onClose: closeDraftsDrawer });
  const visibleSavedDrafts = useMemo(() => {
    const needle = draftQuery.trim().toLowerCase();
    const list = savedDrafts.filter((draft) => {
      if (!needle) return true;
      return [draft.type, draft.visibility, draft.content, draft.mediaName]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
    return [...list].sort((a, b) => (
      draftSort === 'oldest'
        ? (a.updatedAt || 0) - (b.updatedAt || 0)
        : (b.updatedAt || 0) - (a.updatedAt || 0)
    ));
  }, [savedDrafts, draftQuery, draftSort]);

  const videoRef = useRef(null);
  const previewVideoRef = useRef(null);
  const musicPreviewAudioRef = useRef(null);
  const fileInputRef = useRef(null);
  const timerRef = useRef(null);
  const holdTimeoutRef = useRef(null);
  const recorderRef = useRef(null);
  const audioStreamRef = useRef(null);
  const chunksRef = useRef([]);
  const recordedSecondsRef = useRef(0);
  const previewUrlRef = useRef(null);
  const holdActiveRef = useRef(false);
  const activeUploadHandleRef = useRef(null);
  const abortControllerRef = useRef(null);
  const publishLockRef = useRef(false);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!user?.uid || activeDraftId || policiesTouchedRef.current) return undefined;
    let cancelled = false;
    const applyVibePrefs = (v) => {
      if (!v || cancelled || policiesTouchedRef.current) return;
      if (v.whoCanReply) setWhoCanReply(v.whoCanReply);
      if (v.whoCanReact) setWhoCanReact(v.whoCanReact);
      if (v.whoCanShare) setWhoCanShare(v.whoCanShare);
      if (v.whoCanSendGifts) setWhoCanSendGifts(v.whoCanSendGifts);
    };
    const cached = settingsService.getCachedSettings?.(user.uid)?.vibes;
    if (cached) applyVibePrefs(cached);
    else {
      settingsService.getSettings?.(user.uid).then((full) => applyVibePrefs(full?.vibes)).catch(logIgnored('src/screens/CreateStory.jsx:259'));
    }
    return () => { cancelled = true; };
  }, [user?.uid, activeDraftId]);

  const autoDrainedQueueRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    const syncQueue = async (allowAutoDrain = false) => {
      if (!user?.uid) {
        if (!cancelled) setQueueStatus({ pending: 0, failed: 0 });
        return;
      }
      const storySvc = getStoryService();
      const next = (await storySvc.getQueueStatus?.(user.uid).catch(() => null)) || { pending: 0, failed: 0 };
      if (cancelled) return;
      setQueueStatus(next);

      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (
        allowAutoDrain
        && isOnline
        && next.pending > 0
        && autoDrainedQueueRef.current !== user.uid
        && typeof storySvc.retryPendingUploads === 'function'
      ) {
        autoDrainedQueueRef.current = user.uid;
        setRetryingQueue(true);
        try {
          await storySvc.retryPendingUploads(user.uid);
          const refreshed = (await storySvc.getQueueStatus?.(user.uid).catch(() => null)) || { pending: 0, failed: 0 };
          if (!cancelled) setQueueStatus(refreshed);
        } catch (error) { logIgnored('src/screens/CreateStory.jsx:292')(error);
          /* retryPendingUploads handles queue backoff/failure state */
        } finally {
          if (!cancelled) setRetryingQueue(false);
        }
      }
    };
    const handleOnline = () => {
      autoDrainedQueueRef.current = null;
      syncQueue(true);
    };
    const handleQueueChanged = () => syncQueue(false);
    syncQueue(true);
    window.addEventListener('arvdoul:vibes_queue_changed', handleQueueChanged);
    window.addEventListener('arvdoul:auth_changed', handleQueueChanged);
    window.addEventListener('online', handleOnline);
    return () => {
      cancelled = true;
      window.removeEventListener('arvdoul:vibes_queue_changed', handleQueueChanged);
      window.removeEventListener('arvdoul:auth_changed', handleQueueChanged);
      window.removeEventListener('online', handleOnline);
    };
  }, [user?.uid]);

  const cameraActive = cameraPermission === 'granted';

  useEffect(() => {
    if (activeTool !== 'mention') {
      setMentionSuggestions([]);
      setMentionSearchLoading(false);
      return undefined;
    }
    const q = mentionHandle.trim().replace(/^@+/, '');
    if (q.length < 1) {
      setMentionSuggestions([]);
      setMentionSearchLoading(false);
      return undefined;
    }
    let cancelled = false;
    setMentionSearchLoading(true);
    const timer = setTimeout(async () => {
      try {
        const { getSearchService } = await import('../services/searchService.js');
        const res = await getSearchService().searchUsers?.(q, {
          limit: 6,
          currentUserId: user?.uid || null,
        });
        const rows = Array.isArray(res) ? res : (Array.isArray(res?.users) ? res.users : []);
        if (!cancelled) {
          setMentionSuggestions(
            rows.filter((item) => item && (item.id || item.uid) !== user?.uid).slice(0, 6)
          );
        }
      } catch (err) {
        __log.warn('[CreateStory] Mention lookup failed:', err?.message);
        if (!cancelled) {
          setMentionSuggestions([]);
        }
      } finally {
        if (!cancelled) setMentionSearchLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeTool, mentionHandle, user?.uid]);

  const setPreviewSafely = useCallback((url) => {
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = url;
    setCapturedPreview(url);
  }, []);

  const stopAudioStream = useCallback(() => {
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((track) => track.stop());
      audioStreamRef.current = null;
    }
  }, []);

  const stopCameraStream = useCallback(() => {
    const videoEl = videoRef.current;
    if (videoEl && videoEl.srcObject) {
      videoEl.srcObject.getTracks().forEach((track) => track.stop());
      videoEl.srcObject = null;
    }
    setTorchSupported(false);
  }, []);

  const clearPreview = useCallback(() => {
    setPreviewSafely(null);
    setMediaFile(null);
    setMediaType('image');
    setMediaDuration(5);
    setNativeDuration(15);
    setMediaEdits(DEFAULT_MEDIA_EDITS);
    setActiveDraftId(null);
    if (user?.uid) {
      setIdempotencyKey(createVibeIdempotencyKey(user.uid));
    }
  }, [setPreviewSafely, user?.uid]);

  const loadDraftsList = useCallback(async () => {
    if (!user?.uid) return;
    try {
      const list = await vibeDraftService.listDrafts(user.uid);
      setSavedDrafts(list);
    } catch (err) {
      __log.warn('[CreateStory] failed to load saved drafts:', err?.message || err);
      toast.error('Could not load saved drafts from this device.');
      setSavedDrafts([]);
    }
  }, [user?.uid]);

  useEffect(() => {
    loadDraftsList();
  }, [loadDraftsList]);

  useEffect(() => {
    if (user?.uid && !activeDraftId) {
      setIdempotencyKey(createVibeIdempotencyKey(user.uid));
    }
  }, [user?.uid, activeDraftId]);

  const loadMusicTracks = useCallback(async () => {
    setMusicLoading(true);
    setMusicError(null);
    try {
      const { default: soundService } = await import('../services/soundService.js');
      const tracks = await soundService.getTrendingSounds('All', user?.uid);
      setMusicTracks(Array.isArray(tracks) ? tracks : []);
    } catch (err) {
      setMusicError(err?.message || 'Could not load the music catalog.');
      setMusicTracks([]);
    } finally {
      setMusicLoading(false);
    }
  }, [user?.uid]);

  const requestCameraAccess = useCallback(async (overrideFacing = facingMode, overrideMode = activeMode) => {
    if (overrideMode === 'TEXT' || overrideMode === 'AUDIO' || overrideMode === 'EVENT') {
      stopCameraStream();
      setCameraPermission('idle');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraPermission('unavailable');
      return;
    }
    const reqMode = overrideMode;
    setCameraPermission('requesting');
    stopCameraStream();
    const needsAudioTrack = overrideMode === 'VIDEO' || overrideMode === 'STORY';
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: overrideFacing, width: { ideal: 1080 }, height: { ideal: 1920 } },
          audio: needsAudioTrack,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: overrideFacing, width: { ideal: 1080 }, height: { ideal: 1920 } },
          audio: false,
        });
      }
      if (!videoRef.current || reqMode !== overrideMode) {
        stream?.getTracks?.().forEach((t) => t.stop());
        return;
      }
      videoRef.current.srcObject = stream;
      await videoRef.current.play().catch(logIgnored('src/screens/CreateStory.jsx:325'));
      const track = stream.getVideoTracks?.()[0];
      const caps = track?.getCapabilities?.();
      setTorchSupported(Boolean(caps?.torch));
      setCameraPermission('granted');
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraPermission('denied');
      } else {
        setCameraPermission('unavailable');
      }
    }
  }, [activeMode, facingMode, stopCameraStream]);

  const stopMusicPreview = useCallback(() => {
    const audioEl = musicPreviewAudioRef.current;
    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.src = '';
      } catch (error) { logIgnored('src/screens/CreateStory.jsx:487')(error); /* noop */ }
      musicPreviewAudioRef.current = null;
    }
    setPreviewMusicId(null);
  }, []);

  const toggleMusicPreview = useCallback((track) => {
    if (!track) return;
    const trackSrc = track.previewUrl || track.audioUrl || track.url || '';
    if (!trackSrc) {
      toast.info('Audio preview unavailable for this track');
      return;
    }
    if (previewMusicId === track.id) {
      stopMusicPreview();
      return;
    }
    stopMusicPreview();
    try {
      const audio = new Audio(trackSrc);
      audio.volume = 0.85;
      audio.onended = () => setPreviewMusicId(null);
      audio.onerror = () => setPreviewMusicId(null);
      musicPreviewAudioRef.current = audio;
      setPreviewMusicId(track.id);
      audio.play().catch(() => setPreviewMusicId(null));
    } catch {
      setPreviewMusicId(null);
    }
  }, [previewMusicId, stopMusicPreview]);

  useEffect(() => {
    if (activeTool !== 'music') {
      stopMusicPreview();
    }
  }, [activeTool, stopMusicPreview]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && activeTool) setActiveTool(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTool]);

  // Cleanup camera, mic, preview audio & blob URLs on unmount
  useEffect(() => {
    return () => {
      stopCameraStream();
      stopAudioStream();
      stopMusicPreview();
      if (timerRef.current) clearInterval(timerRef.current);
      if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, [stopCameraStream, stopAudioStream, stopMusicPreview]);

  const handleFlipCamera = () => {
    const next = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(next);
    if (cameraPermission === 'granted') {
      requestCameraAccess(next);
    }
  };

  const handleToggleFlash = async () => {
    const next = flashMode === 'auto' ? 'on' : flashMode === 'on' ? 'off' : 'auto';
    setFlashMode(next);
    const track = videoRef.current?.srcObject?.getVideoTracks?.()[0];
    if (!track || !torchSupported) {
      toast.info(`Flash: ${next.toUpperCase()}`);
      return;
    }
    try {
      await track.applyConstraints({ advanced: [{ torch: next === 'on' }] });
    } catch {
      toast.error('This camera does not support flash control.');
    }
  };

  const startVideoRecording = useCallback(() => {
    if (capturedPreview || isRecording) return;
    const stream = videoRef.current?.srcObject;
    if (!stream || typeof MediaRecorder === 'undefined') {
      toast.error('Enable camera access first or pick a video from Gallery.');
      return;
    }
    try {
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorderRef.current = recorder;
      chunksRef.current = [];
      recordedSecondsRef.current = 0;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onerror = () => {
        if (timerRef.current) clearInterval(timerRef.current);
        setIsRecording(false);
        toast.error('Video recording encountered an error.');
      };
      recorder.onstop = () => {
        if (timerRef.current) clearInterval(timerRef.current);
        const finalType = mime || 'video/webm';
        const blob = new Blob(chunksRef.current, { type: finalType });
        const secs = Math.max(1, Math.min(VIBE_LIMITS.VIDEO_MAX_DURATION_SEC, recordedSecondsRef.current || 1));
        if (blob.size > 0) {
          const file = new File([blob], `vibe-${Date.now()}.webm`, { type: finalType });
          const url = URL.createObjectURL(file);
          setMediaFile(file);
          setMediaType('video');
          setMediaDuration(secs);
          setNativeDuration(secs);
          setMediaEdits({ ...DEFAULT_MEDIA_EDITS, trimStart: 0, trimEnd: secs });
          setPreviewSafely(url);
          toast.success(`Video recorded (${secs}s)`);
        } else {
          toast.error('Recording produced no data. Try again.');
        }
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordSeconds(0);
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = setInterval(() => {
        setRecordSeconds((sec) => {
          const next = sec + 1;
          recordedSecondsRef.current = next;
          if (next >= VIBE_LIMITS.VIDEO_MAX_DURATION_SEC) {
            if (recorderRef.current && recorderRef.current.state !== 'inactive') {
              recorderRef.current.stop();
            }
            setIsRecording(false);
            clearInterval(timerRef.current);
            return VIBE_LIMITS.VIDEO_MAX_DURATION_SEC;
          }
          return next;
        });
      }, 1000);
    } catch {
      toast.error('Could not start recording on this device.');
    }
  }, [capturedPreview, isRecording, setPreviewSafely]);

  const stopVideoRecording = useCallback(() => {
    if (!isRecording) return;
    setIsRecording(false);
    if (timerRef.current) clearInterval(timerRef.current);
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
    } catch {
      toast.error('Could not stop recording cleanly.');
    }
  }, [isRecording]);

  const stopAudioRecording = useCallback(() => {
    if (!isRecording) return;
    setIsRecording(false);
    if (timerRef.current) clearInterval(timerRef.current);
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      } else {
        stopAudioStream();
      }
    } catch {
      stopAudioStream();
      toast.error('Could not stop audio recording cleanly.');
    }
  }, [isRecording, stopAudioStream]);

  const startAudioRecording = useCallback(async () => {
    if (capturedPreview || isRecording) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setAudioPermission('unavailable');
      toast.error('Microphone recording is unavailable on this browser. Upload an audio clip instead.');
      return;
    }

    setAudioPermission('requesting');
    stopAudioStream();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStreamRef.current = stream;
      setAudioPermission('granted');

      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
      const mime = candidates.find((c) => MediaRecorder.isTypeSupported?.(c)) || '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorderRef.current = recorder;
      chunksRef.current = [];
      recordedSecondsRef.current = 0;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onerror = () => {
        if (timerRef.current) clearInterval(timerRef.current);
        stopAudioStream();
        setIsRecording(false);
        toast.error('Audio recording encountered an error.');
      };
      recorder.onstop = () => {
        if (timerRef.current) clearInterval(timerRef.current);
        stopAudioStream();
        const baseMime = (mime || recorder.mimeType || 'audio/webm').split(';')[0].trim();
        const ext = baseMime.includes('mp4') ? 'm4a' : baseMime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(chunksRef.current, { type: baseMime });
        const secs = Math.max(1, Math.min(VIBE_LIMITS.AUDIO_MAX_DURATION_SEC, recordedSecondsRef.current || 1));
        if (blob.size > 0) {
          const file = new File([blob], `vibe-audio-${Date.now()}.${ext}`, { type: baseMime });
          const url = URL.createObjectURL(file);
          setMediaFile(file);
          setMediaType('audio');
          setNativeDuration(secs);
          setMediaDuration(secs);
          setMediaEdits(DEFAULT_MEDIA_EDITS);
          setPreviewSafely(url);
          toast.success(`Audio recorded (${secs}s)`);
        } else {
          toast.error('Audio recording produced no data. Try again.');
        }
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordSeconds(0);
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = setInterval(() => {
        setRecordSeconds((sec) => {
          const next = sec + 1;
          recordedSecondsRef.current = next;
          if (next >= VIBE_LIMITS.AUDIO_MAX_DURATION_SEC) {
            if (recorderRef.current && recorderRef.current.state !== 'inactive') {
              recorderRef.current.stop();
            }
            setIsRecording(false);
            clearInterval(timerRef.current);
            return VIBE_LIMITS.AUDIO_MAX_DURATION_SEC;
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      stopAudioStream();
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setAudioPermission('denied');
        toast.error('Microphone permission denied. Allow mic access or upload an audio file.');
      } else {
        setAudioPermission('unavailable');
        toast.error('Could not access microphone. Try uploading an audio file.');
      }
    }
  }, [capturedPreview, isRecording, setPreviewSafely, stopAudioStream]);

  const handleCapturePhoto = useCallback(() => {
    if (!cameraActive || !videoRef.current) {
      requestCameraAccess();
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 1080;
    canvas.height = videoRef.current.videoHeight || 1920;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (facingMode === 'user') {
      ctx.save();
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      ctx.restore();
    } else {
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    }
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          toast.error('Could not capture photo.');
          return;
        }
        const file = new File([blob], `vibe-${Date.now()}.jpg`, { type: 'image/jpeg' });
        const url = URL.createObjectURL(file);
        setMediaFile(file);
        setMediaType('image');
        setMediaDuration(5);
        setMediaEdits(DEFAULT_MEDIA_EDITS);
        setPreviewSafely(url);
        toast.success('Photo captured');
      },
      'image/jpeg',
      0.92
    );
  }, [cameraActive, facingMode, requestCameraAccess, setPreviewSafely]);

  const handleSelectCaptureMode = useCallback((mode) => {
    if (isRecording) {
      if (activeMode === 'AUDIO') stopAudioRecording();
      else stopVideoRecording();
    }
    setActiveMode(mode);
    if ((mode === 'TEXT' || mode === 'AUDIO') && activeTool === 'adjust') {
      setActiveTool(null);
    }
    if (mode === 'TEXT' || mode === 'AUDIO' || mode === 'EVENT') {
      stopCameraStream();
      setCameraPermission('idle');
    } else if ((mode === 'VIDEO' || mode === 'STORY') && cameraActive) {
      const hasAudio = Boolean(videoRef.current?.srcObject?.getAudioTracks?.().length);
      if (!hasAudio) {
        requestCameraAccess(facingMode, mode);
      }
    }
  }, [activeMode, activeTool, cameraActive, facingMode, isRecording, requestCameraAccess, stopAudioRecording, stopCameraStream, stopVideoRecording]);

  const handleShutterClick = () => {
    if (holdActiveRef.current) {
      holdActiveRef.current = false;
      return;
    }
    if (activeMode === 'EVENT') {
      if (capturedPreview) {
        clearPreview();
      } else {
        fileInputRef.current?.click();
      }
      return;
    }
    if (activeMode === 'AUDIO') {
      if (capturedPreview) {
        clearPreview();
      } else if (isRecording) {
        stopAudioRecording();
      } else {
        startAudioRecording();
      }
      return;
    }
    if (capturedPreview) {
      clearPreview();
      return;
    }
    if (!cameraActive) {
      requestCameraAccess();
      return;
    }
    if (activeMode === 'VIDEO') {
      if (isRecording) stopVideoRecording();
      else startVideoRecording();
      return;
    }
    handleCapturePhoto();
  };

  const handleShutterHoldStart = () => {
    if (activeMode !== 'STORY' || capturedPreview || !cameraActive) return;
    if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
    holdActiveRef.current = false;
    holdTimeoutRef.current = setTimeout(() => {
      holdTimeoutRef.current = null;
      holdActiveRef.current = true;
      startVideoRecording();
    }, 280);
  };

  const handleShutterHoldEnd = () => {
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
      return;
    }
    if (isRecording && activeMode === 'STORY') {
      stopVideoRecording();
    }
  };

  const processPickedMediaFile = async (rawFile) => {
    if (!rawFile) return;

    const inferred = inferVibeMediaKindAndMime(rawFile, activeMode === 'AUDIO' ? 'audio' : null);
    const rawMime = String(rawFile.type || '').toLowerCase().trim();
    const needsMimeRewrite = (!rawMime || rawMime === 'application/octet-stream') && Boolean(inferred.mime);
    const file = needsMimeRewrite
      ? new File([rawFile], rawFile.name, { type: inferred.mime, lastModified: rawFile.lastModified || Date.now() })
      : rawFile;

    const preCheck = validateVibeMedia(file, {
      expectedKind: activeMode === 'AUDIO' ? 'audio' : activeMode === 'EVENT' ? 'image' : null,
    });
    if (!preCheck.valid) {
      toast.error(preCheck.error);
      return;
    }

    if (cameraPermission === 'granted') {
      stopCameraStream();
      setCameraPermission('idle');
    }

    const url = URL.createObjectURL(file);
    if (activeMode === 'EVENT') {
      if (preCheck.kind !== 'image') {
        URL.revokeObjectURL(url);
        toast.error('Select an image as your Event Vibe cover.');
        return;
      }
      setMediaFile(file);
      setMediaType('image');
      setMediaDuration(VIBE_LIMITS.EVENT_DEFAULT_DURATION_SEC);
      setMediaEdits(DEFAULT_MEDIA_EDITS);
      setPreviewSafely(url);
      toast.success('Event cover image attached');
      return;
    }

    if (preCheck.kind === 'audio') {
      const dur = await probeMediaDuration(url, 'audio');
      const clampedAudioDur = Math.min(VIBE_LIMITS.AUDIO_MAX_DURATION_SEC, Math.max(1, Math.round(dur)));
      setMediaFile(file);
      setMediaType('audio');
      setNativeDuration(dur);
      setMediaDuration(clampedAudioDur);
      setActiveMode('AUDIO');
      setMediaEdits(DEFAULT_MEDIA_EDITS);
      setPreviewSafely(url);
      return;
    }

    if (preCheck.kind === 'video') {
      const rawDur = await probeMediaDuration(url, 'video');
      const clampedDur = Math.min(VIBE_LIMITS.VIDEO_MAX_DURATION_SEC, Math.max(1, Math.round(rawDur)));
      setMediaFile(file);
      setMediaType('video');
      setNativeDuration(rawDur);
      setMediaDuration(clampedDur);
      setMediaEdits({ ...DEFAULT_MEDIA_EDITS, trimStart: 0, trimEnd: clampedDur });
      setPreviewSafely(url);
      if (rawDur > VIBE_LIMITS.VIDEO_MAX_DURATION_SEC) {
        toast.info(`Video trimmed to first ${VIBE_LIMITS.VIDEO_MAX_DURATION_SEC}s. Adjust inside Crop & Edit.`);
        setActiveTool('adjust');
      }
    } else {
      setMediaFile(file);
      setMediaType('image');
      setMediaDuration(5);
      setMediaEdits(DEFAULT_MEDIA_EDITS);
      setPreviewSafely(url);
    }
  };

  const handleFilePicked = async (e) => {
    const rawFile = e.target.files?.[0];
    if (!rawFile) return;
    e.target.value = '';
    await processPickedMediaFile(rawFile);
  };

  const handleCaptureVideoCover = () => {
    const vid = previewVideoRef.current;
    if (!vid || !vid.videoWidth || !vid.videoHeight) {
      toast.error('Wait for the video frame to load first.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(360, vid.videoWidth);
    canvas.height = Math.round((vid.videoHeight / vid.videoWidth) * canvas.width);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
    const coverDataUrl = canvas.toDataURL('image/jpeg', 0.72);
    setMediaEdits((prev) => ({ ...prev, coverUrl: coverDataUrl }));
    toast.success('Cover frame saved');
  };

  // Non-destructive drawing stack handlers
  const handleDrawingChange = useCallback((nextPaths) => {
    setUndoStack((prev) => [...prev.slice(-19), drawingPaths]);
    setRedoStack([]);
    setDrawingPaths(nextPaths);
  }, [drawingPaths]);

  const handleUndoDrawing = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, drawingPaths]);
    setDrawingPaths(previous);
  };

  const handleRedoDrawing = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, drawingPaths]);
    setDrawingPaths(next);
  };

  const handleClearDrawing = () => {
    if (drawingPaths.length === 0) return;
    handleDrawingChange([]);
  };

  // Multi-element text overlay handlers
  const handleAddOverlay = (text) => {
    const id = `ov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const next = [
      ...textOverlays.slice(0, VIBE_LIMITS.MAX_TEXT_OVERLAYS - 1),
      {
        id,
        text,
        x: 0.5,
        y: 0.35 + (textOverlays.length % 3) * 0.12,
        color: '#FFFFFF',
        bgStyle: 'pill',
        font: 'display',
        align: 'center',
        scale: 1,
        rotation: 0,
      },
    ];
    setTextOverlays(next);
    setSelectedOverlayId(id);
  };

  const handleUpdateOverlay = (id, patch) => {
    setTextOverlays((prev) => prev.map((ov) => (ov.id === id ? { ...ov, ...patch } : ov)));
  };

  const handleMoveOverlay = useCallback((id, x, y) => {
    setTextOverlays((prev) => prev.map((ov) => (ov.id === id ? { ...ov, x, y } : ov)));
  }, []);

  const handleDeleteOverlay = (id) => {
    setTextOverlays((prev) => prev.filter((ov) => ov.id !== id));
    if (selectedOverlayId === id) setSelectedOverlayId(null);
  };

  const buildStickers = useCallback((resolvedMention = null, includePreviewInteractive = false) => {
    const stickers = [];
    if (selectedGif) {
      stickers.push({ type: 'gif', data: { url: selectedGif.url, title: selectedGif.title }, position: { x: 0.5, y: 0.5 } });
    }
    if (includePreviewInteractive) {
      if (pollQuestion.trim() && pollOption1.trim() && pollOption2.trim()) {
        stickers.push({
          type: 'poll',
          data: { question: pollQuestion.trim(), options: [pollOption1.trim(), pollOption2.trim()] },
          position: { x: 0.5, y: 0.7 },
        });
      }
      const cleanQuizOpts = quizOptions.map((o) => o.trim()).filter(Boolean);
      if (quizQuestion.trim() && cleanQuizOpts.length >= 2) {
        stickers.push({
          type: 'quiz',
          data: { question: quizQuestion.trim(), options: cleanQuizOpts, correctOption: Math.min(quizCorrectOption, cleanQuizOpts.length - 1) },
          position: { x: 0.5, y: 0.65 },
        });
      }
      if (sliderPrompt.trim()) {
        stickers.push({
          type: 'emoji_slider',
          data: { prompt: sliderPrompt.trim(), emoji: sliderEmoji || '🔥' },
          position: { x: 0.5, y: 0.58 },
        });
      }
      if (storyTimer > 0) {
        stickers.push({
          type: 'countdown',
          data: { title: countdownTitle.trim() || 'Countdown', seconds: storyTimer, endsAt: Date.now() + storyTimer * 1000 },
          position: { x: 0.5, y: 0.35 },
        });
      }
    }
    if (questionPrompt.trim()) {
      stickers.push({ type: 'question', data: { prompt: questionPrompt.trim() }, position: { x: 0.5, y: 0.48 } });
    }
    if (mentionHandle.trim()) {
      stickers.push({
        type: 'mention',
        data: {
          handle: resolvedMention?.username || mentionHandle.trim().replace(/^@/, ''),
          ...(resolvedMention?.uid ? { userId: resolvedMention.uid } : {}),
        },
        position: { x: 0.5, y: 0.62 },
      });
    }
    if (storyLocation.trim()) {
      stickers.push({ type: 'location', data: { name: storyLocation.trim() }, position: { x: 0.5, y: 0.24 } });
    }
    if (linkUrl.trim()) {
      stickers.push({ type: 'link', data: { url: linkUrl.trim() }, position: { x: 0.5, y: 0.78 } });
    }
    return stickers.length ? stickers : null;
  }, [selectedGif, pollQuestion, pollOption1, pollOption2, quizQuestion, quizOptions, quizCorrectOption, sliderPrompt, sliderEmoji, storyTimer, countdownTitle, questionPrompt, mentionHandle, storyLocation, linkUrl]);

  const isTextMode = activeMode === 'TEXT';
  const isEventMode = activeMode === 'EVENT';
  const isAudioMode = activeMode === 'AUDIO';
  const canPublish = isTextMode
    ? storyText.trim().length > 0
    : isEventMode
      ? eventTitle.trim().length > 0
      : Boolean(mediaFile);

  const normalizedEventDraft = useMemo(() => ({
    title: eventTitle.trim(),
    startsAt: eventStartsAt.trim() || null,
    location: eventLocation.trim() || null,
    ctaText: eventCtaText.trim() || 'RSVP / Details',
    ctaUrl: eventCtaUrl.trim() || null,
    description: eventDescription.trim() || null,
  }), [eventTitle, eventStartsAt, eventLocation, eventCtaText, eventCtaUrl, eventDescription]);

  const previewVibeObject = useMemo(() => ({
    id: 'studio_preview',
    type: isTextMode ? 'text' : isEventMode ? 'event' : mediaType,
    url: isTextMode ? '' : (capturedPreview || ''),
    caption: isEventMode ? eventTitle.trim() : storyText.trim(),
    content: isEventMode ? eventTitle.trim() : storyText.trim(),
    duration: isTextMode ? 6 : isEventMode ? VIBE_LIMITS.EVENT_DEFAULT_DURATION_SEC : mediaDuration,
    backgroundColor: backgroundGradient,
    textColor,
    textStyle: {
      font: textFont,
      align: textAlign,
      background: backgroundGradient,
      textColor,
    },
    mediaEdits,
    textOverlays: sanitizeTextOverlays(textOverlays),
    drawingPaths: sanitizeDrawingPaths(drawingPaths),
    music: selectedMusic,
    location: (isEventMode ? (normalizedEventDraft.location || storyLocation.trim()) : storyLocation.trim()) || null,
    linkUrl: (isEventMode ? normalizedEventDraft.ctaUrl : linkUrl.trim()) || null,
    stickers: buildStickers(null, true),
    eventData: isEventMode ? normalizedEventDraft : null,
    ctaText: isEventMode ? normalizedEventDraft.ctaText : '',
    ctaUrl: isEventMode ? normalizedEventDraft.ctaUrl : '',
  }), [
    isTextMode,
    isEventMode,
    eventTitle,
    normalizedEventDraft,
    mediaType,
    capturedPreview,
    storyText,
    mediaDuration,
    backgroundGradient,
    textColor,
    textFont,
    textAlign,
    mediaEdits,
    textOverlays,
    drawingPaths,
    selectedMusic,
    storyLocation,
    linkUrl,
    buildStickers,
  ]);

  // Save draft to IndexedDB (never stores large Blobs in Firestore)
  const handleSaveDraft = async ({ silent = false } = {}) => {
    if (!user?.uid) {
      if (!silent) toast.error('Sign in to save drafts.');
      return null;
    }
    if (!canPublish && textOverlays.length === 0 && drawingPaths.length === 0) {
      if (!silent) toast.error('Add media, event details, or text before saving a draft.');
      return null;
    }
    try {
      const targetDraftType = isTextMode ? 'text' : isEventMode ? 'event' : mediaType;
      const saved = await vibeDraftService.saveDraft(user.uid, {
        id: activeDraftId || undefined,
        idempotencyKey,
        type: targetDraftType,
        content: isEventMode ? eventTitle : storyText,
        mediaBlob: isTextMode ? null : mediaFile,
        mediaName: mediaFile?.name || null,
        mediaType: mediaFile?.type || null,
        duration: isTextMode ? 6 : isEventMode ? VIBE_LIMITS.EVENT_DEFAULT_DURATION_SEC : mediaDuration,
        nativeDuration,
        backgroundColor: backgroundGradient,
        textColor,
        textStyle: { font: textFont, align: textAlign, background: backgroundGradient, textColor },
        mediaEdits,
        textOverlays,
        drawingPaths,
        visibility: audience,
        selectedUsers,
        whoCanReply,
        whoCanReact,
        whoCanShare,
        whoCanSendGifts,
        location: isEventMode ? eventLocation : storyLocation,
        linkUrl: isEventMode ? eventCtaUrl : linkUrl,
        ctaText: isEventMode ? normalizedEventDraft.ctaText : '',
        ctaUrl: isEventMode ? (normalizedEventDraft.ctaUrl || '') : '',
        eventData: isEventMode ? normalizedEventDraft : null,
        music: selectedMusic || null,
        pollQuestion,
        pollOption1,
        pollOption2,
        quizQuestion,
        quizOptions,
        quizCorrectOption,
        sliderPrompt,
        sliderEmoji,
        questionPrompt,
        mentionHandle,
        selectedGif: selectedGif || null,
        storyTimer: Number(storyTimer) || 0,
        countdownTitle,
      });
      setActiveDraftId(saved.id);
      setIdempotencyKey(saved.idempotencyKey);
      await loadDraftsList();
      if (!silent) toast.success('Draft saved on this device');
      return saved;
    } catch (err) {
      if (!silent) toast.error(err?.message || 'Could not save draft locally.');
      return null;
    }
  };

  const handleResumeDraft = async (draft) => {
    if (!draft) return;
    setActiveDraftId(draft.id);
    setIdempotencyKey(draft.idempotencyKey || createVibeIdempotencyKey(user?.uid));
    setStoryText(draft.content || '');
    setBackgroundGradient(draft.backgroundColor || VIBE_TEXT_BACKGROUNDS[0].background);
    setTextColor(draft.textColor || '#FFFFFF');
    setTextFont(draft.textStyle?.font || 'display');
    setTextAlign(draft.textStyle?.align || 'center');
    setMediaEdits(draft.mediaEdits || DEFAULT_MEDIA_EDITS);
    setTextOverlays(Array.isArray(draft.textOverlays) ? draft.textOverlays : []);
    setDrawingPaths(Array.isArray(draft.drawingPaths) ? draft.drawingPaths : []);
    policiesTouchedRef.current = true;
    setAudience(draft.visibility || 'public');
    setSelectedUsers(Array.isArray(draft.selectedUsers) ? draft.selectedUsers : []);
    setWhoCanReply(draft.whoCanReply || VIBE_DEFAULT_SETTINGS.whoCanReply);
    setWhoCanReact(draft.whoCanReact || VIBE_DEFAULT_SETTINGS.whoCanReact);
    setWhoCanShare(draft.whoCanShare || VIBE_DEFAULT_SETTINGS.whoCanShare);
    setWhoCanSendGifts(draft.whoCanSendGifts || VIBE_DEFAULT_SETTINGS.whoCanSendGifts);
    setStoryLocation(draft.location || '');
    setLinkUrl(draft.linkUrl || '');
    setSelectedMusic(draft.music || null);
    setPollQuestion(draft.pollQuestion || '');
    setPollOption1(typeof draft.pollOption1 === 'string' ? draft.pollOption1 : 'Yes');
    setPollOption2(typeof draft.pollOption2 === 'string' ? draft.pollOption2 : 'No');
    setQuizQuestion(draft.quizQuestion || '');
    setQuizOptions(Array.isArray(draft.quizOptions) && draft.quizOptions.length >= 2 ? draft.quizOptions : ['', '']);
    setQuizCorrectOption(Number(draft.quizCorrectOption) || 0);
    setSliderPrompt(draft.sliderPrompt || '');
    setSliderEmoji(draft.sliderEmoji || '🔥');
    setQuestionPrompt(draft.questionPrompt || '');
    setMentionHandle(draft.mentionHandle || '');
    setSelectedGif(draft.selectedGif || null);
    setStoryTimer(Number(draft.storyTimer) || 0);
    setCountdownTitle(draft.countdownTitle || '');

    if (draft.type === 'event') {
      const ev = draft.eventData || {};
      setEventTitle(ev.title || draft.content || '');
      setEventStartsAt(ev.startsAt || '');
      setEventLocation(ev.location || draft.location || '');
      setEventCtaText(ev.ctaText || draft.ctaText || 'RSVP / Details');
      setEventCtaUrl(ev.ctaUrl || draft.ctaUrl || draft.linkUrl || '');
      setEventDescription(ev.description || '');
      if (draft.mediaBlob) {
        try {
          const restoredCover = draft.mediaBlob instanceof File
            ? draft.mediaBlob
            : new File([draft.mediaBlob], draft.mediaName || `event-cover-${Date.now()}.jpg`, { type: draft.mediaType || 'image/jpeg' });
          const url = URL.createObjectURL(restoredCover);
          setMediaFile(restoredCover);
          setMediaType('image');
          setPreviewSafely(url);
        } catch (error) {
          logIgnored('src/screens/CreateStory.jsx:resumeEventCover')(error);
          toast.error('This draft’s cover is unavailable. Re-select an image to continue.');
          clearPreview();
        }
      } else {
        clearPreview();
      }
      setActiveMode('EVENT');
    } else if (draft.type === 'text' || !draft.mediaBlob) {
      clearPreview();
      setActiveMode('TEXT');
    } else {
      try {
        const restoredFile = draft.mediaBlob instanceof File
          ? draft.mediaBlob
          : new File([draft.mediaBlob], draft.mediaName || `draft-${Date.now()}`, { type: draft.mediaType || 'image/jpeg' });
        const url = URL.createObjectURL(restoredFile);
        setMediaFile(restoredFile);
        setMediaType(draft.type || 'image');
        setMediaDuration(draft.duration || 5);
        setNativeDuration(draft.nativeDuration || draft.duration || 15);
        setActiveMode(draft.type === 'video' ? 'VIDEO' : draft.type === 'audio' ? 'AUDIO' : 'STORY');
        setPreviewSafely(url);
      } catch (error) {
        logIgnored('src/screens/CreateStory.jsx:resumeMedia')(error);
        toast.error('This draft’s media is unavailable. Re-select a file to continue.');
        clearPreview();
        setActiveMode('STORY');
      }
    }
    setDraftsDrawerOpen(false);
    toast.success('Draft restored');
  };

  const handleDeleteDraft = async (draftId) => {
    if (!user?.uid) return;
    await vibeDraftService.deleteDraft(user.uid, draftId);
    if (activeDraftId === draftId) setActiveDraftId(null);
    setPendingDeleteDraftId(null);
    await loadDraftsList();
    toast.success('Draft deleted');
  };

  const handleDuplicateDraft = async (draft) => {
    if (!user?.uid || !draft) return;
    try {
      await vibeDraftService.saveDraft(user.uid, {
        ...draft,
        id: `draft_${user.uid}_copy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        idempotencyKey: createVibeIdempotencyKey(user.uid),
      });
      await loadDraftsList();
      toast.success('Draft duplicated');
    } catch (err) {
      __log.warn('[CreateStory] duplicate draft failed:', err?.message);
      toast.error('Could not duplicate that draft.');
    }
  };

  const handlePublishStory = async () => {
    if (publishLockRef.current || !user?.uid || uploadState === VIBE_UPLOAD_STATES.UPLOADING || uploadState === VIBE_UPLOAD_STATES.PUBLISHING) {
      if (!user?.uid) toast.error('Please sign in to publish a Vibe.');
      return;
    }

    let validatedEvent = null;
    if (isTextMode) {
      const textValidation = validateVibeText(storyText);
      if (!textValidation.valid) {
        toast.error(textValidation.error);
        return;
      }
    } else if (isEventMode) {
      const eventValidation = validateVibeEvent({
        title: eventTitle,
        startsAt: eventStartsAt,
        location: eventLocation,
        ctaText: eventCtaText,
        ctaUrl: eventCtaUrl,
        description: eventDescription,
      });
      if (!eventValidation.valid) {
        toast.error(eventValidation.error);
        return;
      }
      validatedEvent = eventValidation.eventData;
      if (mediaFile) {
        const coverValidation = validateVibeMedia(mediaFile, { expectedKind: 'image' });
        if (!coverValidation.valid) {
          toast.error(coverValidation.error);
          return;
        }
      }
    } else {
      if (!mediaFile) {
        toast.error('Capture or select a photo, video, or audio clip.');
        return;
      }
      const mediaValidation = validateVibeMedia(mediaFile, {
        durationSec: mediaDuration,
        expectedKind: mediaType === 'audio' ? 'audio' : null,
      });
      if (!mediaValidation.valid) {
        toast.error(mediaValidation.error);
        return;
      }
    }

    const selectedUserIds = selectedUsers.map((u) => u.id);
    const audienceCheck = validateAudienceSelection(audience, selectedUserIds);
    if (!audienceCheck.valid) {
      toast.error(audienceCheck.error);
      setAudienceModalOpen(true);
      return;
    }

    const vibeSafety = evaluateContentSafety({
      text: isEventMode ? `${eventTitle}\n${eventDescription}` : storyText,
      extraFields: [
        ...(Array.isArray(textOverlays) ? textOverlays.map((ov) => ov?.text || '') : []),
        pollQuestion,
        pollOption1,
        pollOption2,
        quizQuestion,
        ...quizOptions,
        sliderPrompt,
        countdownTitle,
        questionPrompt,
        storyLocation,
        linkUrl,
        mentionHandle,
        eventLocation,
        eventCtaText,
        eventCtaUrl,
        mediaFile?.name || '',
      ],
    });
    if (!vibeSafety.allowed) {
      toast.error(vibeSafety.reason);
      return;
    }

    const captionCheck = validateVibeCaption(isEventMode ? '' : storyText);
    if (!captionCheck.valid) {
      toast.error(captionCheck.error);
      return;
    }
    const pollCheck = pollQuestion.trim()
      ? validateVibePoll({ question: pollQuestion, options: [pollOption1, pollOption2] })
      : { valid: true, poll: null };
    const quizCheck = validateVibeQuiz({
      question: quizQuestion,
      options: quizOptions,
      correctOption: quizCorrectOption,
    });
    const linkCheck = validateVibeLink(linkUrl);
    const locationCheck = validateVibeLocation(storyLocation);
    const countdownCheck = validateVibeCountdown({ title: countdownTitle, seconds: storyTimer });
    const sliderPromptCheck = validateVibePrompt(sliderPrompt, {
      label: 'Emoji slider prompt',
      max: VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX,
    });
    const questionPromptCheck = validateVibePrompt(questionPrompt, {
      label: 'Q&A prompt',
      max: VIBE_STICKER_LIMITS.QUESTION_PROMPT_MAX,
    });
    const mentionCheck = validateVibePrompt(mentionHandle, {
      label: 'Mention handle',
      max: VIBE_STICKER_LIMITS.MENTION_HANDLE_MAX,
    });
    const stickerCheck = [
      pollCheck,
      quizCheck,
      linkCheck,
      locationCheck,
      countdownCheck,
      sliderPromptCheck,
      questionPromptCheck,
      mentionCheck,
    ].find((check) => !check.valid);
    if (stickerCheck) {
      toast.error(stickerCheck.error);
      return;
    }

    publishLockRef.current = true;
    emitSyncProgress('vibe_publish', true, 'Publishing Vibe…');
    stopMusicPreview();
    setPreviewOpen(false);
    setUploadError(null);
    setUploadProgress(null);
    setUploadState(VIBE_UPLOAD_STATES.PREPARING);

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    try {
      const storyService = getStoryService();
      const targetType = isTextMode ? 'text' : isEventMode ? 'event' : mediaType;
      const cleanPoll = pollCheck.poll;
      const cleanQuiz = quizCheck.quiz;
      const cleanEmojiSlider = sliderPromptCheck.applicable
        ? { prompt: sliderPromptCheck.prompt, emoji: sliderEmoji || '🔥' }
        : null;
      const cleanCountdown = countdownCheck.countdown
        ? { ...countdownCheck.countdown, endsAt: Date.now() + countdownCheck.countdown.seconds * 1000 }
        : null;

      let uploadFile = isTextMode ? null : mediaFile;
      let didBakeImage = false;
      let normalizedEdits = { ...mediaEdits };
      if ((targetType === 'image' || (targetType === 'event' && uploadFile)) && capturedPreview) {
        uploadFile = await bakeEditedImageFile(uploadFile, capturedPreview, mediaEdits);
        didBakeImage = Boolean(uploadFile);
        normalizedEdits = {
          ...mediaEdits,
          rotation: 0,
          brightness: 100,
          contrast: 100,
          aspectRatio: 'original',
        };
      }

      const clippedDuration = targetType === 'video'
        ? Math.max(1, Math.min(VIBE_LIMITS.VIDEO_MAX_DURATION_SEC, Math.round((mediaEdits.trimEnd ?? mediaDuration) - (mediaEdits.trimStart ?? 0))))
        : isTextMode
          ? 6
          : isEventMode
            ? VIBE_LIMITS.EVENT_DEFAULT_DURATION_SEC
            : mediaDuration;

      const rawMentionHandle = mentionHandle.trim().replace(/^@/, '');
      const overlayText = (textOverlays || []).map((o) => o?.text || '').join(' ');
      const eventEntityText = isEventMode
        ? `${validatedEvent?.title || ''} ${validatedEvent?.description || ''}`.trim()
        : '';
      const combinedText = `${storyText.trim()} ${overlayText} ${eventEntityText}`.trim();
      const extractedHashtags = extractHashtags(combinedText);
      const extractedMentions = extractMentions(
        combinedText,
        rawMentionHandle ? [rawMentionHandle] : []
      );
      const [resolvedMention, resolvedBodyMentionUsers] = await Promise.all([
        rawMentionHandle
          ? resolveHandleToUser(rawMentionHandle, { excludeUid: user?.uid }).catch((err) => {
              logIgnored('src/screens/CreateStory.jsx:resolveHandle')(err);
              return null;
            })
          : Promise.resolve(null),
        extractedMentions.length > 0
          ? resolveHandlesToUsers(extractedMentions, { excludeUid: user?.uid }).catch((err) => {
              logIgnored('src/screens/CreateStory.jsx:resolveHandles')(err);
              return [];
            })
          : Promise.resolve([]),
      ]);
      const taggedUsers = mergeTaggedUsers(
        resolvedBodyMentionUsers,
        resolvedMention?.uid ? [resolvedMention.uid] : [],
        [],
        user?.uid
      );

      const storyPayload = {
        type: targetType,
        content: isEventMode ? (validatedEvent?.title || '') : storyText.trim(),
        mediaFile: uploadFile,
        duration: clippedDuration,
        backgroundColor: backgroundGradient || 'var(--arv-surface-inset)',
        textColor,
        textStyle: { font: textFont, align: textAlign, background: backgroundGradient, textColor },
        mediaEdits: normalizedEdits,
        textOverlays: sanitizeTextOverlays(textOverlays),
        drawingPaths: sanitizeDrawingPaths(drawingPaths),
        poll: cleanPoll,
        quiz: cleanQuiz,
        emojiSlider: cleanEmojiSlider,
        countdown: cleanCountdown,
        music: selectedMusic || null,
        linkUrl: (isEventMode ? validatedEvent?.ctaUrl : linkUrl.trim()) || null,
        location: (isEventMode ? (validatedEvent?.location || storyLocation.trim()) : storyLocation.trim()) || null,
        taggedUsers: taggedUsers,
        mentions: extractedMentions,
        hashtags: extractedHashtags,
        handlesResolved: true,
        _alreadyBaked: didBakeImage,
        stickers: buildStickers(resolvedMention, false),
        visibility: audience,
        selectedUserIds: audienceCheck.selectedUserIds,
        whoCanReply,
        whoCanReact,
        whoCanShare,
        whoCanSendGifts,
        idempotencyKey,
        ...(isEventMode && validatedEvent
          ? {
              eventData: validatedEvent,
              ctaText: validatedEvent.ctaText,
              ctaUrl: validatedEvent.ctaUrl,
            }
          : {}),
      };

      const publishOptions = {
        idempotencyKey,
        abortSignal: abortController.signal,
        onUploadHandle: (handle) => {
          activeUploadHandleRef.current = handle;
        },
        onProgress: (pct) => {
          if (typeof pct === 'number') {
            setUploadProgress((prev) => Math.max(prev ?? 0, Math.min(100, Math.round(pct))));
          }
        },
        onStateChange: (nextState, extra = {}) => {
          if (typeof nextState === 'string') {
            setUploadState(nextState);
            if (typeof extra?.progress === 'number') {
              setUploadProgress((prev) => Math.max(prev ?? 0, Math.min(100, Math.round(extra.progress))));
            }
          } else if (nextState && typeof nextState === 'object') {
            if (nextState.state) setUploadState(nextState.state);
            if (typeof nextState.progress === 'number') {
              setUploadProgress((prev) => Math.max(prev ?? 0, Math.min(100, Math.round(nextState.progress))));
            }
          }
        },
      };

      const res = await storyService.createStory(storyPayload, publishOptions);
      // The user can choose "Continue in background" and navigate away while a
      // Vibe uploads. A publish that finishes after unmount must only notify;
      // navigating a screen the user already left would yank them to /stories.
      if (res?.queued) {
        // Queued results also carry `success: true`; check the queued flag
        // first or the UI claims the Vibe is live before it was published.
        toast.info('Publish queued — your Vibe will appear automatically when the connection recovers.');
        if (isMountedRef.current) {
          setUploadProgress(100);
          setUploadState(VIBE_UPLOAD_STATES.IDLE);
          navigate('/stories', { replace: true });
        }
      } else if (res?.success) {
        if (activeDraftId) {
          await vibeDraftService.deleteDraft(user.uid, activeDraftId).catch(logIgnored('src/screens/CreateStory.jsx:1277'));
        }
        toast.success('Vibe published!');
        if (isMountedRef.current) {
          setUploadProgress(100);
          setUploadState(VIBE_UPLOAD_STATES.PUBLISHED);
          setUploadState(VIBE_UPLOAD_STATES.IDLE);
          navigate('/stories', { replace: true });
        }
      } else if (isMountedRef.current) {
        setUploadState(VIBE_UPLOAD_STATES.FAILED);
        setUploadError(res?.error || 'Failed to publish Vibe');
      } else {
        toast.error(res?.error || 'Vibe publication failed');
      }
    } catch (err) {
      const wasCancelled = err?.code === 'storage/canceled' || err?.name === 'AbortError';
      if (isMountedRef.current) {
        if (wasCancelled) {
          setUploadState(VIBE_UPLOAD_STATES.CANCELLED);
          setUploadError('Upload cancelled before publishing.');
        } else {
          setUploadState(VIBE_UPLOAD_STATES.FAILED);
          setUploadError(err?.message || 'Vibe publication failed');
        }
      } else if (!wasCancelled) {
        toast.error(err?.message || 'Vibe publication failed');
      }
    } finally {
      publishLockRef.current = false;
      activeUploadHandleRef.current = null;
      abortControllerRef.current = null;
      emitSyncProgress('vibe_publish', false);
    }
  };

  const handleMinimizeUpload = useCallback(() => {
    setUploadState(VIBE_UPLOAD_STATES.IDLE);
    toast.info('Publishing in the background — keep browsing; we will notify you when it is live.');
  }, []);

  const handleCancelUpload = async () => {
    abortControllerRef.current?.abort();
    try {
      await activeUploadHandleRef.current?.cancel?.();
    } catch (error) { logIgnored('src/screens/CreateStory.jsx:1585')(error); /* noop */ }
    await getStoryService().cancelUpload(idempotencyKey);
    setUploadState(VIBE_UPLOAD_STATES.CANCELLED);
    setUploadError('Upload cancelled before publishing.');
  };

  const liveVideoZoomStyle = {
    transform: `${facingMode === 'user' ? 'scaleX(-1) ' : ''}${zoomLevel === '0.5' ? 'scale(0.88)' : zoomLevel === '2' ? 'scale(1.25)' : 'scale(1)'}`,
    transition: 'transform 200ms ease-out',
  };

  const isBrushActive = activeTool === 'freehand';
  const isEditingOverlays = !isBrushActive && (activeTool === 'overlays' || (!activeTool && textOverlays.length > 0));
  const audienceMeta = getAudienceMeta(audience);
  const interactionControls = [
    {
      id: 'reply',
      label: 'Replies',
      value: whoCanReply,
      onChange: (val) => { policiesTouchedRef.current = true; setWhoCanReply(val); },
    },
    {
      id: 'react',
      label: 'Reactions',
      value: whoCanReact,
      onChange: (val) => { policiesTouchedRef.current = true; setWhoCanReact(val); },
    },
    {
      id: 'share',
      label: 'Shares',
      value: whoCanShare,
      onChange: (val) => { policiesTouchedRef.current = true; setWhoCanShare(val); },
    },
    {
      id: 'gifts',
      label: 'Gifts',
      value: whoCanSendGifts,
      onChange: (val) => { policiesTouchedRef.current = true; setWhoCanSendGifts(val); },
    },
  ];
  const topOverlayOffset = toolsExpanded ? 'top-36 lg:top-20' : 'top-20';
  const visibleCreativeTools = useMemo(
    () => CREATIVE_TOOLS.filter((tool) => tool.id !== 'music' || musicLibraryEnabled),
    [musicLibraryEnabled]
  );

  const openMediaPicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const mediaPickerAccept = isEventMode
    ? 'image/*'
    : isAudioMode
      ? 'audio/*,.mp3,.m4a,.aac,.wav,.ogg,.webm,.flac'
      : activeMode === 'PHOTO'
        ? 'image/*'
        : activeMode === 'VIDEO'
          ? 'video/*'
          : 'image/*,video/*,audio/*,.mp3,.m4a,.aac,.wav,.ogg,.webm,.flac';

  const renderCreativeToolButtons = (variant = 'desktop') =>
    visibleCreativeTools.map((tool) => {
      const Icon = tool.icon;
      const isSelected = activeTool === tool.id;
      const disabledAdjust = tool.id === 'adjust' && (!capturedPreview || isTextMode || mediaType === 'audio');
      return (
        <button
          type="button"
          key={tool.id}
          disabled={disabledAdjust}
          aria-pressed={isSelected}
          onClick={() => {
            setActiveTool(isSelected ? null : tool.id);
            if (tool.id === 'music' && !isSelected && musicTracks.length === 0) loadMusicTracks();
          }}
          className={cn(
            variant === 'desktop'
              ? 'w-full min-h-[44px] flex items-center gap-3 px-3.5 py-2 rounded-2xl text-xs font-semibold transition-all duration-150 cursor-pointer disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
              : 'min-h-[44px] flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-35 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isSelected
              ? variant === 'desktop'
                ? 'text-onmedia shadow-md'
                : 'text-onmedia'
              : variant === 'desktop'
                ? isDark
                  ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] hover:bg-white/10 hover:text-onmedia'
                  : 'text-arv-ink hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] hover:bg-white/10'
          )}
          style={isSelected ? { background: BRAND_GRADIENT } : undefined}
        >
          <Icon className={variant === 'desktop' ? 'w-4 h-4 shrink-0' : 'w-3.5 h-3.5'} aria-hidden="true" />
          <span>{tool.label}</span>
        </button>
      );
    });

  const hasActiveStickers = Boolean(
    selectedMusic ||
    storyLocation.trim() ||
    mentionHandle.trim() ||
    pollQuestion.trim() ||
    quizQuestion.trim() ||
    sliderPrompt.trim() ||
    questionPrompt.trim() ||
    storyTimer > 0 ||
    linkUrl.trim()
  );

  return (
    <div className={cn(
      'fixed inset-0 lg:static z-40 lg:min-h-[100dvh] select-none overflow-hidden lg:overflow-x-hidden transition-colors duration-300',
      isDark ? 'bg-arv-canvas text-onmedia' : 'bg-[var(--arv-bg-dark-elevated)] lg:bg-arv-canvas text-onmedia lg:text-arv-ink'
    )}>
      <div className="max-w-7xl mx-auto h-full lg:min-h-[100dvh] flex flex-col lg:flex-row items-center justify-between p-0 lg:p-6 gap-0 lg:gap-8 relative z-10">

        {/* Left Column: Studio Header & Creative Tools (Desktop) */}
        <div className="hidden lg:flex flex-col justify-between h-[780px] w-72 py-2">
          <div>
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-2xl flex items-center justify-center font-black text-xl text-onmedia shadow-lg"
                style={{ background: BRAND_GRADIENT }}
              >
                A
              </div>
              <div>
                <h1 className="text-xl font-black font-display tracking-tight">
                  Vibes Studio
                </h1>
                <p className={cn('text-xs font-semibold', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary')}>
                  Capture, edit &amp; publish
                </p>
              </div>
            </div>

            {savedDrafts.length > 0 && (
              <button
                type="button"
                onClick={() => setDraftsDrawerOpen(true)}
                className={cn(
                  'mt-4 w-full min-h-[44px] px-3.5 py-2 rounded-2xl border flex items-center justify-between text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'bg-white/5 border-white/15 text-onmedia hover:bg-white/10' : 'bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] shadow-sm'
                )}
              >
                <span className="inline-flex items-center gap-2">
                  <FolderOpen className={cn('w-4 h-4', isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]')} aria-hidden="true" />
                  <span className="tabular-nums">Saved Drafts ({savedDrafts.length})</span>
                </span>
                <ChevronRight className="w-4 h-4 opacity-60" aria-hidden="true" />
              </button>
            )}

            <div className="mt-6">
              <span className={cn('text-[11px] font-bold uppercase tracking-widest block mb-2.5', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary')}>
                Studio Tools
              </span>
              <div className={cn(
                'border rounded-3xl p-2 space-y-1 backdrop-blur shadow-xl max-h-[460px] overflow-y-auto',
                isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-arv-line'
              )}>
                {renderCreativeToolButtons('desktop')}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('/stories')}
            className={cn(
              'w-full min-h-[44px] rounded-2xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              isDark
                ? 'border-white/15 bg-white/5 hover:bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]'
                : 'border-arv-line bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink shadow-sm'
            )}
          >
            <span>Browse Vibes Feed</span>
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Center: Studio Canvas */}
        <div
          onDragOver={(e) => {
            if (!isTextMode) {
              e.preventDefault();
              if (!isDragOverStage) setIsDragOverStage(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              setIsDragOverStage(false);
            }
          }}
          onDrop={(e) => {
            setIsDragOverStage(false);
            if (isTextMode) return;
            const dropped = e.dataTransfer?.files?.[0];
            if (dropped) {
              e.preventDefault();
              void processPickedMediaFile(dropped);
            }
          }}
          className={cn(
            'relative w-full h-[100dvh] rounded-none border-0 lg:max-w-[440px] lg:h-[calc(100dvh-2rem)] lg:max-h-[860px] lg:rounded-3xl bg-[var(--arv-bg-dark-elevated)] lg:border shadow-2xl overflow-hidden flex flex-col justify-between text-onmedia transition-all',
            isDragOverStage ? 'lg:border-[var(--arv-info)] ring-2 ring-[color-mix(in_srgb,var(--arv-info)_60%,transparent)]' : 'lg:border-white/15'
          )}
        >

          {/* Media / Canvas Stage */}
          <div
            className="absolute inset-0 z-0 bg-arv-surface-inset"
            style={isTextMode || isEventMode || mediaType === 'audio' ? { background: backgroundGradient } : undefined}
          >
            {isEventMode ? (
              <div className="relative w-full h-full flex flex-col justify-start sm:justify-center px-5 pt-20 pb-48 lg:pt-20 lg:pb-44 overflow-y-auto">
                {capturedPreview && (
                  <>
                    <LazyImage
                      src={capturedPreview}
                      alt="Event cover"
                      className="absolute inset-0 w-full h-full object-cover opacity-50 pointer-events-none"
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-black/65 via-black/50 to-black/80 pointer-events-none" />
                  </>
                )}
                <div className="relative z-10 w-full rounded-3xl bg-[color-mix(in_srgb,var(--arv-canvas)_75%,transparent)] backdrop-blur border border-white/20 p-4 space-y-2.5 shadow-2xl">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)]">
                      <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Event Vibe</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={openMediaPicker}
                        className="min-h-[44px] px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-[11px] font-semibold text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        {capturedPreview ? 'Change Cover' : 'Add Cover'}
                      </button>
                      {capturedPreview && (
                        <button
                          type="button"
                          onClick={clearPreview}
                          className="min-h-[44px] px-3 py-1.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_45%,transparent)] text-[11px] font-semibold text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    aria-label="Event title"
                    type="text"
                    maxLength={120}
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    placeholder="Event title (required)"
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-white/10 border border-white/20 text-sm font-bold text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="space-y-1.5">
                      <input
                        aria-label="Event date and time"
                        type="text"
                        maxLength={64}
                        value={eventStartsAt}
                        onChange={(e) => setEventStartsAt(e.target.value)}
                        placeholder="Date & time (e.g. Fri 8 PM)"
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      />
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {['Tonight 8 PM', 'Tomorrow', 'This Weekend'].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setEventStartsAt(preset)}
                            className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      aria-label="Event location"
                      type="text"
                      maxLength={140}
                      value={eventLocation}
                      onChange={(e) => setEventLocation(e.target.value)}
                      placeholder="Venue or City"
                      className="w-full min-h-[44px] self-start px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    />
                  </div>
                  <div className="space-y-1">
                    <textarea
                      aria-label="Event details"
                      rows={2}
                      maxLength={300}
                      value={eventDescription}
                      onChange={(e) => setEventDescription(e.target.value)}
                      placeholder="What should attendees expect?"
                      className="w-full px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple resize-none"
                    />
                    <div className="flex justify-end text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] tabular-nums">
                      {eventDescription.length}/300
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      aria-label="Event button label"
                      type="text"
                      maxLength={40}
                      value={eventCtaText}
                      onChange={(e) => setEventCtaText(e.target.value)}
                      placeholder="Button label (e.g. RSVP)"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    />
                    <input
                      aria-label="Event link URL"
                      type="url"
                      maxLength={500}
                      value={eventCtaUrl}
                      onChange={(e) => setEventCtaUrl(e.target.value)}
                      placeholder="https://… (optional)"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    />
                  </div>
                </div>
              </div>
            ) : capturedPreview ? (
              mediaType === 'video' ? (
                <video
                  ref={previewVideoRef}
                  src={capturedPreview}
                  controls
                  autoPlay
                  loop
                  muted={Boolean(mediaEdits.muted)}
                  playsInline
                  onLoadedMetadata={(e) => {
                    const vid = e.currentTarget;
                    const tStart = Math.max(0, Number(mediaEdits.trimStart || 0));
                    if (tStart > 0 && vid.currentTime < tStart) {
                      try { vid.currentTime = tStart; } catch (error) { logIgnored('src/screens/CreateStory.jsx:1929')(error); /* noop */ }
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const vid = e.currentTarget;
                    const tStart = Math.max(0, Number(mediaEdits.trimStart || 0));
                    const tEnd = Number(mediaEdits.trimEnd || 0);
                    if (tEnd > tStart && vid.currentTime >= tEnd) {
                      vid.currentTime = tStart;
                    }
                  }}
                  className={cn('w-full h-full', mediaEdits.fitMode === 'cover' ? 'object-cover' : 'object-contain')}
                />
              ) : mediaType === 'audio' ? (
                <div className="w-full h-full flex flex-col items-center justify-center px-6 gap-5 text-center">
                  <div className="w-20 h-20 rounded-3xl bg-white/15 border border-white/25 backdrop-blur flex items-center justify-center">
                    <Music className="w-9 h-9 text-onmedia" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-bold text-onmedia truncate max-w-full">
                    {mediaFile?.name || 'Audio Vibe'}
                  </p>
                  <audio src={capturedPreview} controls className="w-full max-w-xs" />
                </div>
              ) : (
                <div className="w-full h-full flex items-center justify-center overflow-hidden">
                  <LazyImage
                    src={capturedPreview}
                    alt="Vibe capture preview"
                    style={{
                      filter: `brightness(${mediaEdits.brightness ?? 100}%) contrast(${mediaEdits.contrast ?? 100}%)`,
                      transform: mediaEdits.rotation ? `rotate(${mediaEdits.rotation}deg)` : undefined,
                    }}
                    className={cn(
                      mediaEdits.aspectRatio === '9:16'
                        ? 'aspect-[9/16] w-full'
                        : mediaEdits.aspectRatio === '4:5'
                          ? 'aspect-[4/5] w-full'
                          : mediaEdits.aspectRatio === '1:1'
                            ? 'aspect-square w-full'
                            : 'w-full h-full',
                      mediaEdits.fitMode === 'cover' ? 'object-cover' : 'object-contain'
                    )}
                  />
                </div>
              )
            ) : isTextMode ? (
              <div className="w-full h-full flex flex-col items-center justify-center px-8 pt-24 pb-44">
                <textarea
                  aria-label="Text Vibe content"
                  value={storyText}
                  onChange={(e) => setStoryText(e.target.value)}
                  placeholder="Write your Vibe..."
                  rows={5}
                  maxLength={VIBE_LIMITS.TEXT_MAX_LENGTH}
                  style={{
                    color: textColor,
                    fontFamily: getVibeFontCss(textFont),
                    textAlign,
                  }}
                  className="w-full bg-transparent text-2xl sm:text-3xl font-extrabold placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] outline-none resize-none leading-snug"
                />
                <span className="text-[11px] font-medium tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] mt-2">
                  {storyText.length} / {VIBE_LIMITS.TEXT_MAX_LENGTH}
                </span>
              </div>
            ) : isAudioMode ? (
              <div className="w-full h-full flex flex-col items-center justify-center px-6 text-center bg-arv-surface-inset gap-3.5">
                <div className={cn(
                  'w-16 h-16 rounded-2xl border flex items-center justify-center transition-all',
                  isRecording
                    ? 'bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] border-[var(--arv-error)] ring-2 ring-[var(--arv-error)] shadow-md'
                    : 'bg-white/10 border-white/15'
                )}>
                  <Mic className="w-7 h-7 text-onmedia" aria-hidden="true" />
                </div>
                <div className="space-y-1 max-w-xs">
                  <p className="text-onmedia font-bold text-sm tabular-nums">
                    {isRecording
                      ? `Recording Audio (${recordSeconds}s / ${VIBE_LIMITS.AUDIO_MAX_DURATION_SEC}s)`
                      : audioPermission === 'denied'
                        ? 'Microphone permission blocked'
                        : audioPermission === 'unavailable'
                          ? 'Microphone unavailable on this browser'
                          : 'Record Audio'}
                  </p>
                  <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] text-xs leading-relaxed">
                    {audioPermission === 'denied'
                      ? 'Allow microphone access in browser settings, or pick an MP3, M4A, WAV, or OGG clip from Gallery below.'
                      : 'Capture a voice note up to 60 seconds, or pick an audio file from Gallery below.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={isRecording ? stopAudioRecording : startAudioRecording}
                    disabled={audioPermission === 'requesting'}
                    className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    style={{ background: isRecording ? 'var(--arv-error)' : BRAND_GRADIENT }}
                  >
                    <Mic className="w-4 h-4" aria-hidden="true" />
                    <span>{isRecording ? 'Stop Recording' : audioPermission === 'requesting' ? 'Requesting…' : 'Record Audio'}</span>
                  </button>
                </div>
              </div>
            ) : cameraActive ? (
              <video
                ref={videoRef}
                playsInline
                muted
                style={liveVideoZoomStyle}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center px-6 text-center bg-arv-surface-inset gap-3.5">
                <div className="w-14 h-14 rounded-2xl bg-white/10 border border-white/15 flex items-center justify-center">
                  <ImageIcon className="w-7 h-7 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]" aria-hidden="true" />
                </div>
                <div className="space-y-1 max-w-xs">
                  <p className="text-onmedia font-bold text-sm">
                    {cameraPermission === 'denied'
                      ? 'Camera permission blocked'
                      : cameraPermission === 'unavailable'
                        ? 'Camera unavailable on this browser'
                        : 'Create a Vibe'}
                  </p>
                  <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] text-xs leading-relaxed">
                    {cameraPermission === 'denied'
                      ? 'Allow camera access in browser settings, or pick a photo/video from Gallery below.'
                      : 'Pick media from Gallery below, drag & drop a file, or enable your camera.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => requestCameraAccess()}
                    disabled={cameraPermission === 'requesting'}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold text-onmedia inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Camera className="w-4 h-4" aria-hidden="true" />
                    <span>{cameraPermission === 'requesting' ? 'Requesting…' : 'Enable Camera'}</span>
                  </button>
                </div>
              </div>
            )}

            {capturedPreview && !isTextMode && !isEventMode && !activeTool && (
              <div className="absolute top-16 right-3.5 z-20 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={clearPreview}
                  aria-label="Remove selected media"
                  className="min-h-[44px] px-3.5 py-1.5 rounded-full bg-[color-mix(in_srgb,var(--arv-error)_35%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_55%,transparent)] backdrop-blur border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[11px] font-bold text-onmedia transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Remove
                </button>
              </div>
            )}

            {isDragOverStage && !isTextMode && (
              <div className="absolute inset-4 z-30 rounded-2xl border-2 border-dashed border-[var(--arv-info)] bg-[color-mix(in_srgb,var(--arv-canvas)_80%,transparent)] backdrop-blur flex flex-col items-center justify-center gap-2 pointer-events-none">
                <ImageIcon className="w-8 h-8 text-[var(--arv-info)]" aria-hidden="true" />
                <p className="text-sm font-bold text-onmedia">Drop media to attach</p>
                <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Photo, video, or audio clip</p>
              </div>
            )}

            <div className="absolute inset-0 bg-gradient-to-b from-black/50 via-transparent to-black/80 pointer-events-none" />

            {/* Interactive Non-Destructive Drawing Stage */}
            <VibeDrawingStage
              active={isBrushActive}
              paths={drawingPaths}
              brushColor={brushColor}
              brushSize={brushSize}
              brushMode={brushMode}
              onPathsChange={handleDrawingChange}
            />

            {/* Draggable Repositionable Multi-Text Overlays */}
            <VibeDraggableOverlaysStage
              overlays={textOverlays}
              selectedId={selectedOverlayId}
              editable={isEditingOverlays && !isBrushActive}
              onSelect={(id) => {
                setSelectedOverlayId(id);
                setActiveTool('overlays');
              }}
              onMoveOverlay={handleMoveOverlay}
            />

            {/* Overlay Text Caption when in Media mode */}
            {!isTextMode && !isEventMode && storyText && (
              <div className="absolute inset-x-6 bottom-44 flex items-center justify-center z-10 pointer-events-none">
                <p className="text-lg font-extrabold text-onmedia text-center px-3 py-1.5 rounded-xl bg-black/55 backdrop-blur drop-shadow">
                  {storyText}
                </p>
              </div>
            )}

            {/* Floating canvas kept uncluttered; active sticker chips are surfaced in the bottom studio dock */}

            {/* Active Tool Popovers */}
            {activeTool === 'adjust' && capturedPreview && !isTextMode && mediaType !== 'audio' && (
              <div className={cn('absolute inset-x-4 z-30', topOverlayOffset)}>
                <VibeMediaEditorPanel
                  mediaType={mediaType}
                  mediaEdits={mediaEdits}
                  nativeDuration={nativeDuration}
                  onChangeEdits={(patch) => setMediaEdits((prev) => ({ ...prev, ...patch }))}
                  onResetEdits={() => setMediaEdits(DEFAULT_MEDIA_EDITS)}
                  onCaptureVideoCover={mediaType === 'video' ? handleCaptureVideoCover : null}
                  onClose={() => setActiveTool(null)}
                />
              </div>
            )}

            {activeTool === 'overlays' && (
              <div className={cn('absolute inset-x-4 z-30', topOverlayOffset)}>
                <VibeTextOverlayPanel
                  overlays={textOverlays}
                  selectedId={selectedOverlayId}
                  onSelect={setSelectedOverlayId}
                  onAdd={handleAddOverlay}
                  onUpdate={handleUpdateOverlay}
                  onDelete={handleDeleteOverlay}
                  onClose={() => setActiveTool(null)}
                />
              </div>
            )}

            {activeTool === 'freehand' && (
              <div className={cn('absolute inset-x-4 z-30', topOverlayOffset)}>
                <VibeDrawingToolbar
                  brushColor={brushColor}
                  onBrushColorChange={setBrushColor}
                  brushSize={brushSize}
                  onBrushSizeChange={setBrushSize}
                  brushMode={brushMode}
                  onBrushModeChange={setBrushMode}
                  canUndo={undoStack.length > 0}
                  canRedo={redoStack.length > 0}
                  hasPaths={drawingPaths.length > 0}
                  onUndo={handleUndoDrawing}
                  onRedo={handleRedoDrawing}
                  onClear={handleClearDrawing}
                  onDone={() => setActiveTool(null)}
                />
              </div>
            )}

            {activeTool === 'poll' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Poll Sticker</span>
                  <div className="flex items-center gap-1">
                    {pollQuestion.trim() && (
                      <button
                        type="button"
                        onClick={() => { setPollQuestion(''); setPollOption1('Yes'); setPollOption2('No'); }}
                        className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close poll editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Poll question"
                  type="text"
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value.slice(0, VIBE_STICKER_LIMITS.POLL_QUESTION_MAX))}
                  placeholder="Ask a question..."
                  maxLength={VIBE_STICKER_LIMITS.POLL_QUESTION_MAX}
                  className="w-full text-sm font-bold bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <input
                  type="text"
                  value={pollOption1}
                  onChange={(e) => setPollOption1(e.target.value.slice(0, VIBE_STICKER_LIMITS.POLL_OPTION_MAX))}
                  placeholder="Option 1"
                  aria-label="Poll option 1"
                  maxLength={VIBE_STICKER_LIMITS.POLL_OPTION_MAX}
                  className="w-full p-2.5 rounded-xl bg-white/10 text-xs font-semibold text-center border border-white/10 outline-none focus:border-white/40"
                />
                <input
                  type="text"
                  value={pollOption2}
                  onChange={(e) => setPollOption2(e.target.value.slice(0, VIBE_STICKER_LIMITS.POLL_OPTION_MAX))}
                  placeholder="Option 2"
                  aria-label="Poll option 2"
                  maxLength={VIBE_STICKER_LIMITS.POLL_OPTION_MAX}
                  className="w-full p-2.5 rounded-xl bg-white/10 text-xs font-semibold text-center border border-white/10 outline-none focus:border-white/40"
                />
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'quiz' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/90 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5 max-h-[60%] overflow-y-auto', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Quiz Sticker</span>
                  <div className="flex items-center gap-1">
                    {quizQuestion.trim() && (
                      <button
                        type="button"
                        onClick={() => { setQuizQuestion(''); setQuizOptions(['', '']); setQuizCorrectOption(0); }}
                        className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close quiz editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Quiz question"
                  type="text"
                  value={quizQuestion}
                  onChange={(e) => setQuizQuestion(e.target.value.slice(0, VIBE_STICKER_LIMITS.QUIZ_QUESTION_MAX))}
                  placeholder="Ask a trivia question…"
                  maxLength={VIBE_STICKER_LIMITS.QUIZ_QUESTION_MAX}
                  className="w-full text-sm font-bold bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <div className="space-y-2">
                  {quizOptions.map((opt, idx) => {
                    const isCorrect = quizCorrectOption === idx;
                    return (
                      <div key={idx} className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setQuizCorrectOption(idx)}
                          aria-label={`Mark option ${idx + 1} as correct answer`}
                          aria-pressed={isCorrect}
                          className={cn(
                            'w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-colors cursor-pointer',
                            isCorrect ? 'bg-[var(--arv-success)] border-[var(--arv-success)] text-onmedia' : 'bg-white/10 border-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] hover:bg-white/20'
                          )}
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <input
                          type="text"
                          value={opt}
                          onChange={(e) => {
                            const next = [...quizOptions];
                            next[idx] = e.target.value.slice(0, VIBE_STICKER_LIMITS.QUIZ_OPTION_MAX);
                            setQuizOptions(next);
                          }}
                          placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                          aria-label={`Quiz option ${idx + 1}`}
                          maxLength={VIBE_STICKER_LIMITS.QUIZ_OPTION_MAX}
                          className="flex-1 min-h-[44px] p-2 rounded-xl bg-white/10 text-xs font-semibold border border-white/10 outline-none focus:border-white/40"
                        />
                        {quizOptions.length > 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const next = quizOptions.filter((_, i) => i !== idx);
                              setQuizOptions(next);
                              if (quizCorrectOption >= next.length) setQuizCorrectOption(0);
                            }}
                            aria-label={`Remove quiz option ${idx + 1}`}
                            className="w-11 h-11 rounded-xl hover:bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {quizOptions.length < 4 && (
                  <button
                    type="button"
                    onClick={() => setQuizOptions((prev) => [...prev, ''])}
                    className="w-full min-h-[44px] py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] cursor-pointer"
                  >
                    + Add option ({quizOptions.length}/4)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'emoji_slider' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-3', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Emoji Slider</span>
                  <div className="flex items-center gap-1">
                    {sliderPrompt.trim() && (
                      <button
                        type="button"
                        onClick={() => setSliderPrompt('')}
                        className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close emoji slider editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Emoji slider prompt"
                  type="text"
                  value={sliderPrompt}
                  onChange={(e) => setSliderPrompt(e.target.value.slice(0, VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX))}
                  maxLength={VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX}
                  placeholder="How hype is this?"
                  className="w-full text-sm font-bold bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <p className="text-[10px] text-center tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]">
                  {sliderPrompt.length} / {VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX}
                </p>
                <div className="flex items-center justify-center gap-2">
                  {['🔥', '❤️', '🤩', '😂', '👏', '✨'].map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setSliderEmoji(em)}
                      aria-label={`Select ${em} slider emoji`}
                      aria-pressed={sliderEmoji === em}
                      className={cn(
                        'w-11 h-11 rounded-xl text-xl flex items-center justify-center transition-transform cursor-pointer',
                        sliderEmoji === em ? 'bg-white/25 ring-1 ring-white scale-110' : 'bg-white/10 hover:bg-white/20'
                      )}
                    >
                      {em}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'music' && (
              <div className="absolute bottom-28 inset-x-4 z-30 p-3 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl">
                <div className="flex items-center justify-between mb-2 px-1">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Soundtrack</span>
                  <div className="flex items-center gap-2">
                    {selectedMusic && (
                      <button type="button" onClick={() => setSelectedMusic(null)} className="min-h-[44px] px-2 text-xs text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close music picker"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                {musicLoading ? (
                  <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] px-1 py-2">Loading tracks…</p>
                ) : musicError ? (
                  <p className="text-xs text-[var(--arv-error)] px-1 py-2">{musicError}</p>
                ) : musicTracks.length === 0 ? (
                  <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] px-1 py-2">No tracks available yet.</p>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-1">
                    {musicTracks.slice(0, 20).map((track) => {
                      const hasAudioPreview = Boolean(track.previewUrl || track.audioUrl || track.url);
                      const isPlayingThis = previewMusicId === track.id;
                      return (
                        <div key={track.id} className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => { setSelectedMusic(track); setActiveTool(null); }}
                            className={cn(
                              'flex-1 min-w-0 min-h-[44px] flex items-center gap-2 px-2.5 py-2 rounded-xl text-left text-xs transition-colors cursor-pointer',
                              selectedMusic?.id === track.id
                                ? 'text-onmedia font-semibold'
                                : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] hover:bg-white/10'
                            )}
                            style={selectedMusic?.id === track.id ? { background: BRAND_GRADIENT } : undefined}
                          >
                            <Music className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              {track.title || 'Untitled'}
                              {track.artist ? ` — ${track.artist}` : ''}
                            </span>
                          </button>
                          {hasAudioPreview && (
                            <button
                              type="button"
                              onClick={() => toggleMusicPreview(track)}
                              aria-label={isPlayingThis ? `Pause preview of ${track.title}` : `Preview ${track.title}`}
                              className="w-11 h-11 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer"
                            >
                              {isPlayingThis ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTool === 'text' && !isTextMode && !isEventMode && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Caption</span>
                  <div className="flex items-center gap-1">
                    {storyText.trim() && (
                      <button type="button" onClick={() => setStoryText('')} className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close text tool"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Caption text"
                  type="text"
                  value={storyText}
                  onChange={(e) => setStoryText(e.target.value.slice(0, VIBE_LIMITS.TEXT_MAX_LENGTH))}
                  placeholder="Add a caption..."
                  maxLength={VIBE_LIMITS.TEXT_MAX_LENGTH}
                  className="w-full text-sm font-bold bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <p className="text-[10px] text-center tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]">
                  {storyText.length} / {VIBE_LIMITS.TEXT_MAX_LENGTH}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'gif' && (
              <div className="absolute bottom-28 inset-x-4 z-30">
                <GIFPicker
                  onSelect={(url, gif) => { setSelectedGif({ url, title: gif?.title || 'GIF' }); setActiveTool(null); }}
                  onClose={() => setActiveTool(null)}
                />
              </div>
            )}

            {activeTool === 'stickers' && (
              <div className="absolute bottom-28 inset-x-4 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]">Interactive Stickers</span>
                  <button
                    type="button"
                    onClick={() => setActiveTool(null)}
                    aria-label="Close sticker hub"
                    className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    { id: 'poll', label: 'Poll', icon: BarChart2 },
                    { id: 'quiz', label: 'Quiz', icon: Award },
                    { id: 'emoji_slider', label: 'Emoji Slider', icon: SlidersHorizontal },
                    { id: 'question', label: 'Q&A Prompt', icon: HelpCircle },
                    { id: 'mention', label: 'Mention @', icon: AtSign },
                    { id: 'location', label: 'Location', icon: MapPin },
                    { id: 'timer', label: 'Countdown', icon: Timer },
                    { id: 'link', label: 'Link Tag', icon: Link2 },
                    { id: 'gif', label: 'GIF Search', icon: ImageIcon },
                  ].map((item) => {
                    const StickerIcon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveTool(item.id)}
                        className="min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-xs font-semibold text-onmedia transition-colors cursor-pointer"
                      >
                        <StickerIcon className="w-4 h-4 shrink-0 text-[var(--arv-info)]" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {activeTool === 'link' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Link Sticker</span>
                  <div className="flex items-center gap-1">
                    {linkUrl.trim() && (
                      <button type="button" onClick={() => setLinkUrl('')} className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close link editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Link URL"
                  type="url"
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value.slice(0, VIBE_STICKER_LIMITS.LINK_URL_MAX))}
                  placeholder="https://…"
                  maxLength={VIBE_STICKER_LIMITS.LINK_URL_MAX}
                  className="w-full text-sm bg-transparent border-b border-white/20 pb-2 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'location' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Location Sticker</span>
                  <div className="flex items-center gap-1">
                    {storyLocation.trim() && (
                      <button type="button" onClick={() => setStoryLocation('')} className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close location editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Add a location"
                  type="text"
                  value={storyLocation}
                  onChange={(e) => setStoryLocation(e.target.value.slice(0, VIBE_STICKER_LIMITS.LOCATION_MAX))}
                  placeholder="City, venue, or landmark"
                  maxLength={VIBE_STICKER_LIMITS.LOCATION_MAX}
                  className="w-full text-sm bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'mention' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Mention Creator</span>
                  <div className="flex items-center gap-1">
                    {mentionHandle.trim() && (
                      <button type="button" onClick={() => { setMentionHandle(''); setMentionSuggestions([]); }} className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close mention editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Mention username"
                  type="text"
                  value={mentionHandle}
                  onChange={(e) => setMentionHandle(e.target.value.slice(0, VIBE_STICKER_LIMITS.MENTION_HANDLE_MAX))}
                  maxLength={VIBE_STICKER_LIMITS.MENTION_HANDLE_MAX}
                  placeholder="@username"
                  className="w-full text-sm bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <p className="text-[10px] text-center tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]">
                  {mentionHandle.length} / {VIBE_STICKER_LIMITS.MENTION_HANDLE_MAX}
                </p>
                {mentionSearchLoading && (
                  <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] text-center">Searching creators…</p>
                )}
                {mentionSuggestions.length > 0 && (
                  <div className="max-h-36 overflow-y-auto divide-y divide-white/10 rounded-xl bg-white/5 border border-white/10">
                    {mentionSuggestions.map((creator) => {
                      const handle = String(creator.username || '').replace(/^@+/, '');
                      const display = resolveActorName(
                        [creator.displayName, handle],
                        creator.id || creator.uid
                      );
                      return (
                        <button
                          key={creator.id || creator.uid || handle}
                          type="button"
                          onClick={() => {
                            if (handle) setMentionHandle(`@${handle}`);
                            setMentionSuggestions([]);
                            setActiveTool(null);
                          }}
                          className="w-full min-h-[44px] px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-white/10 transition-colors text-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          <span className="font-semibold text-onmedia truncate">{display}</span>
                          {handle && <span className="text-[var(--arv-info)] shrink-0">@{handle}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'question' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Q&amp;A Sticker</span>
                  <div className="flex items-center gap-1">
                    {questionPrompt.trim() && (
                      <button type="button" onClick={() => setQuestionPrompt('')} className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close Q&A editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Ask me a question"
                  type="text"
                  value={questionPrompt}
                  onChange={(e) => setQuestionPrompt(e.target.value.slice(0, VIBE_STICKER_LIMITS.QUESTION_PROMPT_MAX))}
                  maxLength={VIBE_STICKER_LIMITS.QUESTION_PROMPT_MAX}
                  placeholder="Ask me anything…"
                  className="w-full text-sm font-bold bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <p className="text-[10px] text-center tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]">
                  {questionPrompt.length} / {VIBE_STICKER_LIMITS.QUESTION_PROMPT_MAX}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {activeTool === 'timer' && (
              <div className={cn('absolute inset-x-5 z-30 p-4 rounded-2xl bg-black/85 backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-2.5', topOverlayOffset)}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Countdown Sticker</span>
                  <div className="flex items-center gap-1">
                    {storyTimer > 0 && (
                      <button type="button" onClick={() => { setStoryTimer(0); setCountdownTitle(''); }} className="min-h-[44px] px-2.5 text-xs font-semibold text-[var(--arv-error)] hover:text-[var(--arv-error)] cursor-pointer">
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTool(null)}
                      aria-label="Close countdown editor"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <input
                  aria-label="Countdown title"
                  type="text"
                  value={countdownTitle}
                  onChange={(e) => setCountdownTitle(e.target.value.slice(0, VIBE_STICKER_LIMITS.COUNTDOWN_TITLE_MAX))}
                  placeholder="Event / Drop title (optional)"
                  maxLength={VIBE_STICKER_LIMITS.COUNTDOWN_TITLE_MAX}
                  className="w-full text-xs font-semibold bg-transparent border-b border-white/20 pb-2 outline-none text-center"
                />
                <div className="flex items-center justify-center gap-2">
                  <Timer className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]" aria-hidden="true" />
                  <input
                    aria-label="Countdown duration in seconds"
                    type="number"
                    min="0"
                    max="86400"
                    value={storyTimer}
                    onChange={(e) => setStoryTimer(Math.max(0, Math.min(86400, Number(e.target.value) || 0)))}
                    className="w-24 text-sm bg-transparent border-b border-white/20 pb-2 outline-none text-center tabular-nums"
                  />
                  <span className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">seconds</span>
                </div>
                <div className="flex items-center justify-center gap-1.5 flex-wrap">
                  {[
                    { label: '5m', secs: 300 },
                    { label: '1h', secs: 3600 },
                    { label: '12h', secs: 43200 },
                    { label: '24h', secs: 86400 },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setStoryTimer(p.secs)}
                      className="min-h-[44px] min-w-[44px] px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-onmedia cursor-pointer"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="w-full min-h-[44px] rounded-xl text-xs font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Done
                </button>
              </div>
            )}

            {selectedGif && !['adjust', 'overlays', 'freehand', 'poll', 'quiz', 'emoji_slider', 'stickers', 'text', 'link', 'location', 'mention', 'question', 'timer'].includes(activeTool) && (
              <div className={cn('absolute right-4 z-10 w-24 rounded-2xl overflow-hidden border border-white/40 bg-black/60', topOverlayOffset)}>
                <LazyImage src={selectedGif.url} alt={selectedGif.title} className="w-full h-auto" />
                <button
                  type="button"
                  onClick={() => setSelectedGif(null)}
                  className="w-full min-h-[44px] py-1 bg-black/75 text-onmedia text-[11px] font-bold cursor-pointer"
                >
                  Remove
                </button>
              </div>
            )}

            {isRecording && (
              <div className="absolute top-16 left-4 z-20 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--arv-error)] text-onmedia text-xs font-bold shadow-lg">
                <span className="w-2.5 h-2.5 rounded-full bg-white" />
                <span className="tabular-nums">00:{recordSeconds.toString().padStart(2, '0')}</span>
              </div>
            )}
          </div>

          {/* Top Studio Bar */}
          <div className="relative z-20 pt-[max(0.875rem,env(safe-area-inset-top))] px-3.5 flex items-center justify-between">
            <button
              type="button"
              onClick={() => navigate(-1)}
              aria-label="Close Vibes studio"
              className="w-11 h-11 rounded-full bg-black/55 backdrop-blur border border-white/15 flex items-center justify-center hover:bg-black/75 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <X className="w-5 h-5 text-onmedia" />
            </button>

            <div className="flex items-center gap-1.5">
              {queueStatus.pending > 0 && (
                <button
                  type="button"
                  disabled={retryingQueue || (typeof navigator !== 'undefined' && navigator.onLine === false)}
                  onClick={async () => {
                    if (!user?.uid || retryingQueue) return;
                    setRetryingQueue(true);
                    try {
                      await getStoryService().retryPendingUploads?.(user.uid);
                      const next = (await getStoryService().getQueueStatus?.(user.uid).catch(() => null)) || { pending: 0, failed: 0 };
                      setQueueStatus(next);
                    } finally {
                      setRetryingQueue(false);
                    }
                  }}
                  aria-label="Retry queued Vibes"
                  className="h-11 px-3 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] backdrop-blur border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] flex items-center justify-center gap-1.5 text-xs font-bold text-[var(--arv-warning)] cursor-pointer disabled:opacity-50 tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <RefreshCw className={cn('w-3.5 h-3.5', retryingQueue && 'animate-spin')} aria-hidden="true" />
                  <span>{queueStatus.pending} queued</span>
                </button>
              )}
              {(canPublish || textOverlays.length > 0 || drawingPaths.length > 0 || Boolean(selectedMusic || pollQuestion.trim() || quizQuestion.trim() || questionPrompt.trim())) && (
                <button
                  type="button"
                  onClick={() => handleSaveDraft()}
                  aria-label="Save draft locally"
                  className="w-11 h-11 rounded-full bg-black/55 backdrop-blur border border-white/15 flex items-center justify-center hover:bg-black/75 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Save className="w-4 h-4 text-onmedia" />
                </button>
              )}

              {savedDrafts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraftsDrawerOpen(true)}
                  aria-label="Open saved drafts"
                  className="lg:hidden h-11 px-3 rounded-full bg-black/55 backdrop-blur border border-white/15 flex items-center justify-center gap-1 text-xs font-bold text-onmedia cursor-pointer tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{savedDrafts.length}</span>
                </button>
              )}

              {!capturedPreview && !isTextMode && !isEventMode && activeMode !== 'AUDIO' && (
                <>
                  <button
                    type="button"
                    onClick={handleToggleFlash}
                    aria-label={`Flash mode: ${flashMode}`}
                    className="w-11 h-11 rounded-full bg-black/55 backdrop-blur border border-white/15 flex items-center justify-center hover:bg-black/75 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Zap className={cn('w-4 h-4', flashMode === 'on' ? 'text-[var(--arv-warning)]' : 'text-onmedia')} />
                  </button>

                  <button
                    type="button"
                    onClick={handleFlipCamera}
                    aria-label="Switch camera"
                    className="w-11 h-11 rounded-full bg-black/55 backdrop-blur border border-white/15 flex items-center justify-center hover:bg-black/75 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <RefreshCw className="w-4 h-4 text-onmedia" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setToolsExpanded((prev) => !prev)}
                aria-label="Toggle studio tools"
                aria-expanded={toolsExpanded}
                className={cn(
                  'w-11 h-11 rounded-full backdrop-blur border flex items-center justify-center transition-colors cursor-pointer lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  toolsExpanded
                    ? 'bg-white text-onaccent border-white'
                    : 'bg-black/55 border-white/15 text-onmedia hover:bg-black/75'
                )}
              >
                <Sliders className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Mobile Creative Tools Strip */}
          {toolsExpanded && (
            <div className="relative z-20 px-3 lg:hidden">
              <div className="bg-black/60 border border-white/15 rounded-2xl p-1.5 backdrop-blur">
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {renderCreativeToolButtons('mobile')}
                </div>
              </div>
            </div>
          )}

          {/* Bottom Controls */}
          <div className="relative z-20 pb-[max(1rem,env(safe-area-inset-bottom))] px-3.5 space-y-2.5">
            {/* Compact Scrollable Sticker Tray (keeps center canvas uncluttered) */}
            {hasActiveStickers && !['adjust', 'overlays', 'freehand', 'poll', 'quiz', 'emoji_slider', 'stickers', 'text', 'link', 'location', 'mention', 'question', 'timer'].includes(activeTool) && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {selectedMusic && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => { setActiveTool('music'); if (musicTracks.length === 0) loadMusicTracks(); }} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <Music className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">{selectedMusic.title}</span>
                    </button>
                    <button type="button" onClick={() => setSelectedMusic(null)} aria-label="Remove soundtrack" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {storyLocation.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('location')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">{storyLocation.trim()}</span>
                    </button>
                    <button type="button" onClick={() => setStoryLocation('')} aria-label="Remove location sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {mentionHandle.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('mention')} className="min-h-[44px] inline-flex items-center pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <span>@{mentionHandle.trim().replace(/^@/, '')}</span>
                    </button>
                    <button type="button" onClick={() => setMentionHandle('')} aria-label="Remove mention sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {pollQuestion.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('poll')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <BarChart2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">{pollQuestion.trim()}</span>
                    </button>
                    <button type="button" onClick={() => { setPollQuestion(''); setPollOption1('Yes'); setPollOption2('No'); }} aria-label="Remove poll sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {quizQuestion.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('quiz')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <Award className="w-3.5 h-3.5 text-[var(--arv-warning)]" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">{quizQuestion.trim()}</span>
                    </button>
                    <button type="button" onClick={() => { setQuizQuestion(''); setQuizOptions(['', '']); setQuizCorrectOption(0); }} aria-label="Remove quiz sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {sliderPrompt.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('emoji_slider')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <span>{sliderEmoji || '🔥'}</span>
                      <span className="truncate max-w-[120px]">{sliderPrompt.trim()}</span>
                    </button>
                    <button type="button" onClick={() => setSliderPrompt('')} aria-label="Remove emoji slider sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {questionPrompt.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('question')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">{questionPrompt.trim()}</span>
                    </button>
                    <button type="button" onClick={() => setQuestionPrompt('')} aria-label="Remove Q&A sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {storyTimer > 0 && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5 tabular-nums">
                    <button type="button" onClick={() => setActiveTool('timer')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <Timer className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">
                        {countdownTitle.trim() ? `${countdownTitle.trim()} • ${storyTimer}s` : `${storyTimer}s`}
                      </span>
                    </button>
                    <button type="button" onClick={() => { setStoryTimer(0); setCountdownTitle(''); }} aria-label="Remove countdown sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {linkUrl.trim() && (
                  <div className="inline-flex items-center shrink-0 rounded-xl bg-black/65 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia pl-2.5 pr-0.5">
                    <button type="button" onClick={() => setActiveTool('link')} className="min-h-[44px] inline-flex items-center gap-1.5 pr-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="truncate max-w-[120px]">{linkUrl.trim()}</span>
                    </button>
                    <button type="button" onClick={() => setLinkUrl('')} aria-label="Remove link sticker" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Rich Text / Audio / Event Theme Controls */}
            {(isTextMode || isEventMode || mediaType === 'audio') && (
              <div className="space-y-2 bg-black/45 backdrop-blur p-2.5 rounded-2xl border border-white/10">
                <div className="flex items-center justify-center gap-1.5 flex-wrap">
                  {VIBE_TEXT_BACKGROUNDS.map((g) => (
                    <button
                      type="button"
                      key={g.id}
                      aria-label={`Select ${g.label} background`}
                      aria-pressed={backgroundGradient === g.background}
                      onClick={() => {
                        setBackgroundGradient(g.background);
                        setTextColor(g.textColor);
                      }}
                      className={cn(
                        'w-11 h-11 rounded-full border-2 transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        backgroundGradient === g.background ? 'border-white scale-105' : 'border-white/30'
                      )}
                      style={{ background: g.background }}
                    />
                  ))}
                </div>
                {isTextMode && (
                  <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                    <div className="flex items-center gap-1">
                      {VIBE_FONT_OPTIONS.map((f) => (
                        <button
                          type="button"
                          key={f.id}
                          aria-pressed={textFont === f.id}
                          onClick={() => setTextFont(f.id)}
                          className={cn(
                            'min-h-[44px] px-2.5 py-1 rounded-xl text-[10px] font-bold border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                            textFont === f.id ? 'border-white bg-white/20 text-onmedia' : 'border-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]'
                          )}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1">
                      {[
                        { id: 'left', icon: AlignLeft },
                        { id: 'center', icon: AlignCenter },
                        { id: 'right', icon: AlignRight },
                      ].map((al) => {
                        const Icon = al.icon;
                        return (
                          <button
                            type="button"
                            key={al.id}
                            aria-label={`Align text ${al.id}`}
                            aria-pressed={textAlign === al.id}
                            onClick={() => setTextAlign(al.id)}
                            className={cn(
                              'w-11 h-11 rounded-xl flex items-center justify-center border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                              textAlign === al.id ? 'border-white bg-white/20 text-onmedia' : 'border-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]'
                            )}
                          >
                            <Icon className="w-4 h-4" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Zoom Selector for Live Camera */}
            {cameraActive && !capturedPreview && !isTextMode && !isAudioMode && !isEventMode && (
              <div className="flex items-center justify-center gap-2">
                {['0.5', '1x', '2'].map((z) => (
                  <button
                    type="button"
                    key={z}
                    aria-pressed={zoomLevel === z}
                    onClick={() => setZoomLevel(z)}
                    className={cn(
                      'min-w-[44px] min-h-[44px] rounded-full text-[11px] font-bold transition-all flex items-center justify-center backdrop-blur cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      zoomLevel === z
                        ? 'bg-white text-onaccent scale-105 shadow-lg'
                        : 'bg-black/50 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] hover:bg-black/70 border border-white/15'
                    )}
                  >
                    {z}
                  </button>
                ))}
              </div>
            )}

            {/* Shutter / Gallery Row */}
            <div className="flex items-center justify-between px-2">
              {!isTextMode && !isEventMode ? (
                <button
                  type="button"
                  onClick={openMediaPicker}
                  aria-label="Open media gallery"
                  className="flex flex-col items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-2xl"
                >
                  <div className="w-11 h-11 rounded-2xl border border-white/25 bg-black/55 backdrop-blur flex items-center justify-center hover:border-white/50 transition-colors">
                    <ImageIcon className="w-5 h-5 text-onmedia" aria-hidden="true" />
                  </div>
                  <span className="text-[10px] font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">
                    {isEventMode ? 'Cover' : capturedPreview ? 'Replace' : 'Gallery'}
                  </span>
                </button>
              ) : (
                <div className="w-11" aria-hidden="true" />
              )}
              <input
                ref={fileInputRef}
                aria-label="Choose vibe media file"
                type="file"
                accept={mediaPickerAccept}
                onChange={handleFilePicked}
                className="hidden"
              />

              {!isTextMode && !isEventMode && (
                <button
                  type="button"
                  onClick={handleShutterClick}
                  onPointerDown={handleShutterHoldStart}
                  onPointerUp={handleShutterHoldEnd}
                  onPointerCancel={handleShutterHoldEnd}
                  aria-label={
                    capturedPreview
                      ? 'Discard capture and retake'
                      : isAudioMode
                        ? isRecording
                          ? 'Stop audio recording'
                          : 'Start audio recording'
                        : !cameraActive
                          ? 'Enable camera'
                          : isRecording
                            ? 'Stop video recording'
                            : activeMode === 'VIDEO'
                              ? 'Start video recording'
                              : 'Capture Vibe'
                  }
                  className="relative w-16 h-16 rounded-full p-1.5 shadow-xl active:scale-95 transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: isRecording ? 'var(--arv-error)' : BRAND_GRADIENT }}
                >
                  <div className="w-full h-full rounded-full bg-white flex items-center justify-center">
                    {capturedPreview ? (
                      <RotateCcw className="w-6 h-6 text-arv-ink" aria-hidden="true" />
                    ) : isAudioMode ? (
                      isRecording ? (
                        <Square className="w-5 h-5 text-[var(--arv-error)] fill-[var(--arv-error)]" aria-hidden="true" />
                      ) : (
                        <Mic className="w-6 h-6 text-[var(--arv-error)]" aria-hidden="true" />
                      )
                    ) : !cameraActive ? (
                      <Camera className="w-6 h-6 text-arv-ink" aria-hidden="true" />
                    ) : isRecording ? (
                      <Square className="w-5 h-5 text-[var(--arv-error)] fill-[var(--arv-error)]" aria-hidden="true" />
                    ) : activeMode === 'VIDEO' ? (
                      <Video className="w-6 h-6 text-[var(--arv-error)]" aria-hidden="true" />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-arv-surface-inset border border-arv-line" />
                    )}
                  </div>
                </button>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAudienceModalTab('interactions');
                    setAudienceModalOpen(true);
                  }}
                  aria-label="Vibe interaction permissions"
                  className="lg:hidden flex flex-col items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-2xl"
                >
                  <div className="w-11 h-11 rounded-2xl bg-black/55 backdrop-blur border border-white/25 flex items-center justify-center hover:border-white/50 transition-colors">
                    <SlidersHorizontal className="w-4 h-4 text-onmedia" aria-hidden="true" />
                  </div>
                  <span className="text-[10px] font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)]">Rules</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAudienceModalTab('audience');
                    setAudienceModalOpen(true);
                  }}
                  aria-label="Choose Vibe audience"
                  className="flex flex-col items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-2xl"
                >
                  <div className="w-11 h-11 rounded-2xl bg-black/55 backdrop-blur border border-white/25 flex items-center justify-center hover:border-white/50 transition-colors">
                    <Shield className="w-5 h-5 text-onmedia" aria-hidden="true" />
                  </div>
                  <span className="text-[10px] font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] truncate max-w-[68px]">
                    {audienceMeta.shortLabel}
                  </span>
                </button>
              </div>
            </div>

            {/* Capture Mode Selector (mobile/tablet — desktop uses the Modes rail) */}
            <div className="flex lg:hidden items-center justify-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
              {CAPTURE_MODES.map((mode) => {
                const isActive = activeMode === mode;
                return (
                  <button
                    type="button"
                    key={mode}
                    aria-pressed={isActive}
                    onClick={() => handleSelectCaptureMode(mode)}
                    className={cn(
                      'min-h-[44px] px-3.5 py-2 rounded-xl text-[11px] font-bold tracking-wider uppercase transition-all whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      isActive ? 'text-onmedia shadow-md' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] hover:text-onmedia'
                    )}
                    style={isActive ? { background: BRAND_GRADIENT } : undefined}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>

            {/* Preview + Publish Bar */}
            {canPublish && (
              <div className="pt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewOpen(true)}
                  aria-label="Preview Vibe"
                  className="min-h-[46px] px-4 rounded-2xl bg-white/15 hover:bg-white/25 border border-white/20 text-onmedia font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Eye className="w-4 h-4" aria-hidden="true" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={handlePublishStory}
                  className="flex-1 min-h-[46px] py-3 rounded-2xl text-onmedia font-bold text-sm shadow-xl flex items-center justify-center gap-2 active:scale-[0.98] transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Publish Vibe</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Desktop Guide, Audience Summary & Presets */}
        <div className="hidden lg:flex flex-col justify-between h-[780px] w-80 py-2">
          <div className="space-y-5">
            <div>
              <span className={cn('text-[11px] font-bold uppercase tracking-widest block mb-2.5', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary')}>
                Modes
              </span>
              <div className="space-y-1.5">
                {CAPTURE_MODES.map((mode) => {
                  const active = activeMode === mode;
                  return (
                    <button
                      type="button"
                      key={mode}
                      aria-pressed={active}
                      onClick={() => handleSelectCaptureMode(mode)}
                      className={cn(
                        'w-full min-h-[44px] text-left px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-between cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        active
                          ? isDark
                            ? 'bg-white/15 text-onmedia border-white/30'
                            : 'bg-[var(--arv-bg-dark)] text-onmedia border-arv-line-strong'
                          : isDark
                            ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] border-transparent hover:bg-white/5 hover:text-onmedia'
                            : 'text-arv-ink border-arv-line bg-white hover:bg-[var(--arv-surface-hover)]'
                      )}
                    >
                      <span>{mode}</span>
                      {active && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Audience Selector Card */}
            <div className={cn(
              'p-4 rounded-2xl border space-y-2.5',
              isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-arv-line shadow-sm'
            )}>
              <div className="flex items-center justify-between">
                <span className={cn('text-[11px] font-bold uppercase tracking-wider', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary')}>
                  Audience Privacy
                </span>
                <button
                  type="button"
                  onClick={() => setAudienceModalOpen(true)}
                  className={cn(
                    'min-h-[44px] px-2.5 -my-2 rounded-xl inline-flex items-center text-xs font-bold hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]'
                  )}
                >
                  Change
                </button>
              </div>
              <div className="flex items-center gap-2">
                <Shield className={cn('w-4 h-4 shrink-0', isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]')} aria-hidden="true" />
                <span className="text-sm font-bold">{audienceMeta.label}</span>
              </div>
              <p className={cn('text-xs leading-relaxed', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]' : 'text-arv-ink-secondary')}>
                {audienceMeta.description}
                {audience === VIBE_AUDIENCES.SELECTED && ` (${selectedUsers.length} selected)`}
              </p>
            </div>

            <div className={cn(
              'p-4 rounded-2xl border space-y-2.5',
              isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-arv-line shadow-sm'
            )}>
              <span className={cn('text-[11px] font-bold uppercase tracking-wider block', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary')}>
                Interaction Controls
              </span>
              {interactionControls.map((control) => (
                <label key={control.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className={isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]' : 'text-arv-ink-secondary'}>{control.label}</span>
                  <select
                    aria-label={`Who can ${control.label.toLowerCase()}`}
                    value={control.value}
                    onChange={(event) => control.onChange(event.target.value)}
                    className={cn(
                      'min-h-[44px] rounded-lg border px-2.5 text-xs font-semibold outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      isDark
                        ? 'bg-arv-surface-inset border-white/15 text-onmedia'
                        : 'bg-white border-arv-line text-arv-ink'
                    )}
                  >
                    {VIBE_POLICY_SCOPE_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>{option.shortLabel}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          <div className={cn(
            'p-4 rounded-2xl border space-y-3',
            isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-arv-line shadow-sm'
          )}>
            <span className={cn('text-xs font-bold block', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink')}>
              Text Card Themes
            </span>
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
              {VIBE_TEXT_BACKGROUNDS.map((d) => (
                <button
                  type="button"
                  key={d.id}
                  aria-pressed={backgroundGradient === d.background}
                  onClick={() => {
                    setBackgroundGradient(d.background);
                    setTextColor(d.textColor);
                    if (activeMode !== 'TEXT' && !mediaFile) setActiveMode('TEXT');
                  }}
                  aria-label={`Apply ${d.label} gradient`}
                  className={cn(
                    'w-11 h-11 rounded-xl border-2 transition-all flex-shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    backgroundGradient === d.background ? 'border-white scale-105 ring-2 ring-arvdoul-purple' : 'border-white/25 hover:border-white/60'
                  )}
                  style={{ background: d.background }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Audience & Close Circle Picker Modal */}
      <VibeAudienceModal
        open={audienceModalOpen}
        isDark={isDark}
        userId={user?.uid}
        audience={audience}
        selectedUsers={selectedUsers}
        onSelectAudience={setAudience}
        onChangeSelectedUsers={setSelectedUsers}
        interactionControls={interactionControls}
        policyOptions={VIBE_POLICY_SCOPE_OPTIONS}
        initialTab={audienceModalTab}
        onClose={() => setAudienceModalOpen(false)}
      />

      {/* Inline Preview Modal using shared VibeRenderer */}
      <VibePreviewModal
        open={previewOpen}
        previewVibe={previewVibeObject}
        audience={audience}
        selectedCount={selectedUsers.length}
        onClose={() => setPreviewOpen(false)}
        onPublish={handlePublishStory}
      />

      {/* Upload Lifecycle / Progress / Cancel / Retry Overlay */}
      <VibePublishOverlay
        state={uploadState}
        progress={uploadProgress}
        error={uploadError}
        isDark={isDark}
        onCancel={handleCancelUpload}
        onMinimize={handleMinimizeUpload}
        onRetry={handlePublishStory}
        onSaveDraft={async () => {
          await handleSaveDraft();
          setUploadState(VIBE_UPLOAD_STATES.IDLE);
        }}
        onDismiss={() => setUploadState(VIBE_UPLOAD_STATES.IDLE)}
      />

      {/* Saved Drafts Drawer Modal */}
      {draftsDrawerOpen && (
        <div
          className="fixed inset-0 z-50 arv-media-overlay flex items-center justify-center p-4"
          onClick={closeDraftsDrawer}
          ref={draftsDialog.dialogRef}
          onKeyDown={draftsDialog.handleKeyDown}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Saved Vibe drafts"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'w-full max-w-md rounded-3xl p-5 border shadow-2xl space-y-3',
              isDark ? 'bg-arv-surface-inset border-white/10 text-onmedia' : 'bg-white border-arv-line text-arv-ink'
            )}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">
                Saved Vibe Drafts ({visibleSavedDrafts.length === savedDrafts.length ? savedDrafts.length : `${visibleSavedDrafts.length}/${savedDrafts.length}`})
              </h3>
              <button
                type="button"
                onClick={closeDraftsDrawer}
                aria-label="Close drafts"
                className={cn(
                  'w-11 h-11 rounded-full flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'hover:bg-white/10 text-onmedia' : 'hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
                <input
                  type="search"
                  value={draftQuery}
                  onChange={(e) => setDraftQuery(e.target.value)}
                  aria-label="Search saved Vibe drafts"
                  placeholder="Search drafts…"
                  className={cn(
                    'w-full min-h-[44px] pl-9 pr-3 rounded-xl border text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'bg-white/5 border-white/15 text-onmedia placeholder:text-arv-ink-muted' : 'bg-white border-arv-line text-arv-ink'
                  )}
                />
              </div>
              <select
                value={draftSort}
                onChange={(e) => setDraftSort(e.target.value)}
                aria-label="Sort saved Vibe drafts"
                className={cn(
                  'min-h-[44px] px-3 rounded-xl border text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'bg-white/5 border-white/15 text-onmedia' : 'bg-white border-arv-line text-arv-ink'
                )}
              >
                <option value="recent">Newest first</option>
                <option value="oldest">Oldest first</option>
              </select>
              {draftQuery.trim() && (
                <button
                  type="button"
                  onClick={() => setDraftQuery('')}
                  className={cn(
                    'min-h-[44px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'bg-white/5 border-white/15 text-onmedia' : 'bg-white border-arv-line text-arv-ink'
                  )}
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  Clear
                </button>
              )}
            </div>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {visibleSavedDrafts.length === 0 && (
                <p className="text-xs text-center py-4 text-arv-ink-muted" role="status">
                  No drafts match your search.
                </p>
              )}
              {visibleSavedDrafts.map((d) => (
                <div
                  key={d.id}
                  className={cn(
                    'flex items-center justify-between gap-2 p-3 rounded-2xl border',
                    isDark ? 'bg-white/5 border-white/10' : 'bg-arv-canvas-elevated border-arv-line'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => handleResumeDraft(d)}
                    className="flex-1 min-h-[44px] text-left min-w-0 cursor-pointer rounded-xl px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <p className="text-xs font-bold capitalize">
                      {d.type} Vibe • {getAudienceMeta(d.visibility).shortLabel}
                    </p>
                    <p className={cn('text-[11px] truncate', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                      {d.content || d.mediaName || 'Saved local draft'}
                    </p>
                    <p className={cn('text-[10px] tabular-nums', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                      {d.updatedAt ? new Date(d.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Saved on this device'}
                    </p>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDuplicateDraft(d)}
                      aria-label="Duplicate draft"
                      className="w-11 h-11 rounded-xl hover:bg-white/10 text-arv-ink-muted hover:text-arv-ink flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                    {pendingDeleteDraftId === d.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDeleteDraft(d.id)}
                          className="min-h-[44px] px-2.5 rounded-xl bg-[var(--arv-error)] text-onmedia text-[11px] font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteDraftId(null)}
                          className="min-h-[44px] px-2 rounded-xl text-[11px] font-semibold text-arv-ink-muted hover:text-arv-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPendingDeleteDraftId(d.id)}
                        aria-label="Delete draft"
                        className="w-11 h-11 rounded-xl hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] text-[var(--arv-error)] hover:text-[var(--arv-error)] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
