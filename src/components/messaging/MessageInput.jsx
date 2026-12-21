// src/components/messaging/MessageInput.jsx

import { logger as __log } from '../../utils/Logger.js';
import React, { useState, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAuth } from '../../context/AuthContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import { settingsService } from '../../services/settingsService.js';
import {
  Send,
  Paperclip,
  Mic,
  Square,
  Smile,
  Image as ImageIcon,
  Video,
  File,
  MapPin,
  User,
  X,
  Loader2,
  EyeOff,
  Gift,
  Edit3,
  RotateCcw,
  AlertCircle,
  BarChart3,
  Clock,
  Pause,
  Play,
  Plus,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
const EmojiPicker = lazy(() => import('emoji-picker-react'));
import GIFPicker from '../Shared/GIFPicker';
import { LazyImage } from '../../components/Shared/LazyImage';
import {
  MESSAGING_PART1_LIMITS,
  validateAttachmentFile,
  saveScopedDraft,
  loadScopedDraft,
  clearScopedDraft,
} from '../../config/messagingContracts.js';
import { isSupportedImageFile, normalizeImageFile } from '../../utils/imageUploadUtils.js';

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const DEFAULT_RECENT_EMOJIS = ['❤️', '😂', '🔥', '👍', '🙌', '🎉', '✨', '💜'];

function getRecentEmojiStorageKey(uid) {
  return `arvdoul:chat:recent_emojis:${uid || 'anon'}`;
}

function readRecentEmojis(uid) {
  if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_RECENT_EMOJIS;
  try {
    const raw = window.localStorage.getItem(getRecentEmojiStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((e) => typeof e === 'string' && e.length > 0).slice(0, 8);
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_RECENT_EMOJIS;
}

function recordRecentEmoji(uid, emoji) {
  if (!emoji) return DEFAULT_RECENT_EMOJIS;
  const current = readRecentEmojis(uid).filter((item) => item !== emoji);
  const next = [emoji, ...current].slice(0, 8);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(getRecentEmojiStorageKey(uid), JSON.stringify(next));
    }
  } catch {
    /* ignore */
  }
  return next;
}

const PREVIEW_WAVEFORM_BARS = [34, 58, 42, 78, 64, 92, 48, 70, 84, 52, 66, 90, 44, 72, 60, 86, 50, 74, 46, 68, 82, 54, 62, 38];

const MessageInput = React.memo(
  ({
    conversationId = null,
    replyTo = null,
    editingMessage = null,
    onCancelEdit = null,
    uploadProgress = null,
    onCancelUpload = null,
    droppedFiles = null,
    onClearDroppedFiles = null,
    onSendMessage,
    onScheduleMessage = null,
    onSendMedia,
    onTyping,
    onOpenGift,
    mentionCandidates = [],
    recentMessages = [],
    keyboardOpen = false,
    theme,
    hasCustomBackdrop = false,
    disabled = false,
    placeholder = 'Message...',
    maxHeight = '120px',
  }) => {
    const [text, setText] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [showEmoji, setShowEmoji] = useState(false);
    const [showGIFPicker, setShowGIFPicker] = useState(false);
    const [showAttachments, setShowAttachments] = useState(false);
    const [showPollModal, setShowPollModal] = useState(false);
    const [pollQuestion, setPollQuestion] = useState('');
    const [pollOptions, setPollOptions] = useState(['', '']);
    const [pollAllowMultiple, setPollAllowMultiple] = useState(false);
    const [pollAnonymous, setPollAnonymous] = useState(false);
    const [showScheduleModal, setShowScheduleModal] = useState(false);
    const [scheduleAtValue, setScheduleAtValue] = useState('');
    const [isRecording, setIsRecording] = useState(false);
    const [isRecordingPaused, setIsRecordingPaused] = useState(false);
    const [recordingDuration, setRecordingDuration] = useState(0);
    const [voiceLevels, setVoiceLevels] = useState(() => new Array(16).fill(18));
    const [recordedVoice, setRecordedVoice] = useState(null); // { blob, file, previewUrl, duration }
    const [isPlayingPreview, setIsPlayingPreview] = useState(false);
    const [previewProgress, setPreviewProgress] = useState(0);
    const [previewElapsed, setPreviewElapsed] = useState(0);
    const [micError, setMicError] = useState(null);
    const [attachedFiles, setAttachedFiles] = useState([]);
    const [previewUrls, setPreviewUrls] = useState([]);
    const [viewOnce, setViewOnce] = useState(false);
    const { user: currentUser } = useAuth();
    const uid = currentUser?.uid || null;
    const { tier, blurEnabled } = useAdaptiveMaterial();
    const aiStudioEnabled = useFeatureFlag('ai.studio');
    const [showAiBar, setShowAiBar] = useState(false);
    const [aiAssistBusy, setAiAssistBusy] = useState(false);
    const [aiSuggestedReplies, setAiSuggestedReplies] = useState([]);
    const [keepEmojiOpen, setKeepEmojiOpen] = useState(true);
    const [recentEmojis, setRecentEmojis] = useState(() => readRecentEmojis(uid));
    const isTouchDevice = useMemo(() => {
      if (typeof window === 'undefined') return false;
      const coarse = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
      const noHover = Boolean(window.matchMedia?.('(hover: none)')?.matches);
      const touchPoints = typeof navigator !== 'undefined' && Number(navigator.maxTouchPoints) > 0;
      const mobileUa = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
      return (coarse && noHover) || (coarse && touchPoints) || mobileUa;
    }, []);
    const [enterToSend, setEnterToSend] = useState(() => {
      try {
        return settingsService.getCachedSettings(uid)?.messaging?.enterToSend !== false;
      } catch {
        return true;
      }
    });

    useEffect(() => {
      const syncEnterToSend = () => {
        try {
          setEnterToSend(settingsService.getCachedSettings(uid)?.messaging?.enterToSend !== false);
        } catch { /* noop */ }
      };
      syncEnterToSend();
      if (typeof window === 'undefined') return undefined;
      const handleSettingsUpdated = (evt) => {
        const nextValue = evt?.detail?.settings?.messaging?.enterToSend;
        if (typeof nextValue === 'boolean') {
          setEnterToSend(nextValue);
        } else {
          syncEnterToSend();
        }
      };
      window.addEventListener('arvdoul:settings_updated', handleSettingsUpdated);
      return () => window.removeEventListener('arvdoul:settings_updated', handleSettingsUpdated);
    }, [uid]);

    const textInputRef = useRef(null);
    const fileInputRef = useRef(null);
    const mediaInputRef = useRef(null);
    const recordingTimerRef = useRef(null);
    const waveformTimerRef = useRef(null);
    const audioAnalyserCtxRef = useRef(null);
    const recordingPausedRef = useRef(false);
    const recordingDurationRef = useRef(0);
    const mediaRecorderRef = useRef(null);
    const activeStreamRef = useRef(null);
    const audioChunksRef = useRef([]);
    const typingTimeoutRef = useRef(null);
    const recordedVoiceUrlRef = useRef(null);
    const previewAudioRef = useRef(null);

    const isDark = theme === 'dark';

    useEffect(() => {
      setRecentEmojis(readRecentEmojis(uid));
    }, [uid]);

    useEffect(() => {
      if (!showEmoji) return undefined;
      const onKeyDown = (evt) => {
        if (evt.key === 'Escape') {
          setShowEmoji(false);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [showEmoji]);

    const insertEmojiAtCursor = (emoji) => {
      if (!emoji) return;
      const inputEl = textInputRef.current;
      const start = typeof inputEl?.selectionStart === 'number' ? inputEl.selectionStart : text.length;
      const end = typeof inputEl?.selectionEnd === 'number' ? inputEl.selectionEnd : text.length;
      const nextRaw = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
      const next = nextRaw.slice(0, MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH);
      setText(next);
      setRecentEmojis(recordRecentEmoji(uid, emoji));
      if (!editingMessage && uid && conversationId) {
        saveScopedDraft(uid, conversationId, { text: next, replyTo });
      }
      if (!keepEmojiOpen) {
        setShowEmoji(false);
      }
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          try {
            const el = textInputRef.current;
            if (!el) return;
            const caretPos = Math.min(next.length, start + emoji.length);
            if (!isTouchDevice) el.focus();
            el.setSelectionRange?.(caretPos, caretPos);
          } catch {
            /* noop */
          }
        });
      }
    };

    const clearRecordedVoice = () => {
      if (previewAudioRef.current) {
        try {
          previewAudioRef.current.pause();
          previewAudioRef.current.currentTime = 0;
        } catch { /* noop */ }
      }
      setIsPlayingPreview(false);
      setPreviewProgress(0);
      setPreviewElapsed(0);
      if (recordedVoiceUrlRef.current) {
        URL.revokeObjectURL(recordedVoiceUrlRef.current);
        recordedVoiceUrlRef.current = null;
      }
      setRecordedVoice(null);
    };

    const handleTogglePreviewPlayback = () => {
      const el = previewAudioRef.current;
      if (!el) return;
      if (isPlayingPreview) {
        el.pause();
        setIsPlayingPreview(false);
      } else {
        el.play()
          .then(() => setIsPlayingPreview(true))
          .catch(() => setIsPlayingPreview(false));
      }
    };

    // Hydrate UID-scoped draft when switching conversations or accounts
    useEffect(() => {
      setAttachedFiles([]);
      setViewOnce(false);
      setShowAttachments(false);
      setShowEmoji(false);
      setShowGIFPicker(false);
      setMicError(null);
      clearRecordedVoice();

      if (editingMessage) return;
      if (uid && conversationId) {
        const draft = loadScopedDraft(uid, conversationId);
        setText(draft?.text || '');
      } else {
        setText('');
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [conversationId, uid]);

    // Sync inline edit mode
    useEffect(() => {
      if (editingMessage) {
        setText(editingMessage.content || '');
        setAttachedFiles([]);
        setViewOnce(false);
        clearRecordedVoice();
        setTimeout(() => textInputRef.current?.focus(), 20);
      } else if (uid && conversationId) {
        const draft = loadScopedDraft(uid, conversationId);
        setText(draft?.text || '');
      } else {
        setText('');
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editingMessage?.id]);

    useEffect(() => {
      const urls = attachedFiles.map((file) =>
        file.type?.startsWith('image/') || file.type?.startsWith('video/')
          ? URL.createObjectURL(file)
          : null
      );
      setPreviewUrls(urls);
      return () => {
        urls.forEach((u) => {
          if (u) URL.revokeObjectURL(u);
        });
      };
    }, [attachedFiles]);

    useEffect(() => {
      const el = textInputRef.current;
      if (!el) return;
      if (!text) {
        el.style.height = 'auto';
        return;
      }
      el.style.height = 'auto';
      const maxPx = Number.parseInt(maxHeight, 10) || 120;
      el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
    }, [text, maxHeight]);

    useEffect(
      () => () => {
        clearTimeout(typingTimeoutRef.current);
        clearInterval(recordingTimerRef.current);
        clearInterval(waveformTimerRef.current);
        if (audioAnalyserCtxRef.current) {
          try { audioAnalyserCtxRef.current.close(); } catch { /* noop */ }
          audioAnalyserCtxRef.current = null;
        }
        if (mediaRecorderRef.current) {
          try {
            mediaRecorderRef.current.onstop = null;
            if (mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop();
            }
          } catch {
            /* noop */
          }
        }
        if (activeStreamRef.current) {
          activeStreamRef.current.getTracks().forEach((t) => t.stop());
          activeStreamRef.current = null;
        }
        if (recordedVoiceUrlRef.current) {
          URL.revokeObjectURL(recordedVoiceUrlRef.current);
          recordedVoiceUrlRef.current = null;
        }
      },
      []
    );

    const handleTypingChange = (value) => {
      const clamped = value.slice(0, MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH);
      setText(clamped);
      if (!editingMessage && uid && conversationId) {
        saveScopedDraft(uid, conversationId, { text: clamped, replyTo });
      }
      onTyping?.(true);
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        onTyping?.(false);
      }, 3000);
    };

    const handleSendMessage = async () => {
      if (editingMessage) {
        const trimmed = text.trim();
        if (!trimmed || isSending || disabled) return;
        try {
          setIsSending(true);
          const editRes = await onSendMessage?.({
            type: 'edit_commit',
            messageId: editingMessage.id,
            content: trimmed,
          });
          if (editRes?.failed) return;
          setText('');
          onCancelEdit?.();
          textInputRef.current?.focus();
        } catch (error) {
          toast.error(error?.message || 'Could not save edit');
        } finally {
          setIsSending(false);
        }
        return;
      }

      if (!text.trim() && attachedFiles.length === 0) return;
      if (isSending || disabled) return;

      const textSnapshot = text;
      const filesSnapshot = attachedFiles;
      try {
        setIsSending(true);
        if (attachedFiles.length > 0) {
          const remainingFiles = [];
          let anyUnsent = false;
          for (let i = 0; i < attachedFiles.length; i += 1) {
            const f = attachedFiles[i];
            const isVisual = f.type?.startsWith('image/') || f.type?.startsWith('video/');
            const mediaRes = await onSendMedia?.({
              file: f,
              text: i === 0 ? text.trim() : '',
              viewOnce: Boolean(viewOnce && isVisual),
            });
            if (mediaRes?.failed || mediaRes?.cancelled) {
              anyUnsent = true;
              remainingFiles.push(f);
            }
          }
          setAttachedFiles(remainingFiles);
          if (anyUnsent) return;
          setText('');
          if (uid && conversationId) clearScopedDraft(uid, conversationId);
          setViewOnce(false);
          textInputRef.current?.focus();
        } else {
          // Clear composer & draft immediately so fast navigation back to Inbox never leaves stale "Draft:"
          setText('');
          if (uid && conversationId) {
            clearScopedDraft(uid, conversationId);
          }
          const sendRes = await onSendMessage?.({ type: 'text', content: textSnapshot });
          if (sendRes?.cancelled && !sendRes?.requestSent) {
            setText(textSnapshot);
            return;
          }
          textInputRef.current?.focus();
        }
      } catch (error) {
        if (filesSnapshot.length === 0 && textSnapshot) {
          setText(textSnapshot);
        }
        toast.error(error?.message || 'Failed to send message');
        __log.error('Send error:', error);
      } finally {
        setIsSending(false);
      }
    };

    const validateAndStageFiles = (incomingFiles) => {
      const accepted = [];
      for (const rawFile of incomingFiles) {
        const file = isSupportedImageFile(rawFile) ? normalizeImageFile(rawFile) : rawFile;
        const check = validateAttachmentFile(file);
        if (!check.valid) {
          toast.error(check.error || `Cannot attach "${file?.name || 'file'}".`);
          continue;
        }
        accepted.push(file);
      }
      if (accepted.length > 0) {
        setAttachedFiles((prev) => [...prev, ...accepted]);
        setShowAttachments(false);
      }
    };

    useEffect(() => {
      if (Array.isArray(droppedFiles) && droppedFiles.length > 0) {
        validateAndStageFiles(droppedFiles);
        onClearDroppedFiles?.();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [droppedFiles]);

    const handleTextPaste = (event) => {
      const files = Array.from(event.clipboardData?.files || []);
      if (files.length > 0) {
        event.preventDefault();
        validateAndStageFiles(files);
      }
    };

    const handleFileSelect = (event) => {
      const files = Array.from(event.target.files || []);
      if (files.length > 0) validateAndStageFiles(files);
      if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const handleMediaSelect = (event) => {
      const files = Array.from(event.target.files || []);
      if (files.length > 0) validateAndStageFiles(files);
      if (mediaInputRef.current) mediaInputRef.current.value = '';
    };

    const handleStartRecording = async () => {
      if (isRecording || disabled || editingMessage) return;
      setMicError(null);
      clearRecordedVoice();

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === 'undefined'
      ) {
        setMicError('Voice recording is not supported on this device or browser.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeStreamRef.current = stream;

        let mimeType = '';
        if (typeof MediaRecorder.isTypeSupported === 'function') {
          if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
            mimeType = 'audio/webm;codecs=opus';
          } else if (MediaRecorder.isTypeSupported('audio/webm')) {
            mimeType = 'audio/webm';
          } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
            mimeType = 'audio/mp4';
          }
        }

        const mediaRecorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        mediaRecorderRef.current = mediaRecorder;
        audioChunksRef.current = [];
        recordingDurationRef.current = 0;

        mediaRecorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            audioChunksRef.current.push(event.data);
          }
        };

        const stopAudioMeter = () => {
          clearInterval(waveformTimerRef.current);
          waveformTimerRef.current = null;
          if (audioAnalyserCtxRef.current) {
            try { audioAnalyserCtxRef.current.close(); } catch { /* noop */ }
            audioAnalyserCtxRef.current = null;
          }
          setVoiceLevels(new Array(16).fill(18));
        };

        mediaRecorder.onstart = () => {
          setIsRecording(true);
          setIsRecordingPaused(false);
          recordingPausedRef.current = false;
          setRecordingDuration(0);
          recordingDurationRef.current = 0;

          try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
              const ctx = new AudioCtx();
              audioAnalyserCtxRef.current = ctx;
              const src = ctx.createMediaStreamSource(stream);
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 64;
              src.connect(analyser);
              const bins = new Uint8Array(analyser.frequencyBinCount);
              waveformTimerRef.current = setInterval(() => {
                if (recordingPausedRef.current) return;
                analyser.getByteFrequencyData(bins);
                const next = [];
                for (let i = 0; i < 16; i++) {
                  const val = bins[i % bins.length] || 0;
                  next.push(Math.max(15, Math.min(100, Math.round((val / 255) * 100))));
                }
                setVoiceLevels(next);
              }, 110);
            }
          } catch { /* ignore waveform errors */ }

          recordingTimerRef.current = setInterval(() => {
            if (recordingPausedRef.current) return;
            recordingDurationRef.current += 1;
            const nextSec = recordingDurationRef.current;
            setRecordingDuration(nextSec);
            if (nextSec >= MESSAGING_PART1_LIMITS.VOICE_MAX_SECONDS) {
              handleStopRecording();
            }
          }, 1000);
        };

        mediaRecorder.onstop = () => {
          setIsRecording(false);
          setIsRecordingPaused(false);
          recordingPausedRef.current = false;
          clearInterval(recordingTimerRef.current);
          stopAudioMeter();
          if (activeStreamRef.current) {
            activeStreamRef.current.getTracks().forEach((track) => track.stop());
            activeStreamRef.current = null;
          }

          const resolvedType = mediaRecorder.mimeType || mimeType || 'audio/webm';
          const blob = new Blob(audioChunksRef.current, { type: resolvedType });
          audioChunksRef.current = [];
          mediaRecorderRef.current = null;

          if (blob.size <= 0) {
            setMicError('No audio was captured. Hold and speak closer to your microphone.');
            return;
          }

          const ext = resolvedType.includes('mp4') ? 'm4a' : 'webm';
          const voiceFile = new File([blob], `voice-${Date.now()}.${ext}`, { type: resolvedType });
          const previewUrl = URL.createObjectURL(blob);
          recordedVoiceUrlRef.current = previewUrl;
          setRecordedVoice({
            blob,
            file: voiceFile,
            previewUrl,
            duration: Math.max(1, recordingDurationRef.current),
          });
        };

        mediaRecorder.start(250);
      } catch (error) {
        const name = error?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setMicError('Microphone access was denied. Enable microphone permissions in browser settings to record voice notes.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setMicError('No microphone found on this device.');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setMicError('Microphone is busy or blocked by another app.');
        } else {
          setMicError(error?.message || 'Could not start voice recording.');
        }
        __log.error('Recording error:', error);
      }
    };

    const handleTogglePauseRecording = () => {
      const rec = mediaRecorderRef.current;
      if (!rec) return;
      if (rec.state === 'recording' && typeof rec.pause === 'function') {
        rec.pause();
        recordingPausedRef.current = true;
        setIsRecordingPaused(true);
      } else if (rec.state === 'paused' && typeof rec.resume === 'function') {
        rec.resume();
        recordingPausedRef.current = false;
        setIsRecordingPaused(false);
      }
    };

    const handleStopRecording = () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach((track) => track.stop());
      }
    };

    const handleCancelRecording = () => {
      clearInterval(recordingTimerRef.current);
      clearInterval(waveformTimerRef.current);
      if (audioAnalyserCtxRef.current) {
        try { audioAnalyserCtxRef.current.close(); } catch { /* noop */ }
        audioAnalyserCtxRef.current = null;
      }
      if (mediaRecorderRef.current) {
        mediaRecorderRef.current.onstop = null;
        if (mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
        mediaRecorderRef.current = null;
      }
      if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach((track) => track.stop());
        activeStreamRef.current = null;
      }
      setIsRecording(false);
      setIsRecordingPaused(false);
      recordingPausedRef.current = false;
      setRecordingDuration(0);
      recordingDurationRef.current = 0;
      audioChunksRef.current = [];
    };

    const handleSendRecordedVoice = async () => {
      if (!recordedVoice?.file || isSending || disabled) return;
      try {
        setIsSending(true);
        const res = await onSendMedia?.({
          file: recordedVoice.file,
          isVoice: true,
          durationSec: recordedVoice.duration,
        });
        if (res?.failed || res?.cancelled) return;
        clearRecordedVoice();
        setText('');
        if (uid && conversationId) {
          clearScopedDraft(uid, conversationId);
        }
      } catch (error) {
        toast.error(error?.message || 'Failed to send voice note');
      } finally {
        setIsSending(false);
      }
    };

    const removeAttachedFile = (index) => {
      setAttachedFiles((prev) => {
        const next = prev.filter((_, i) => i !== index);
        if (next.length === 0) setViewOnce(false);
        return next;
      });
    };

    const hasVisualAttachment = attachedFiles.some(
      (f) => f.type?.startsWith('image/') || f.type?.startsWith('video/')
    );

    const isVoiceMode = isRecording || Boolean(recordedVoice);

    return (
      <div
        data-material-tier={tier}
        className={cn(
          'border-t px-3 sm:px-4 pt-2.5 space-y-2.5 transition-colors duration-200',
          keyboardOpen ? 'pb-2' : 'pb-[max(0.625rem,env(safe-area-inset-bottom))]',
          (blurEnabled || hasCustomBackdrop) ? 'backdrop-blur-2xl' : '',
          hasCustomBackdrop
            ? (isDark ? 'border-white/[0.12] bg-[#03071B]/68' : 'border-slate-200/75 bg-[#F6F8FC]/78')
            : isDark
              ? (blurEnabled ? 'border-white/[0.08] bg-[#03071B]/95' : 'border-white/[0.08] bg-[#03071B]')
              : (blurEnabled ? 'border-slate-200/80 bg-[#F6F8FC]/95' : 'border-slate-200/80 bg-[#F6F8FC]')
        )}
      >
        {/* Inline Edit Banner */}
        {editingMessage && (
          <div
            className={cn(
              'flex items-center gap-2 rounded-2xl border px-3 py-2',
              isDark ? 'bg-[#090F2D] border-arvdoul-purple/40' : 'bg-white border-arvdoul-purple/30 shadow-xs'
            )}
          >
            <Edit3 className="w-4 h-4 text-purple-400 shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-bold text-purple-500 dark:text-purple-300">Editing message</p>
              <p className="text-[11px] truncate opacity-75">{editingMessage.content}</p>
            </div>
            <button
              type="button"
              onClick={() => onCancelEdit?.()}
              aria-label="Cancel editing"
              className={cn(
                'min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'hover:bg-white/10 text-slate-400' : 'hover:bg-slate-200 text-slate-600'
              )}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Upload Progress Bar with Cancel */}
        {uploadProgress && (
          <div
            className={cn(
              'flex items-center gap-3 px-3.5 py-2.5 rounded-2xl border',
              isDark ? 'bg-[#090F2D] border-white/10' : 'bg-white border-slate-200 shadow-xs'
            )}
          >
            <Loader2 className="w-4 h-4 animate-spin text-purple-400 shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-medium">
                <span className="truncate">{uploadProgress.fileName || 'Uploading attachment…'}</span>
                <span className="tabular-nums text-purple-400">
                  {Math.min(100, Math.max(0, Math.round((uploadProgress.percent || 0) * 100)))}%
                </span>
              </div>
              <div className={cn('h-1.5 rounded-full overflow-hidden', isDark ? 'bg-white/10' : 'bg-slate-200')}>
                <div
                  className="h-full transition-all duration-150"
                  style={{
                    width: `${Math.min(100, Math.max(4, Math.round((uploadProgress.percent || 0) * 100)))}%`,
                    background: BRAND_GRADIENT,
                  }}
                />
              </div>
            </div>
            {onCancelUpload && (
              <button
                type="button"
                onClick={onCancelUpload}
                className={cn(
                  'min-h-[44px] px-3 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'text-red-300 hover:bg-red-500/20' : 'text-red-600 hover:bg-red-100'
                )}
              >
                Cancel
              </button>
            )}
          </div>
        )}

        {/* Microphone Permission / Hardware Error Guidance */}
        {micError && (
          <div
            role="alert"
            className={cn(
              'flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl border text-xs',
              isDark ? 'bg-red-950/35 border-red-800/50 text-red-200' : 'bg-red-50 border-red-200 text-red-800'
            )}
          >
            <AlertCircle className="w-4 h-4 text-red-500 shrink-0" aria-hidden="true" />
            <p className="flex-1 min-w-0 leading-snug">{micError}</p>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleStartRecording}
                className="min-h-[44px] px-3 rounded-xl bg-red-600 text-white text-xs font-semibold hover:bg-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => setMicError(null)}
                aria-label="Dismiss microphone error"
                className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center opacity-75 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Staged attachments preview */}
        {attachedFiles.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1 text-[11px]">
              <span className={cn('font-semibold tabular-nums', isDark ? 'text-slate-300' : 'text-slate-600')}>
                {attachedFiles.length} attachment{attachedFiles.length === 1 ? '' : 's'} ready
              </span>
              <button
                type="button"
                onClick={() => {
                  setAttachedFiles([]);
                  setViewOnce(false);
                }}
                className={cn(
                  'px-2 py-1 rounded-lg font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'text-slate-400 hover:text-white hover:bg-white/10' : 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/70'
                )}
              >
                Clear all
              </button>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {attachedFiles.map((file, index) => (
                <div
                  key={`${file.name}-${index}`}
                  className={cn(
                    'relative flex-shrink-0 rounded-2xl overflow-hidden border',
                    isDark ? 'bg-[#090F2D] border-white/10' : 'bg-white border-slate-200'
                  )}
                >
                  {file.type?.startsWith('image/') && previewUrls[index] ? (
                    <LazyImage src={previewUrls[index]} alt={file.name} className="h-20 w-20 object-cover" />
                  ) : file.type?.startsWith('video/') && previewUrls[index] ? (
                    <video src={previewUrls[index]} className="h-20 w-20 object-cover" />
                  ) : (
                    <div className="h-20 w-20 flex flex-col items-center justify-center p-2 text-center">
                      <File className="w-6 h-6 text-purple-400 mb-1" aria-hidden="true" />
                      <span className="text-[10px] truncate max-w-full opacity-75">{file.name}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => removeAttachedFile(index)}
                    className="absolute top-1 right-1 w-7 h-7 bg-black/75 text-white rounded-full flex items-center justify-center hover:bg-red-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
            {hasVisualAttachment && (
              <div className="flex items-center justify-between px-1">
                <button
                  type="button"
                  onClick={() => setViewOnce((v) => !v)}
                  aria-pressed={viewOnce}
                  className={cn(
                    'min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    viewOnce
                      ? 'text-white border-transparent shadow-sm'
                      : isDark
                        ? 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                  )}
                  style={viewOnce ? { background: BRAND_GRADIENT } : undefined}
                >
                  <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{viewOnce ? 'View Once (1x) enabled' : 'Send as View Once'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Active Voice Recording Bar (stop -> preview before send) */}
        {isRecording && (
          <div
            className={cn(
              'flex flex-wrap items-center gap-3 px-3.5 py-2.5 rounded-2xl border',
              isDark ? 'bg-red-950/30 border-red-800/40' : 'bg-red-50 border-red-200'
            )}
          >
            <Mic className={cn('w-4 h-4 text-red-500 shrink-0', !isRecordingPaused && 'animate-pulse')} aria-hidden="true" />
            <span
              className={cn(
                'text-xs font-semibold tabular-nums shrink-0',
                isDark ? 'text-red-300' : 'text-red-700'
              )}
            >
              {isRecordingPaused ? 'Paused' : 'Recording'} · {formatClock(recordingDuration)} / {formatClock(MESSAGING_PART1_LIMITS.VOICE_MAX_SECONDS)}
            </span>
            <div className="flex items-end gap-[2px] h-5 flex-1 min-w-[64px]" aria-hidden="true">
              {voiceLevels.map((lvl, idx) => (
                <span
                  key={idx}
                  className="flex-1 rounded-full bg-red-500/80 transition-all duration-100"
                  style={{ height: `${Math.max(15, lvl)}%` }}
                />
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleTogglePauseRecording}
                aria-label={isRecordingPaused ? 'Resume recording' : 'Pause recording'}
                className={cn(
                  'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'bg-white/10 text-white hover:bg-white/15' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                )}
              >
                {isRecordingPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={handleCancelRecording}
                className={cn(
                  'min-h-[44px] px-3 rounded-xl text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'text-slate-300 hover:bg-white/10' : 'text-slate-600 hover:bg-slate-200'
                )}
              >
                Discard
              </button>
              <button
                type="button"
                onClick={handleStopRecording}
                className="min-h-[44px] px-3.5 rounded-xl bg-red-600 text-white text-xs font-semibold hover:bg-red-500 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Voice Note Preview & Confirmation Bar */}
        {!isRecording && recordedVoice && (
          <div
            className={cn(
              'flex flex-col sm:flex-row sm:items-center gap-2.5 px-3.5 py-2.5 rounded-2xl border',
              isDark ? 'bg-[#090F2D] border-arvdoul-purple/35' : 'bg-white border-arvdoul-purple/30 shadow-xs'
            )}
          >
            <audio
              ref={previewAudioRef}
              src={recordedVoice.previewUrl}
              preload="metadata"
              onTimeUpdate={(e) => {
                const el = e.currentTarget;
                const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : recordedVoice.duration;
                setPreviewElapsed(el.currentTime || 0);
                if (dur > 0) {
                  setPreviewProgress(Math.min(100, (el.currentTime / dur) * 100));
                }
              }}
              onEnded={() => {
                setIsPlayingPreview(false);
                setPreviewProgress(0);
                setPreviewElapsed(0);
              }}
            />
            <div className="flex items-center gap-2.5 flex-1 min-w-0">
              <button
                type="button"
                onClick={handleTogglePreviewPlayback}
                aria-label={isPlayingPreview ? 'Pause recorded voice note' : 'Play recorded voice note'}
                className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-full text-white flex items-center justify-center shrink-0 shadow-sm hover:brightness-105 active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                {isPlayingPreview ? (
                  <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                aria-label="Seek voice note preview"
                onClick={(e) => {
                  const el = previewAudioRef.current;
                  if (!el) return;
                  const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : recordedVoice.duration;
                  if (!dur || dur <= 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  el.currentTime = ratio * dur;
                  setPreviewElapsed(el.currentTime);
                  setPreviewProgress(ratio * 100);
                }}
                className="flex-1 min-w-[80px] h-7 flex items-center gap-[2px] cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {PREVIEW_WAVEFORM_BARS.map((barHeight, barIdx) => {
                  const thresholdPct = ((barIdx + 0.5) / PREVIEW_WAVEFORM_BARS.length) * 100;
                  const isPlayed = previewProgress >= thresholdPct;
                  return (
                    <span
                      key={barIdx}
                      className={cn(
                        'flex-1 rounded-full transition-colors duration-100',
                        isPlayed
                          ? 'bg-purple-500 dark:bg-purple-400'
                          : isDark ? 'bg-white/15' : 'bg-slate-300'
                      )}
                      style={{ height: `${barHeight}%` }}
                    />
                  );
                })}
              </button>
              <span className="text-[11px] font-semibold tabular-nums opacity-80 shrink-0">
                {formatClock(isPlayingPreview || previewElapsed > 0 ? previewElapsed : recordedVoice.duration)}
              </span>
            </div>
            <div className="flex items-center justify-end gap-1.5 shrink-0">
              <button
                type="button"
                onClick={clearRecordedVoice}
                className={cn(
                  'min-h-[44px] px-3 rounded-xl text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'text-slate-300 hover:bg-white/10' : 'text-slate-600 hover:bg-slate-100'
                )}
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => {
                  clearRecordedVoice();
                  handleStartRecording();
                }}
                className={cn(
                  'min-h-[44px] px-3 rounded-xl text-xs font-medium flex items-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'bg-white/10 text-slate-200 hover:bg-white/15' : 'bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200'
                )}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Re-record</span>
              </button>
              <button
                type="button"
                onClick={handleSendRecordedVoice}
                disabled={isSending || disabled}
                className="min-h-[44px] px-3.5 rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 hover:brightness-105 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                {isSending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>Send</span>
              </button>
            </div>
          </div>
        )}

        {/* Live @mention picker above the composer capsule row */}
        {(() => {
          const match = text.match(/(?:^|\s)@([a-zA-Z0-9_.]{0,30})$/);
          if (!match || !Array.isArray(mentionCandidates) || mentionCandidates.length === 0 || editingMessage || isVoiceMode) {
            return null;
          }
          const needle = (match[1] || '').toLowerCase();
          const filtered = mentionCandidates
            .filter((c) => {
              const u = String(c?.username || '').replace(/^@/, '').toLowerCase();
              const d = String(c?.displayName || '').toLowerCase();
              if (!u) return false;
              return !needle || u.includes(needle) || d.includes(needle);
            })
            .slice(0, 6);
          if (!filtered.length) return null;
          return (
            <div
              role="listbox"
              aria-label="Mention participant"
              className={cn(
                'mb-1.5 flex items-center gap-1.5 px-2.5 py-2 rounded-2xl border overflow-x-auto scrollbar-hide',
                isDark ? 'bg-[#090F2D] border-white/10' : 'bg-white border-slate-200 shadow-sm'
              )}
            >
              {filtered.map((candidate) => {
                const cleanHandle = String(candidate.username).replace(/^@/, '');
                return (
                  <button
                    key={candidate.uid || cleanHandle}
                    type="button"
                    onClick={() => {
                      const replaced = text.replace(/(^|\s)@([a-zA-Z0-9_.]{0,30})$/, `$1@${cleanHandle} `);
                      setText(replaced);
                      textInputRef.current?.focus();
                    }}
                    className={cn(
                      'inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-medium shrink-0 transition-colors cursor-pointer',
                      isDark
                        ? 'bg-white/5 hover:bg-white/15 text-white border border-white/10'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-900 border border-slate-200'
                    )}
                  >
                    <span className="font-semibold text-purple-500">@{cleanHandle}</span>
                    {candidate.displayName && (
                      <span className="opacity-70 truncate max-w-[110px]">{candidate.displayName}</span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })()}

        {/* Composer controls row — iOS capsule pill */}
        <div className="flex items-end gap-2">
          {!editingMessage && (
            <button
              type="button"
              onClick={() => {
                if (isTouchDevice && !showAttachments) textInputRef.current?.blur?.();
                setShowAttachments(!showAttachments);
                setShowEmoji(false);
                setShowGIFPicker(false);
              }}
              disabled={disabled || isVoiceMode || isSending}
              className={cn(
                'min-h-[44px] min-w-[44px] rounded-full border flex items-center justify-center transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                showAttachments
                  ? 'bg-arvdoul-purple/20 border-arvdoul-purple/40 text-purple-400'
                  : hasCustomBackdrop
                    ? (isDark
                      ? 'bg-[#090F2D]/75 border-white/15 hover:bg-white/15 text-slate-200 hover:text-white disabled:opacity-40 backdrop-blur-md'
                      : 'bg-white/85 border-slate-200/90 hover:bg-white text-slate-700 hover:text-slate-900 disabled:opacity-40 shadow-xs backdrop-blur-md')
                    : isDark
                      ? 'bg-[#090F2D] border-white/10 hover:bg-white/10 text-slate-300 hover:text-white disabled:opacity-40'
                      : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-600 hover:text-slate-900 disabled:opacity-40 shadow-xs'
              )}
              aria-label="Attach media"
              title="Attach media"
            >
              <Paperclip className="w-5 h-5" aria-hidden="true" />
            </button>
          )}

          <div
            className={cn(
              'flex-1 flex items-end rounded-[24px] border transition-colors focus-within:ring-2 focus-within:ring-arvdoul-purple/60 min-w-0',
              (blurEnabled || hasCustomBackdrop) && 'backdrop-blur-md',
              hasCustomBackdrop
                ? (isDark ? 'bg-[#090F2D]/78 border-white/15' : 'bg-white/88 border-slate-200/90 shadow-xs')
                : isDark
                  ? 'bg-[#090F2D]/90 border-white/10'
                  : 'bg-white/95 border-slate-200/90 shadow-xs'
            )}
          >
            <textarea
              aria-label={editingMessage ? 'Edit message' : 'Message'}
              dir="auto"
              enterKeyHint={isTouchDevice ? 'enter' : (enterToSend ? 'send' : 'enter')}
              maxLength={MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH}
              ref={textInputRef}
              value={text}
              onChange={(e) => handleTypingChange(e.target.value)}
              onFocus={() => {
                setShowAttachments(false);
                setShowEmoji(false);
                setShowGIFPicker(false);
                if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                  window.dispatchEvent(new CustomEvent('arvdoul:chat-input-focus'));
                }
              }}
              onPaste={handleTextPaste}
              onKeyDown={(e) => {
                if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
                if (e.key === 'Escape' && editingMessage) {
                  e.preventDefault();
                  onCancelEdit?.();
                  return;
                }
                const shouldSubmit =
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  (e.metaKey || e.ctrlKey || (enterToSend && !isTouchDevice));
                if (shouldSubmit) {
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              placeholder={editingMessage ? 'Edit your message...' : placeholder}
              disabled={disabled || isVoiceMode}
              className={cn(
                'flex-1 bg-transparent pl-4 pr-2 py-2.5 resize-none focus:outline-none text-base sm:text-sm max-h-[120px] disabled:opacity-50 disabled:cursor-not-allowed min-w-0',
                isDark
                  ? 'text-white placeholder-slate-500'
                  : 'text-slate-900 placeholder-slate-400'
              )}
              rows={1}
              style={{
                minHeight: '44px',
                maxHeight,
                overflowY: 'auto',
              }}
            />

            <div className="flex items-center pr-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (isTouchDevice && !showEmoji) textInputRef.current?.blur?.();
                  setShowEmoji(!showEmoji);
                  setShowGIFPicker(false);
                  setShowAttachments(false);
                }}
                disabled={disabled || isVoiceMode}
                className={cn(
                  'min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  showEmoji
                    ? 'text-purple-400'
                    : isDark
                      ? 'hover:bg-white/10 text-slate-400 hover:text-white disabled:opacity-40'
                      : 'hover:bg-slate-100 text-slate-500 hover:text-slate-900 disabled:opacity-40'
                )}
                aria-label="Emoji"
                title="Emoji"
              >
                <Smile className="w-5 h-5" aria-hidden="true" />
              </button>

              {!editingMessage && (
                <button
                  type="button"
                  onClick={() => {
                    if (isTouchDevice && !showGIFPicker) textInputRef.current?.blur?.();
                    setShowGIFPicker(!showGIFPicker);
                    setShowEmoji(false);
                    setShowAttachments(false);
                  }}
                  disabled={disabled || isVoiceMode}
                  className={cn(
                    'min-h-[44px] min-w-[44px] px-2 rounded-full transition-colors text-xs font-bold tracking-tight flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    showGIFPicker
                      ? 'text-purple-400'
                      : isDark
                        ? 'hover:bg-white/10 text-slate-400 hover:text-white disabled:opacity-40'
                        : 'hover:bg-slate-100 text-slate-500 hover:text-slate-900 disabled:opacity-40'
                  )}
                  aria-label="GIF Reactions"
                  title="GIF"
                >
                  GIF
                </button>
              )}

              {aiStudioEnabled && !editingMessage && (
                <button
                  type="button"
                  onClick={async () => {
                    const nextOpen = !showAiBar;
                    setShowAiBar(nextOpen);
                    if (nextOpen && !text.trim() && Array.isArray(recentMessages) && recentMessages.length > 0 && aiSuggestedReplies.length === 0) {
                      setAiAssistBusy(true);
                      try {
                        const { aiStudioService } = await import('../../services/aiStudioService.js');
                        const suggestions = await aiStudioService.suggestChatReplies({
                          recentMessages,
                          currentDraft: text,
                        });
                        if (Array.isArray(suggestions) && suggestions.length > 0) {
                          setAiSuggestedReplies(suggestions);
                        }
                      } catch {
                        // Silent fallback — chip bar stays usable for draft polish
                      } finally {
                        setAiAssistBusy(false);
                      }
                    }
                  }}
                  disabled={disabled || isVoiceMode}
                  className={cn(
                    'min-h-[44px] min-w-[44px] rounded-full transition-colors flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    showAiBar
                      ? 'text-purple-400'
                      : isDark
                        ? 'hover:bg-white/10 text-slate-400 hover:text-white disabled:opacity-40'
                        : 'hover:bg-slate-100 text-slate-500 hover:text-slate-900 disabled:opacity-40'
                  )}
                  aria-label="AI message assist"
                  title="AI Assist"
                >
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {text.trim() || attachedFiles.length > 0 || editingMessage ? (
            <button
              type="button"
              onClick={handleSendMessage}
              disabled={disabled || isSending || (editingMessage && !text.trim())}
              className="min-h-[44px] min-w-[44px] rounded-full transition-all text-white hover:brightness-105 active:scale-95 flex items-center justify-center shadow-md shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
              aria-label={editingMessage ? 'Save edited message' : 'Send message'}
              title={editingMessage ? 'Save edit' : 'Send message'}
            >
              {isSending ? (
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={isRecording ? handleStopRecording : handleStartRecording}
              disabled={disabled || Boolean(recordedVoice)}
              className={cn(
                'min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-all text-white shadow-md shrink-0 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isRecording ? 'bg-red-600 hover:bg-red-500' : 'hover:brightness-105'
              )}
              style={!isRecording ? { background: BRAND_GRADIENT } : undefined}
              aria-label={isRecording ? 'Stop recording' : 'Record voice message'}
              title={isRecording ? 'Stop recording' : 'Record voice message'}
            >
              {isRecording ? (
                <Square className="w-4 h-4 fill-current" aria-hidden="true" />
              ) : (
                <Mic className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
        {text.length >= Math.floor(MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH * 0.85) && (
          <div className="flex justify-end px-2">
            <span
              className={cn(
                'text-[10px] font-semibold tabular-nums',
                text.length >= MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH
                  ? 'text-rose-500'
                  : isDark ? 'text-slate-400' : 'text-slate-500'
              )}
            >
              {text.length} / {MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH}
            </span>
          </div>
        )}

        {aiStudioEnabled && showAiBar && (
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {text.trim() ? (
              [
                { id: 'polish', label: 'Polish' },
                { id: 'friendly', label: 'Friendly' },
                { id: 'professional', label: 'Clear & Pro' },
                { id: 'shorten', label: 'Shorten' },
              ].map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={aiAssistBusy}
                  onClick={async () => {
                    setAiAssistBusy(true);
                    try {
                      const { aiStudioService } = await import('../../services/aiStudioService.js');
                      const rewritten = await aiStudioService.polishDraft({
                        text,
                        mode: preset.id,
                        surface: 'chat',
                      });
                      if (!rewritten) {
                        toast.error('AI Assist is unavailable right now');
                        return;
                      }
                      const clipped = rewritten.slice(0, MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH);
                      setText(clipped);
                      if (uid && conversationId) saveScopedDraft(uid, conversationId, { text: clipped, replyTo });
                    } catch {
                      toast.error('AI Assist is unavailable right now');
                    } finally {
                      setAiAssistBusy(false);
                    }
                  }}
                  className={cn(
                    'min-h-[32px] px-2.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-50',
                    isDark
                      ? 'border-white/10 bg-white/5 text-slate-200 hover:border-purple-400'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-purple-500'
                  )}
                >
                  {aiAssistBusy ? 'Refining...' : preset.label}
                </button>
              ))
            ) : aiAssistBusy ? (
              <span className="text-xs text-slate-400 px-2 py-1">Suggesting replies...</span>
            ) : aiSuggestedReplies.length > 0 ? (
              aiSuggestedReplies.map((reply) => (
                <button
                  key={reply}
                  type="button"
                  onClick={() => {
                    const clipped = reply.slice(0, MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH);
                    setText(clipped);
                    if (uid && conversationId) saveScopedDraft(uid, conversationId, { text: clipped, replyTo });
                    setShowAiBar(false);
                  }}
                  className={cn(
                    'min-h-[32px] px-2.5 rounded-lg text-xs font-medium border transition-colors',
                    isDark
                      ? 'border-white/10 bg-white/5 text-slate-200 hover:border-purple-400'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-purple-500'
                  )}
                >
                  {reply}
                </button>
              ))
            ) : (
              <span className="text-xs text-slate-400 px-2 py-1">Type a draft to polish or shorten with AI.</span>
            )}
          </div>
        )}

        {/* Attachment sheet */}
        {showAttachments && (
          <div
            className={cn(
              'grid grid-cols-3 sm:grid-cols-6 gap-2 p-2.5 rounded-2xl border',
              isDark ? 'bg-[#090F2D] border-white/10' : 'bg-white border-slate-200 shadow-sm'
            )}
          >
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-slate-200' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
              )}
            >
              <ImageIcon className="w-5 h-5 text-blue-500" aria-hidden="true" />
              <span>Photo</span>
            </button>
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-slate-200' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
              )}
            >
              <Video className="w-5 h-5 text-red-500" aria-hidden="true" />
              <span>Video</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-slate-200' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
              )}
            >
              <File className="w-5 h-5 text-amber-500" aria-hidden="true" />
              <span>File</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                setShowAttachments(false);
                try {
                  if (!navigator.geolocation) {
                    toast.error('Location is not supported.');
                    return;
                  }
                  const pos = await new Promise((res, rej) =>
                    navigator.geolocation.getCurrentPosition(res, rej, { timeout: 10000 })
                  );
                  const { latitude, longitude } = pos.coords;
                  const sendRes = await onSendMessage?.({
                    type: 'location',
                    content: `https://maps.google.com/?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`,
                    media: null,
                    location: { latitude, longitude },
                  });
                  if (!sendRes?.failed && !sendRes?.cancelled) {
                    setText('');
                    if (uid && conversationId) clearScopedDraft(uid, conversationId);
                  }
                } catch {
                  toast.error('Could not get your location.');
                }
              }}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-slate-200' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
              )}
            >
              <MapPin className="w-5 h-5 text-emerald-500" aria-hidden="true" />
              <span>Location</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                setShowAttachments(false);
                try {
                  if (!currentUser) {
                    toast.error('Sign in to share your profile.');
                    return;
                  }
                  const sendRes = await onSendMessage?.({
                    type: 'contact',
                    content: `profile:${currentUser.uid}`,
                    media: null,
                  });
                  if (!sendRes?.failed && !sendRes?.cancelled) {
                    setText('');
                    if (uid && conversationId) clearScopedDraft(uid, conversationId);
                  }
                } catch {
                  toast.error('Could not share contact.');
                }
              }}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-slate-200' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
              )}
            >
              <User className="w-5 h-5 text-purple-400" aria-hidden="true" />
              <span>Contact</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAttachments(false);
                setShowGIFPicker(true);
              }}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-slate-200' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
              )}
            >
              <span className="h-5 flex items-center justify-center font-bold text-xs text-purple-400">
                GIF
              </span>
              <span>GIF</span>
            </button>
            {onOpenGift && (
              <button
                type="button"
                onClick={() => {
                  setShowAttachments(false);
                  onOpenGift();
                }}
                className={cn(
                  'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-amber-300' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-amber-600'
                )}
              >
                <Gift className="w-5 h-5" aria-hidden="true" />
                <span>Gift</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setShowAttachments(false);
                setShowPollModal(true);
              }}
              className={cn(
                'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-indigo-300' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-indigo-600'
              )}
            >
              <BarChart3 className="w-5 h-5" aria-hidden="true" />
              <span>Poll</span>
            </button>
            {onScheduleMessage && (
              <button
                type="button"
                onClick={() => {
                  setShowAttachments(false);
                  const d = new Date(Date.now() + 60 * 60 * 1000);
                  const pad = (n) => String(n).padStart(2, '0');
                  setScheduleAtValue(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
                  setShowScheduleModal(true);
                }}
                className={cn(
                  'min-h-[60px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition-colors text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'border-white/[0.06] bg-white/[0.03] hover:bg-white/10 text-sky-300' : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 text-sky-600'
                )}
              >
                <Clock className="w-5 h-5" aria-hidden="true" />
                <span>Schedule</span>
              </button>
            )}
          </div>
        )}

        {/* Poll Creator Modal */}
        {showPollModal && (
          <div className={cn('fixed inset-0 z-50 flex items-center justify-center p-4', blurEnabled ? 'bg-black/70 backdrop-blur-xs' : 'bg-black/80')}>
            <div className={cn('w-full max-w-md rounded-2xl border p-4 space-y-3', isDark ? 'bg-[#090F2D] border-white/10 text-white' : 'bg-white border-slate-200 text-slate-900')}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm">Create Poll</h3>
                <button
                  type="button"
                  aria-label="Close poll creator"
                  onClick={() => setShowPollModal(false)}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'hover:bg-white/10 text-slate-300' : 'hover:bg-slate-100 text-slate-600'
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <input
                type="text"
                aria-label="Poll question"
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                placeholder="Ask a question..."
                maxLength={240}
                className={cn('w-full px-3 py-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple', isDark ? 'bg-white/5 border-white/10 text-white' : 'bg-slate-50 border-slate-200 text-slate-900')}
              />
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {pollOptions.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label={`Poll option ${idx + 1}`}
                      value={opt}
                      onChange={(e) => setPollOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))}
                      placeholder={`Option ${idx + 1}`}
                      maxLength={120}
                      className={cn('flex-1 min-h-[44px] px-3 py-2 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple', isDark ? 'bg-white/5 border-white/10 text-white' : 'bg-slate-50 border-slate-200 text-slate-900')}
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        aria-label={`Remove option ${idx + 1}`}
                        onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-rose-500 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
                {pollOptions.length < 6 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions((prev) => [...prev, ''])}
                    className="min-h-[44px] px-2 -ml-2 rounded-xl text-xs font-semibold text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add option
                  </button>
                )}
              </div>
              <div className="flex flex-col gap-2 pt-1 text-xs">
                <label className="flex items-center justify-between cursor-pointer">
                  <span>Allow multiple answers</span>
                  <input type="checkbox" checked={pollAllowMultiple} onChange={(e) => setPollAllowMultiple(e.target.checked)} className="w-4 h-4 accent-purple-600" />
                </label>
                <label className="flex items-center justify-between cursor-pointer">
                  <span>Anonymous votes</span>
                  <input type="checkbox" checked={pollAnonymous} onChange={(e) => setPollAnonymous(e.target.checked)} className="w-4 h-4 accent-purple-600" />
                </label>
              </div>
              <button
                type="button"
                disabled={isSending}
                onClick={async () => {
                  const q = pollQuestion.trim();
                  const opts = pollOptions.map((o) => o.trim()).filter(Boolean);
                  if (!q) { toast.error('Enter a poll question.'); return; }
                  if (opts.length < 2) { toast.error('Enter at least 2 poll options.'); return; }
                  setIsSending(true);
                  try {
                    const sendRes = await onSendMessage?.({
                      type: 'poll',
                      content: q,
                      pollQuestion: q,
                      pollOptions: opts.map((label, i) => ({ id: `opt_${i}`, label })),
                      allowMultiple: pollAllowMultiple,
                      anonymousVotes: pollAnonymous,
                    });
                    if (!sendRes?.failed && !sendRes?.cancelled) {
                      if (uid && conversationId) clearScopedDraft(uid, conversationId);
                      setShowPollModal(false);
                      setPollQuestion('');
                      setPollOptions(['', '']);
                      setPollAllowMultiple(false);
                      setPollAnonymous(false);
                    }
                  } catch (err) {
                    toast.error(err?.message || 'Could not send poll');
                  } finally {
                    setIsSending(false);
                  }
                }}
                className="w-full min-h-[44px] rounded-xl text-white text-xs font-bold shadow-md hover:brightness-105 disabled:opacity-50"
                style={{ background: BRAND_GRADIENT }}
              >
                Send Poll
              </button>
            </div>
          </div>
        )}

        {/* Schedule Message Modal */}
        {showScheduleModal && onScheduleMessage && (
          <div className={cn('fixed inset-0 z-50 flex items-center justify-center p-4', blurEnabled ? 'bg-black/70 backdrop-blur-xs' : 'bg-black/80')}>
            <div className={cn('w-full max-w-sm rounded-2xl border p-4 space-y-3', isDark ? 'bg-[#090F2D] border-white/10 text-white' : 'bg-white border-slate-200 text-slate-900')}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm">Schedule Message</h3>
                <button
                  type="button"
                  aria-label="Close schedule modal"
                  onClick={() => setShowScheduleModal(false)}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'hover:bg-white/10 text-slate-300' : 'hover:bg-slate-100 text-slate-600'
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {!text.trim() ? (
                <p className="text-xs opacity-75">Type a message in the composer first, then choose when to deliver it.</p>
              ) : (
                <p className={cn('text-xs px-3 py-2 rounded-xl truncate', isDark ? 'bg-white/5' : 'bg-slate-100')}>{text}</p>
              )}
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { label: '+1h', offsetMs: 3600000 },
                  { label: '+3h', offsetMs: 10800000 },
                  { label: 'Tomorrow 9a', tomorrow: true },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      let target;
                      if (preset.tomorrow) {
                        target = new Date();
                        target.setDate(target.getDate() + 1);
                        target.setHours(9, 0, 0, 0);
                      } else {
                        target = new Date(Date.now() + preset.offsetMs);
                      }
                      const pad = (n) => String(n).padStart(2, '0');
                      setScheduleAtValue(`${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`);
                    }}
                    className={cn('min-h-[44px] px-2 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', isDark ? 'bg-white/5 hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <input
                type="datetime-local"
                aria-label="Scheduled delivery date and time"
                value={scheduleAtValue}
                onChange={(e) => setScheduleAtValue(e.target.value)}
                className={cn('w-full px-3 py-2 rounded-xl border text-sm', isDark ? 'bg-white/5 border-white/10 text-white' : 'bg-slate-50 border-slate-200 text-slate-900')}
              />
              <button
                type="button"
                disabled={isSending || !text.trim() || !scheduleAtValue}
                onClick={async () => {
                  const targetDate = new Date(scheduleAtValue);
                  if (Number.isNaN(targetDate.getTime()) || targetDate.getTime() <= Date.now() + 30000) {
                    toast.error('Choose a time at least 1 minute in the future.');
                    return;
                  }
                  setIsSending(true);
                  try {
                    await onScheduleMessage({ type: 'text', content: text.trim(), scheduledFor: targetDate.toISOString() });
                    setText('');
                    if (uid && conversationId) clearScopedDraft(uid, conversationId);
                    setShowScheduleModal(false);
                  } catch (err) {
                    toast.error(err?.message || 'Could not schedule message');
                  } finally {
                    setIsSending(false);
                  }
                }}
                className="w-full min-h-[44px] rounded-xl text-white text-xs font-bold shadow-md hover:brightness-105 disabled:opacity-50"
                style={{ background: BRAND_GRADIENT }}
              >
                Schedule Send
              </button>
            </div>
          </div>
        )}

        {showGIFPicker && (
          <div className="mb-1 w-full max-w-sm">
            <GIFPicker
              onSelect={async (url, gif) => {
                setShowGIFPicker(false);
                try {
                  const sendRes = await onSendMessage?.({
                    type: 'gif',
                    content: url,
                    media: {
                      url,
                      thumb: gif?.thumb || url,
                      name: gif?.title || 'Reaction GIF',
                    },
                  });
                  if (!sendRes?.failed && !sendRes?.cancelled) {
                    setText('');
                    if (uid && conversationId) clearScopedDraft(uid, conversationId);
                  }
                } catch (err) {
                  toast.error(err?.message || 'Could not send GIF.');
                }
              }}
              onClose={() => setShowGIFPicker(false)}
            />
          </div>
        )}

        {showEmoji && (
          <div
            role="dialog"
            aria-label="Emoji drawer"
            className={cn(
              'mb-1 w-[min(370px,calc(100vw-24px))] rounded-2xl border shadow-2xl overflow-hidden',
              blurEnabled && 'backdrop-blur-2xl',
              isDark ? 'border-white/15 bg-[#080F2E]/95' : 'border-slate-200 bg-white/95'
            )}
          >
            <div className={cn('flex items-center justify-between gap-2 px-3 py-2 border-b', isDark ? 'border-white/10' : 'border-slate-200')}>
              <span className={cn('text-xs font-bold', isDark ? 'text-slate-100' : 'text-slate-800')}>
                Emojis
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setKeepEmojiOpen((prev) => !prev)}
                  aria-pressed={keepEmojiOpen}
                  className={cn(
                    'min-h-[28px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    keepEmojiOpen
                      ? 'text-white'
                      : isDark
                        ? 'bg-white/10 text-slate-300 hover:bg-white/15'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  )}
                  style={keepEmojiOpen ? { background: BRAND_GRADIENT } : undefined}
                >
                  Keep open
                </button>
                <button
                  type="button"
                  onClick={() => setShowEmoji(false)}
                  aria-label="Close emoji drawer"
                  className={cn(
                    'w-7 h-7 rounded-lg flex items-center justify-center transition-colors',
                    isDark ? 'hover:bg-white/10 text-slate-300' : 'hover:bg-slate-100 text-slate-600'
                  )}
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {recentEmojis.length > 0 && (
              <div className={cn('px-2.5 py-2 border-b', isDark ? 'border-white/10 bg-white/[0.02]' : 'border-slate-100 bg-slate-50/70')}>
                <div className="flex items-center justify-between gap-1 overflow-x-auto no-scrollbar">
                  {recentEmojis.map((emoji) => (
                    <button
                      key={`recent-input-${emoji}`}
                      type="button"
                      onClick={() => insertEmojiAtCursor(emoji)}
                      aria-label={`Insert ${emoji}`}
                      className={cn(
                        'w-9 h-9 rounded-xl flex items-center justify-center text-lg shrink-0 hover:scale-110 active:scale-95 transition-transform',
                        isDark ? 'hover:bg-white/10' : 'hover:bg-slate-200/70'
                      )}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <Suspense fallback={<div className="h-[340px]" aria-hidden="true" />}>
              <EmojiPicker
                theme={isDark ? 'dark' : 'light'}
                width="100%"
                height={340}
                lazyLoadEmojis
                onEmojiClick={(e) => insertEmojiAtCursor(e?.emoji)}
              />
            </Suspense>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={handleFileSelect}
          className="hidden"
          accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,audio/*"
        />
        <input
          ref={mediaInputRef}
          type="file"
          multiple
          onChange={handleMediaSelect}
          className="hidden"
          accept="image/*,video/*"
        />
      </div>
    );
  }
);

MessageInput.displayName = 'MessageInput';

export default MessageInput;

