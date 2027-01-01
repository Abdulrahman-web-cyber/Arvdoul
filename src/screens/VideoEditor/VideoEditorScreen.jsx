import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
// src/screens/VideoEditor/VideoEditorScreen.jsx

import { useState, useRef, useEffect, useMemo } from "react";
import { useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Layers as LayersIcon } from 'lucide-react';
import { toast } from 'sonner';
import localforage from 'localforage';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { INITIAL_TRACKS, RESOLUTION_PRESETS } from "./constants";

import EditorHeader from './components/EditorHeader';
import PreviewCanvas from './components/PreviewCanvas';
import LayersPanel from './components/LayersPanel';
import TimelineToolbar from './components/TimelineToolbar';
import MultiTrackTimeline from './components/MultiTrackTimeline';
import ActionRibbon from './components/ActionRibbon';
import TrimSubPanel from './components/TrimSubPanel';
import ToolPanels from './components/ToolPanels';
import BottomBar from './components/BottomBar';
import ExportModal from './components/ExportModal';
import RecordVoiceModal from './components/RecordVoiceModal';
import MediaDrawer from './components/MediaDrawer';
import { useConfirm } from '../../components/Shared/ConfirmProvider.jsx';

// Saved project snapshots survive reload and are scoped to the active UID so
// account switching on a shared device never leaks another user's edits.
const PROJECTS_STORAGE_KEY_PREFIX = 'arvdoul_video_projects_v1';

function resolveActiveProjectOwnerUid() {
  try {
    if (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid) {
      return String(window._arvdoul_auth.currentUser.uid);
    }
    if (typeof localStorage !== 'undefined') {
      return String(localStorage.getItem('arvdoul_uid') || localStorage.getItem('uid') || '').trim() || null;
    }
  } catch {
    return null;
  }
  return null;
}

function getProjectsStorageKey(uid = resolveActiveProjectOwnerUid()) {
  return uid ? `${PROJECTS_STORAGE_KEY_PREFIX}_${uid}` : PROJECTS_STORAGE_KEY_PREFIX;
}

let projectsStoreCorrupt = false;

function readStoredProjects() {
  projectsStoreCorrupt = false;
  try {
    const uid = resolveActiveProjectOwnerUid();
    const raw = localStorage.getItem(getProjectsStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) {
      projectsStoreCorrupt = Boolean(raw);
      return [];
    }
    return parsed.filter((p) => !uid || !p?.ownerUid || p.ownerUid === uid);
  } catch {
    projectsStoreCorrupt = true;
    return [];
  }
}

const SESSION_MEDIA_RE = /^(blob:|data:)/;
const INDEXED_MEDIA_PREFIX = 'idb://';
const mediaKey = (projectId, clipId) => `video_project_media_${projectId}_${clipId}`;

// Blob/data URLs only live for the tab that created them. Persisting them in
// localStorage produced a "saved" project whose clips were dead on reload.
// Store the bytes in IndexedDB and persist an idb:// handle instead.
async function persistTracksMedia(tracks, projectId) {
  let missing = 0;
  const keys = [];
  const next = await Promise.all((tracks || []).map(async (track) => ({
    ...track,
    clips: await Promise.all((track.clips || []).map(async (clip, index) => {
      if (!clip?.url || !SESSION_MEDIA_RE.test(clip.url)) return clip;
      const clipKey = clip.id || `${track.id || 'track'}_${index}`;
      try {
        const response = await fetch(clip.url);
        const blob = await response.blob();
        const key = mediaKey(projectId, clipKey);
        await localforage.setItem(key, blob);
        keys.push(key);
        return { ...clip, url: `${INDEXED_MEDIA_PREFIX}${key}`, mediaMissing: false };
      } catch (err) {
        logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:persistTracksMedia', err);
        missing += 1;
        return { ...clip, url: null, mediaMissing: true };
      }
    })),
  })));
  return { tracks: next, missing, keys };
}

async function hydrateTracksMedia(tracks) {
  let missing = 0;
  const createdUrls = [];
  const next = await Promise.all((tracks || []).map(async (track) => ({
    ...track,
    clips: await Promise.all((track.clips || []).map(async (clip) => {
      const url = typeof clip?.url === 'string' ? clip.url : '';
      if (url.startsWith(INDEXED_MEDIA_PREFIX)) {
        try {
          const blob = await localforage.getItem(url.slice(INDEXED_MEDIA_PREFIX.length));
          if (!blob) throw new Error('Stored clip media not found');
          const objectUrl = URL.createObjectURL(blob);
          createdUrls.push(objectUrl);
          return { ...clip, url: objectUrl, mediaMissing: false };
        } catch (err) {
          logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:hydrateTracksMedia', err);
          missing += 1;
          return { ...clip, url: null, mediaMissing: true };
        }
      }
      if (SESSION_MEDIA_RE.test(url)) {
        missing += 1;
        return { ...clip, url: null, mediaMissing: true };
      }
      return clip;
    })),
  })));
  return { tracks: next, missing, createdUrls };
}

/**
 * REAL video frame capture: loads the media, draws one frame to a canvas and
 * returns a JPEG data URL. Returns '' when the frame cannot be decoded —
 * callers render a neutral placeholder tile; we never invent thumbnails.
 */
function captureVideoFrame(url) {
  return new Promise((resolve) => {
    if (!url || typeof document === 'undefined') {
      resolve('');
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    if (/^https?:/i.test(String(url))) {
      video.crossOrigin = 'anonymous';
    }
    video.preload = 'metadata';
    let settled = false;
    let timer = null;
    const done = (val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
      try { video.removeAttribute('src'); video.load(); } catch (error) { logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:147')(error); /* noop */ }
    };
    timer = setTimeout(() => done(''), 5000);
    const onMeta = () => {
      try {
        const t = Math.min(0.5, Math.max(0, (video.duration || 1) - 0.05));
        video.currentTime = t;
      } catch { done(''); }
    };
    const onSeeked = () => {
      try {
        if (!video.videoWidth || !video.videoHeight) return done('');
        const w = 320;
        const scale = w / video.videoWidth;
        const h = Math.max(1, Math.round(video.videoHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return done('');
        ctx.drawImage(video, 0, 0, w, h);
        done(canvas.toDataURL('image/jpeg', 0.8));
      } catch { done(''); }
    };
    video.addEventListener('loadedmetadata', onMeta, { once: true });
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', () => done(''), { once: true });
    video.src = url;
  });
}

function probeVideoDuration(url) {
  return new Promise((resolve) => {
    if (!url || typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const video = document.createElement('video');
    video.preload = 'metadata';
    let settled = false;
    const finish = (secs) => {
      if (settled) return;
      settled = true;
      resolve(secs > 0 && Number.isFinite(secs) ? Number(secs.toFixed(2)) : null);
      try { video.removeAttribute('src'); video.load(); } catch (error) { logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:191')(error); /* noop */ }
    };
    const timer = setTimeout(() => finish(null), 4000);
    video.addEventListener('loadedmetadata', () => {
      clearTimeout(timer);
      finish(video.duration);
    }, { once: true });
    video.addEventListener('error', () => {
      clearTimeout(timer);
      finish(null);
    }, { once: true });
    video.src = url;
  });
}

function probeAudioDuration(url) {
  return new Promise((resolve) => {
    if (!url || typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    let settled = false;
    const finish = (secs) => {
      if (settled) return;
      settled = true;
      resolve(secs > 0 && Number.isFinite(secs) ? Number(secs.toFixed(2)) : null);
      try { audio.removeAttribute('src'); audio.load(); } catch (error) { logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:219')(error); /* noop */ }
    };
    const timer = setTimeout(() => finish(null), 4000);
    audio.addEventListener('loadedmetadata', () => {
      clearTimeout(timer);
      finish(audio.duration);
    }, { once: true });
    audio.addEventListener('error', () => {
      clearTimeout(timer);
      finish(null);
    }, { once: true });
    audio.src = url;
  });
}

/**
 * REAL audio waveform: decodes the audio with the Web Audio API and returns
 * 40 peak values (0-100). Returns [] when decoding fails — callers must show
 * a neutral waveform placeholder instead of a fake random one.
 */
function analyzeAudioWaveform(url) {
  return new Promise((resolve) => {
    if (!url || typeof window === 'undefined' || !window.AudioContext || !window.OfflineAudioContext) {
      resolve([]);
      return;
    }
    fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('fetch failed'))))
      .then((buffer) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(buffer))
      .then((audioBuffer) => {
        const channel = audioBuffer.getChannelData(0);
        const buckets = 40;
        const peaks = [];
        const perBucket = Math.max(1, Math.floor(channel.length / buckets));
        for (let i = 0; i < buckets; i++) {
          let peak = 0;
          for (let j = 0; j < perBucket; j++) {
            const v = Math.abs(channel[i * perBucket + j] || 0);
            if (v > peak) peak = v;
          }
          peaks.push(Math.max(4, Math.min(100, Math.round(peak * 100))));
        }
        resolve(peaks);
      })
      .catch(() => resolve([]));
  });
}

function isValidMediaDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0;
}

export default function VideoEditorScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const confirm = useConfirm();
  const initialMediaLoaded = useRef(false);
  const { isDark } = useTheme();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

  // Project State — honest default: the editor opens empty. The user names
  // their own project; we never present a pre-made demo project.
  const [projectName, setProjectName] = useState('Untitled Project');
  const [selectedResolution, setSelectedResolution] = useState(RESOLUTION_PRESETS[0]); // 4K 16:9

  // Tracks & Clips State
  const [tracks, setTracks] = useState(INITIAL_TRACKS);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const [selectedClipId, setSelectedClipId] = useState(null);
  // History (Undo / Redo)
  const [history, setHistory] = useState([INITIAL_TRACKS]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [isDirty, setIsDirty] = useState(false);
  const historyRef = useRef(history);
  const historyIndexRef = useRef(historyIndex);
  historyRef.current = history;
  historyIndexRef.current = historyIndex;

  useEffect(() => {
    if (!isDirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty]);

  const pushHistory = (newTracks) => {
    const baseHistory = historyRef.current;
    const baseIndex = historyIndexRef.current;
    const updated = [...baseHistory.slice(0, baseIndex + 1), newTracks].slice(-100);
    const nextIndex = updated.length - 1;
    historyRef.current = updated;
    historyIndexRef.current = nextIndex;
    tracksRef.current = newTracks;
    setHistory(updated);
    setHistoryIndex(nextIndex);
    setTracks(newTracks);
    setIsDirty(true);
  };

  const handleUndo = () => {
    const idx = historyIndexRef.current;
    if (idx <= 0) return;
    const nextIndex = idx - 1;
    const snapshot = historyRef.current[nextIndex];
    historyIndexRef.current = nextIndex;
    tracksRef.current = snapshot;
    setHistoryIndex(nextIndex);
    setTracks(snapshot);
    setIsDirty(true);
  };

  const handleRedo = () => {
    const idx = historyIndexRef.current;
    if (idx >= historyRef.current.length - 1) return;
    const nextIndex = idx + 1;
    const snapshot = historyRef.current[nextIndex];
    historyIndexRef.current = nextIndex;
    tracksRef.current = snapshot;
    setHistoryIndex(nextIndex);
    setTracks(snapshot);
    setIsDirty(true);
  };

  // Playhead & Playback State
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1.0);
  const [isMagnetSnap, setIsMagnetSnap] = useState(true);
  const [isRippleEdit, setIsRippleEdit] = useState(true);
  const [isLooping, setIsLooping] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);

  // Saved projects (persisted UID-scoped snapshots for the header project menu)
  const [savedProjects, setSavedProjects] = useState(readStoredProjects);
  const [currentProjectId, setCurrentProjectId] = useState(null);
  const storeCorruptRef = useRef(projectsStoreCorrupt);

  useEffect(() => {
    if (storeCorruptRef.current) {
      toast.error('Saved video projects could not be read. Existing data was left untouched.');
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onSessionClear = () => {
      setSavedProjects([]);
    };
    window.addEventListener('arvdoul:session-clear', onSessionClear);
    return () => window.removeEventListener('arvdoul:session-clear', onSessionClear);
  }, []);

  // Tool & Ribbon State
  const [activeTool, setActiveTool] = useState('trim');
  const [activeSubAction, setActiveSubAction] = useState('trim');

  // Active Effects & Filter State
  const [filterId, setFilterId] = useState('none');
  const [adjustments, setAdjustments] = useState({
    brightness: 100,
    contrast: 100,
    saturate: 100,
    blur: 0,
    sepia: 0,
    hueRotate: 0,
    opacity: 100,
  });
  const [activeTransition, setActiveTransition] = useState('fade');
  const [activeEffect, setActiveEffect] = useState('none');
  const [layerOpacity, setLayerOpacity] = useState(100);

  // Clip Specific State (for selected clip)
  const [clipSpeed, setClipSpeed] = useState(1.0);
  const [isReverse, setIsReverse] = useState(false);
  const [isFreezeFrame, setIsFreezeFrame] = useState(false);
  const [snapMode, setSnapMode] = useState('Frame');
  const [stabilizeMode, setStabilizeMode] = useState('off');

  // UI Drawer & Modal State
  const [isLayersPanelOpen, setIsLayersPanelOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isRecordModalOpen, setIsRecordModalOpen] = useState(false);
  const [recordMode, setRecordMode] = useState('record'); // 'record' | 'voiceover'
  const [isMediaDrawerOpen, setIsMediaDrawerOpen] = useState(false);

  // AI Generation State
  const [isProcessingAI, setIsProcessingAI] = useState(false);
  const [aiStatusMessage, setAiStatusMessage] = useState('');

  // Refs
  const ownedDiskUrlsRef = useRef([]);
  const animationFrameRef = useRef(null);

  // Compute Total Timeline Duration
  const totalDuration = Math.max(
    0,
    ...tracks.flatMap((t) => (t.clips || []).map((c) => (c.startTime || 0) + (c.duration || 0)))
  );

  // Flattened clip map for components that key clips by id (MultiTrackTimeline,
  // PreviewCanvas). Each clip carries its owning trackId so drag/trim callbacks
  // can report which track moved.
  const clips = useMemo(() => {
    const map = {};
    for (const track of tracks) {
      for (const clip of track.clips || []) {
        map[clip.id] = { ...clip, trackId: track.id };
      }
    }
    return map;
  }, [tracks]);

  // Get Currently Selected Clip
  const selectedClip = tracks
    .flatMap((t) => t.clips || [])
    .find((c) => c.id === selectedClipId) || null;

  useEffect(() => {
    if (!selectedClip) return;
    setClipSpeed(Number(selectedClip.speed) > 0 ? Number(selectedClip.speed) : 1.0);
    setIsReverse(Boolean(selectedClip.reversed));
  }, [selectedClipId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Active video clip at current playhead time (respecting track & clip visibility).
  const visibleVideoClips = tracks
    .filter((t) => (t.type === 'video' || t.id === 'track-video') && t.visible !== false)
    .flatMap((t) => (t.clips || []).filter((c) => c.visible !== false));

  const currentVideoClip =
    visibleVideoClips.find((c) => currentTime >= c.startTime && currentTime <= c.startTime + (c.duration || 0)) ||
    visibleVideoClips[0] ||
    null;

  // Revoke any disk object URLs on unmount
  useEffect(() => {
    return () => {
      ownedDiskUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      ownedDiskUrlsRef.current = [];
    };
  }, []);

  // Playback Loop Animation Frame
  useEffect(() => {
    let lastTime = performance.now();

    const updatePlayhead = (now) => {
      if (isPlaying && !isFreezeFrame) {
        const delta = (now - lastTime) / 1000;
        const activeSpeed = Number(currentVideoClip?.speed) > 0 ? Number(currentVideoClip.speed) : clipSpeed;
        setCurrentTime((prev) => {
          const next = prev + delta * activeSpeed;
          if (next >= totalDuration) {
            if (isLooping) return 0;
            setIsPlaying(false);
            return totalDuration;
          }
          return next;
        });
      }
      lastTime = now;
      animationFrameRef.current = requestAnimationFrame(updatePlayhead);
    };

    animationFrameRef.current = requestAnimationFrame(updatePlayhead);
    return () => cancelAnimationFrame(animationFrameRef.current);
  }, [isPlaying, isFreezeFrame, isLooping, clipSpeed, currentVideoClip?.speed, totalDuration]);

  // Toggle Play / Pause
  const handleTogglePlay = () => {
    setIsPlaying((prev) => !prev);
  };

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Don't trigger if user is typing in input or contentEditable
      if (e.defaultPrevented || e.repeat) return;
      const active = document.activeElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(active?.tagName) || active?.isContentEditable) return;
      if (active?.closest?.('button, a, [role="button"], [role="slider"], [role="menuitem"], [aria-modal]')) return;
      if (isExportModalOpen || isRecordModalOpen || isMediaDrawerOpen || isLayersPanelOpen) return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === 'KeyK') {
        e.preventDefault();
        setIsPlaying(false);
      } else if (e.code === 'KeyJ') {
        e.preventDefault();
        setCurrentTime((t) => Math.max(0, t - 2));
      } else if (e.code === 'KeyL') {
        e.preventDefault();
        setCurrentTime((t) => Math.min(totalDuration, t + 2));
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        setIsMagnetSnap((value) => !value);
      } else if (e.code === 'KeyS') {
        e.preventDefault();
        handleSplitClip();
      } else if (e.code === 'Delete' || e.code === 'Backspace') {
        if (selectedClipId) {
          e.preventDefault();
          handleDeleteClip();
        }
      } else if (e.code === 'Escape' && isLayersPanelOpen) {
        e.preventDefault();
        setIsLayersPanelOpen(false);
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // Handlers are intentionally excluded: every mutation that changes their
    // behaviour also changes selectedClipId/historyIndex, which rebinds this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, selectedClipId, historyIndex, totalDuration, isLayersPanelOpen, isExportModalOpen, isRecordModalOpen, isMediaDrawerOpen]);

  // Track & Clip Actions
  const handleSelectClip = (clipId) => {
    setSelectedClipId(clipId);
  };

  // Signature matches MultiTrackTimeline/PreviewCanvas: (trackId, clipId, updates).
  const handleUpdateClip = (trackId, clipId, updates) => {
    // Tolerate the legacy (clipId, updates) form used by in-screen controls.
    if (updates === undefined) {
      updates = clipId;
      clipId = trackId;
      trackId = null;
    }
    const commitHistory = updates?._commitHistory !== false;
    let cleanUpdates = updates;
    if (updates && typeof updates === 'object' && '_commitHistory' in updates) {
      const { _commitHistory: _omit, ...rest } = updates;
      cleanUpdates = rest;
    }
    const baseTracks = tracksRef.current || tracks;
    const hasPatch = cleanUpdates && Object.keys(cleanUpdates).length > 0;
    const newTracks = hasPatch
      ? baseTracks.map((track) => {
          if (trackId && track.id !== trackId) return track;
          if (!(track.clips || []).some((c) => c.id === clipId)) return track;
          return {
            ...track,
            clips: track.clips.map((clip) => (clip.id === clipId ? { ...clip, ...cleanUpdates } : clip)),
          };
        })
      : baseTracks;
    if (!hasPatch) return;
    if (!commitHistory) {
      tracksRef.current = newTracks;
      setTracks(newTracks);
      return;
    }
    pushHistory(newTracks);
  };

  const handleSplitClip = () => {
    if (!selectedClip) return;
    const clip = selectedClip;
    if (currentTime <= clip.startTime || currentTime >= clip.startTime + clip.duration) return;

    const firstDuration = currentTime - clip.startTime;
    const secondDuration = clip.duration - firstDuration;

    const firstClip = { ...clip, duration: firstDuration };
    const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
    const secondClip = {
      ...clip,
      id: `${clip.id}-split-${Date.now().toString().slice(-4)}`,
      startTime: currentTime,
      duration: secondDuration,
      trimStart: (Number(clip.trimStart) || 0) + firstDuration * speed,
      trimEnd: clip.trimEnd,
      title: `${clip.title} (Part 2)`,
    };

    const newTracks = tracksRef.current.map((track) => {
      if ((track.clips || []).some((c) => c.id === clip.id)) {
        return {
          ...track,
          clips: track.clips.flatMap((c) => (c.id === clip.id ? [firstClip, secondClip] : [c])),
        };
      }
      return track;
    });

    pushHistory(newTracks);
    setSelectedClipId(secondClip.id);
  };

  const handleDeleteClip = () => {
    if (!selectedClipId) return;
    const newTracks = tracksRef.current.map((track) => ({
      ...track,
      clips: (track.clips || []).filter((c) => c.id !== selectedClipId),
    }));
    pushHistory(newTracks);
    setSelectedClipId(null);
  };

  const handleDuplicateClip = () => {
    if (!selectedClip) return;
    const dupClip = {
      ...selectedClip,
      id: `${selectedClip.id}-copy-${Date.now().toString().slice(-4)}`,
      startTime: selectedClip.startTime + selectedClip.duration + 0.5,
      title: `${selectedClip.title} Copy`,
    };

    const newTracks = tracksRef.current.map((track) => {
      if ((track.clips || []).some((c) => c.id === selectedClip.id)) {
        return {
          ...track,
          clips: [...track.clips, dupClip],
        };
      }
      return track;
    });

    pushHistory(newTracks);
    setSelectedClipId(dupClip.id);
  };

  // Add Items to Tracks
  const handleAddTextClip = (textData) => {
    const newClip = {
      id: `text-${Date.now()}`,
      type: 'text',
      startTime: currentTime,
      duration: 5,
      text: textData.text,
      fontFamily: textData.fontFamily,
      color: textData.color,
      bgColor: textData.bgColor,
      fontSize: textData.fontSize,
      position: { x: 50, y: 50 },
    };

    const newTracks = tracksRef.current.map((t) => {
      if (t.id === 'track-text') {
        return { ...t, clips: [...(t.clips || []), newClip] };
      }
      return t;
    });

    pushHistory(newTracks);
    setSelectedClipId(newClip.id);
  };

  const handleAddStickerClip = (emoji) => {
    const newClip = {
      id: `sticker-${Date.now()}`,
      type: 'sticker',
      startTime: currentTime,
      duration: 4,
      emoji: emoji,
      position: { x: 50, y: 50 },
      scale: 1,
    };

    const newTracks = tracksRef.current.map((t) => {
      if (t.id === 'track-stickers') {
        return { ...t, clips: [...(t.clips || []), newClip] };
      }
      return t;
    });

    pushHistory(newTracks);
    setSelectedClipId(newClip.id);
  };

  const handleAddAudioClip = async (audioData) => {
    if (!isValidMediaDuration(audioData?.duration)) {
      toast.error('Could not read the audio duration. Try another file.');
      return;
    }
    // Real waveform from the actual audio bytes (Web Audio decode).
    const waveform = await analyzeAudioWaveform(audioData.url);
    const newClip = {
      id: `audio-${Date.now()}`,
      type: 'audio',
      startTime: currentTime,
      duration: Number(audioData.duration),
      title: audioData.title,
      url: audioData.url,
      volume: 100,
      waveform,
    };

    const newTracks = tracksRef.current.map((t) => {
      if (t.id === 'track-audio') {
        return { ...t, clips: [...(t.clips || []), newClip] };
      }
      return t;
    });

    pushHistory(newTracks);
    setSelectedClipId(newClip.id);
  };

  const handleAddMediaFromDisk = async (file) => {
    const url = URL.createObjectURL(file);
    ownedDiskUrlsRef.current.push(url);
    const isVideo = file.type.startsWith('video');
    const isAudio = file.type.startsWith('audio');

    if (isVideo) {
      // Real frame & duration from the user's own video.
      const [thumbnail, duration] = await Promise.all([
        captureVideoFrame(url),
        probeVideoDuration(url),
      ]);
      if (!isValidMediaDuration(duration)) {
        toast.error('Could not read the video duration. Try another file.');
        return;
      }
      const newClip = {
        id: `video-${Date.now()}`,
        type: 'video',
        startTime: currentTime,
        duration,
        title: file.name,
        url: url,
        thumbnail,
        volume: 100,
      };
      const newTracks = tracksRef.current.map((t) =>
        t.id === 'track-video' ? { ...t, clips: [...(t.clips || []), newClip] } : t
      );
      pushHistory(newTracks);
      setSelectedClipId(newClip.id);
    } else if (isAudio) {
      const duration = await probeAudioDuration(url);
      handleAddAudioClip({ title: file.name, url: url, duration });
    } else {
      try { URL.revokeObjectURL(url); } catch (error) { logIgnored('VideoEditorScreen:revoke-unsupported-import')(error); }
      ownedDiskUrlsRef.current = ownedDiskUrlsRef.current.filter((owned) => owned !== url);
      toast.error('Images are not supported as video-editor clips yet. Import video or audio.');
    }
  };

  // Load media passed from CreatePost or other screens via router state
  useEffect(() => {
    if (initialMediaLoaded.current) return;
    if (location.state?.videoFile) {
      initialMediaLoaded.current = true;
      handleAddMediaFromDisk(location.state.videoFile);
      if (location.state.title) setProjectName(location.state.title);
    } else if (location.state?.videoUrl) {
      initialMediaLoaded.current = true;
      const url = location.state.videoUrl;
      const title = location.state.title || 'Imported Video';
      (async () => {
        const [thumbnail, duration] = await Promise.all([
          captureVideoFrame(url),
          probeVideoDuration(url),
        ]);
        if (!isValidMediaDuration(duration)) {
          toast.error('Could not read the video duration for this clip.');
          return;
        }
        const newClip = {
          id: `video-${Date.now()}`,
          type: 'video',
          startTime: 0,
          duration,
          title,
          url,
          thumbnail,
          volume: 100,
        };
        const newTracks = tracksRef.current.map((t) =>
          t.id === 'track-video' ? { ...t, clips: [...(t.clips || []), newClip] } : t
        );
        pushHistory(newTracks);
        setSelectedClipId(newClip.id);
        if (location.state.title) setProjectName(location.state.title);
      })();
    } else if (location.state?.script?.rawScriptText) {
      initialMediaLoaded.current = true;
      const lines = location.state.script.rawScriptText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 8);
      if (lines.length > 0) {
        const scriptClips = lines.map((line, i) => ({
          id: `script-${Date.now()}-${i}`,
          type: 'text',
          startTime: i * 4,
          duration: 3.8,
          text: line.slice(0, 90),
          fontFamily: 'Plus Jakarta Sans',
          color: '#FFFFFF',
          bgColor: 'rgba(3, 7, 27, 0.72)',
          fontSize: 24,
          position: { x: 50, y: 80 },
        }));
        const nextTracks = tracksRef.current.map((t) =>
          t.id === 'track-text' ? { ...t, clips: [...(t.clips || []), ...scriptClips] } : t
        );
        pushHistory(nextTracks);
        if (location.state.script.title) setProjectName(location.state.script.title.slice(0, 48));
        toast.success(`Loaded ${scriptClips.length} script cues onto Text Track.`);
      }
    }
    // One-shot import guarded by initialMediaLoaded; handlers must not rebind it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  // AI Copilot Actions (real Web Audio + Gemini API pipeline)
  const handleApplyAITool = async (toolId) => {
    setIsProcessingAI(true);
    try {
      const targetClip =
        selectedClip ||
        currentVideoClip ||
        tracks.flatMap((t) => t.clips || []).find((c) => c.url);

      if (toolId === 'captions') {
        setAiStatusMessage('Extracting audio & transcribing speech...');
        if (!targetClip?.url) {
          toast.error('Add a video or audio clip to the timeline first.');
          return;
        }
        const resp = await fetch(targetClip.url);
        if (!resp.ok) throw new Error('Could not read clip audio.');
        const blob = await resp.blob();
        const audioBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const result = String(reader.result || '');
            resolve(result.includes(',') ? result.split(',')[1] : result);
          };
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        const { default: aiStudioService } = await import('../../services/aiStudioService');
        const transcript = await aiStudioService.transcribeAudio({
          audioBase64,
          mimeType: blob.type || 'video/webm',
        });
        if (!transcript?.text && !(transcript?.segments?.length > 0)) {
          toast.error('No speech detected or transcription unavailable.');
          return;
        }
        // Synced captions need real timestamps. Inventing a 3-second cadence
        // produces subtitles that drift away from the speech.
        const segments = (transcript.segments || []).filter((seg) =>
          Number.isFinite(Number(seg?.startSec))
          && Number.isFinite(Number(seg?.endSec))
          && String(seg?.text || '').trim()
        );
        if (segments.length === 0) {
          toast.error('Transcription returned no timestamps, so synced captions are unavailable.');
          return;
        }
        const captionClips = segments.map((seg, idx) => ({
          id: `caption-${Date.now()}-${idx}`,
          type: 'text',
          startTime: Number(seg.startSec),
          duration: Math.max(1.2, Number(seg.endSec) - Number(seg.startSec)),
          text: String(seg.text || '').trim(),
          fontFamily: 'Plus Jakarta Sans',
          color: '#FFFFFF',
          bgColor: 'rgba(3, 7, 27, 0.78)',
          fontSize: 26,
          position: { x: 50, y: 84 },
        }));
        const nextTracks = tracksRef.current.map((t) =>
          t.id === 'track-text' ? { ...t, clips: [...(t.clips || []), ...captionClips] } : t
        );
        pushHistory(nextTracks);
        toast.success(`Generated ${captionClips.length} synced subtitle clips.`);
        return;
      }

      if (toolId === 'smart_cut') {
        setAiStatusMessage('Scanning waveform energy to cut silent dead air...');
        if (!targetClip?.url) {
          toast.error('Select a video or audio clip first.');
          return;
        }
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) throw new Error('Web Audio API unavailable.');
        const resp = await fetch(targetClip.url);
        const arr = await resp.arrayBuffer();
        const tmpCtx = new AudioCtx();
        let audioBuffer;
        try {
          audioBuffer = await tmpCtx.decodeAudioData(arr);
        } finally {
          tmpCtx.close().catch(logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:692'));
        }
        const samples = audioBuffer.getChannelData(0);
        const winSize = Math.max(1, Math.floor(audioBuffer.sampleRate * 0.1)); // 100ms windows
        const silenceThreshold = 0.014;
        const segments = [];
        let speechStart = null;
        let silenceCount = 0;

        for (let i = 0; i < samples.length; i += winSize) {
          let sumSq = 0;
          const end = Math.min(samples.length, i + winSize);
          for (let j = i; j < end; j++) sumSq += samples[j] * samples[j];
          const rms = Math.sqrt(sumSq / (end - i));
          const tSec = i / audioBuffer.sampleRate;

          if (rms >= silenceThreshold) {
            if (speechStart === null) speechStart = Math.max(0, tSec - 0.1);
            silenceCount = 0;
          } else if (speechStart !== null) {
            silenceCount += 0.1;
            if (silenceCount >= 0.45) {
              segments.push({ start: speechStart, end: tSec - 0.25 });
              speechStart = null;
              silenceCount = 0;
            }
          }
        }
        if (speechStart !== null) {
          segments.push({ start: speechStart, end: audioBuffer.duration });
        }
        if (segments.length <= 1) {
          toast.info('No extended silences (>0.45s) detected in this clip.');
          return;
        }
        let cursor = targetClip.startTime || 0;
        const cutClips = segments
          .filter((seg) => seg.end - seg.start >= 0.35)
          .map((seg, idx) => {
            const dur = Math.max(0.4, seg.end - seg.start);
            const piece = {
              ...targetClip,
              id: `${targetClip.id}-cut-${idx}-${Date.now().toString().slice(-4)}`,
              startTime: cursor,
              duration: Number(dur.toFixed(2)),
              trimStart: Number(seg.start.toFixed(2)),
              title: `${targetClip.title || 'Clip'} #${idx + 1}`,
            };
            cursor += piece.duration;
            return piece;
          });
        const nextTracks = tracksRef.current.map((t) =>
          (t.clips || []).some((c) => c.id === targetClip.id)
            ? { ...t, clips: t.clips.flatMap((c) => (c.id === targetClip.id ? cutClips : [c])) }
            : t
        );
        pushHistory(nextTracks);
        toast.success(`Trimmed dead air into ${cutClips.length} clean segments.`);
        return;
      }

      if (toolId === 'enhance') {
        setAiStatusMessage('Calibrating visual contrast & color punch...');
        setAdjustments((prev) => ({
          ...prev,
          brightness: 104,
          contrast: 112,
          saturate: 118,
        }));
        toast.success('Calibrated studio grading applied.');
        return;
      }

      toast.info('Subject rotoscoping requires server WebCodecs pipeline.');
    } catch (err) {
      toast.error(err?.message || 'Tool processing failed.');
    } finally {
      setIsProcessingAI(false);
      setAiStatusMessage('');
    }
  };

  // Adjustment Controls
  const handleUpdateAdjustment = (param, val) => {
    setAdjustments((prev) => ({ ...prev, [param]: val }));
  };

  // Layers panel view model — one row per clip (video/text/sticker/audio).
  const layers = useMemo(
    () => tracks.flatMap((t) => (t.clips || []).map((c) => ({ ...c, type: c.type || t.type }))),
    [tracks]
  );

  const handleSelectLayer = (layerId) => {
    setSelectedClipId(layerId);
  };

  const handleToggleLayerVisibility = (layerId) => {
    const next = tracksRef.current.map((t) => ({
      ...t,
      clips: (t.clips || []).map((c) => (c.id === layerId ? { ...c, visible: c.visible === false } : c)),
    }));
    pushHistory(next);
  };

  const handleToggleLayerLock = (layerId) => {
    const next = tracksRef.current.map((t) => ({
      ...t,
      clips: (t.clips || []).map((c) => (c.id === layerId ? { ...c, locked: !c.locked } : c)),
    }));
    pushHistory(next);
  };

  const handleDeleteLayer = (layerId) => {
    const next = tracksRef.current.map((t) => ({ ...t, clips: (t.clips || []).filter((c) => c.id !== layerId) }));
    pushHistory(next);
    if (selectedClipId === layerId) setSelectedClipId(null);
  };

  const handleDuplicateLayer = (layerId) => {
    const next = tracksRef.current.map((t) => {
      const clip = (t.clips || []).find((c) => c.id === layerId);
      if (!clip) return t;
      const copy = {
        ...clip,
        id: `${clip.id}-copy-${Date.now().toString().slice(-4)}`,
        startTime: (clip.startTime || 0) + (clip.duration || 0) + 0.5,
      };
      return { ...t, clips: [...t.clips, copy] };
    });
    pushHistory(next);
  };

  const handleMoveLayer = (layerId, direction) => {
    const next = tracksRef.current.map((t) => {
      const arr = t.clips || [];
      const i = arr.findIndex((c) => c.id === layerId);
      if (i < 0) return t;
      const j = i + direction;
      if (j < 0 || j >= arr.length) return t;
      const copy = [...arr];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return { ...t, clips: copy };
    });
    pushHistory(next);
  };

  const handleAddTrack = () => {
    const id = `track-custom-${Date.now().toString().slice(-5)}`;
    const next = [
      ...tracks,
      { id, name: `Track ${tracksRef.current.length + 1}`, type: 'video', visible: true, locked: false, muted: false, icon: 'Video', clips: [] },
    ];
    pushHistory(next);
  };

  const handleToggleTrackVisibility = (trackId) => {
    pushHistory(tracksRef.current.map((t) => (t.id === trackId ? { ...t, visible: t.visible === false } : t)));
  };

  const handleToggleTrackLock = (trackId) => {
    pushHistory(tracksRef.current.map((t) => (t.id === trackId ? { ...t, locked: !t.locked } : t)));
  };

  // Persist the current project snapshot so it survives a reload. Clip media
  // that came from `URL.createObjectURL` is session-scoped, so a reloaded
  // project keeps its edit structure but may need its media re-added.
  const handleSaveProject = async () => {
    const projectId = currentProjectId || `project-${Date.now()}`;
    const ownerUid = resolveActiveProjectOwnerUid();
    let persisted;
    try {
      persisted = await persistTracksMedia(tracksRef.current, projectId);
    } catch (error) {
      __log.warn('Video project media persistence failed', error?.message);
      toast.error('Could not save the project media. Browser storage is unavailable or full.');
      return;
    }
    const snapshot = {
      id: projectId,
      ownerUid: ownerUid || null,
      name: projectName,
      resolution: selectedResolution,
      tracks: persisted.tracks,
      mediaKeys: persisted.keys,
      // Real save time; the header derives the relative label. A stored
      // display string ("Just now") went stale on reload and claimed a
      // project saved days ago was just saved.
      updatedAt: new Date().toISOString(),
    };
    const existing = savedProjects.filter((project) => project.id !== projectId);
    const next = [snapshot, ...existing].slice(0, 10);
    const dropped = existing.slice(9);
    const storageKey = storeCorruptRef.current
      ? `${getProjectsStorageKey(ownerUid)}_recovered_${Date.now()}`
      : getProjectsStorageKey(ownerUid);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch (e) {
      __log.warn('Video project save failed', e?.message);
      for (const key of persisted.keys || []) {
        localforage.removeItem(key).catch((err) => logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:rollbackSavedProjectMedia', err));
      }
      toast.error('Could not save the project. Browser storage is full or unavailable.');
      return;
    }
    setCurrentProjectId(projectId);
    setSavedProjects(next);
    setIsDirty(false);
    for (const project of dropped) {
      for (const key of project.mediaKeys || []) {
        localforage.removeItem(key).catch((err) => logIgnored('src/screens/VideoEditor/VideoEditorScreen.jsx:dropProjectMedia', err));
      }
    }
    if (persisted.missing > 0) {
      toast.warning(`Project saved, but ${persisted.missing} local clip${persisted.missing === 1 ? '' : 's'} could not be stored.`);
    } else if (storeCorruptRef.current) {
      toast.success('Project saved to a recovery slot. The unreadable previous store was left untouched.');
    } else {
      toast.success('Project saved.');
    }
  };

  const handleNewProject = async () => {
    if (isDirty && !(await confirm({
      title: 'Discard unsaved changes?',
      description: 'Starting a new project will discard the current timeline edits.',
      confirmText: 'Discard',
      tone: 'danger',
    }))) return;
    for (const url of ownedDiskUrlsRef.current) {
      try { URL.revokeObjectURL(url); } catch (error) { logIgnored('VideoEditorScreen:revoke-new-project')(error); }
    }
    ownedDiskUrlsRef.current = [];
    setCurrentProjectId(null);
    setProjectName('Untitled Project');
    tracksRef.current = INITIAL_TRACKS;
    historyRef.current = [INITIAL_TRACKS];
    historyIndexRef.current = 0;
    setTracks(INITIAL_TRACKS);
    setHistory([INITIAL_TRACKS]);
    setHistoryIndex(0);
    setSelectedClipId(null);
    setCurrentTime(0);
    setIsPlaying(false);
    setFilterId('none');
    setActiveEffect('none');
    setActiveTransition('fade');
    setClipSpeed(1.0);
    setIsReverse(false);
    setIsFreezeFrame(false);
    setStabilizeMode('off');
    setIsDirty(false);
    handleResetAdjustments();
  };

  const handleLoadProject = async (project) => {
    if (!project?.tracks) return;
    if (isDirty && !(await confirm({
      title: 'Discard unsaved changes?',
      description: 'Loading this project will discard the current timeline edits.',
      confirmText: 'Discard',
      tone: 'danger',
    }))) return;
    for (const url of ownedDiskUrlsRef.current) {
      try { URL.revokeObjectURL(url); } catch (error) { logIgnored('VideoEditorScreen:revoke-before-load')(error); }
    }
    ownedDiskUrlsRef.current = [];
    const hydrated = await hydrateTracksMedia(project.tracks);
    ownedDiskUrlsRef.current.push(...(hydrated.createdUrls || []));
    setCurrentProjectId(project.id || null);
    setProjectName(project.name || 'Untitled Project');
    tracksRef.current = hydrated.tracks;
    historyRef.current = [hydrated.tracks];
    historyIndexRef.current = 0;
    setTracks(hydrated.tracks);
    setHistory([hydrated.tracks]);
    setHistoryIndex(0);
    setSelectedClipId(null);
    setIsDirty(false);
    if (project.resolution) setSelectedResolution(project.resolution);
    if (hydrated.missing > 0) {
      toast.warning(`${hydrated.missing} clip${hydrated.missing === 1 ? '' : 's'} need their media re-added.`);
    }
  };

  const handleCloseEditor = async () => {
    if (isDirty && !(await confirm({
      title: 'Leave the editor?',
      description: 'Unsaved timeline edits will be discarded.',
      confirmText: 'Leave',
      tone: 'danger',
    }))) return;
    navigate(-1);
  };

  const handleResetAdjustments = () => {
    setAdjustments({
      brightness: 100,
      contrast: 100,
      saturate: 100,
      blur: 0,
      sepia: 0,
      hueRotate: 0,
      opacity: 100,
    });
  };

  return (
    <div className={`flex flex-col h-[100dvh] w-full overflow-hidden select-none font-sans arv-page`}>
      {/* 1. Studio Header */}
      <EditorHeader
        projectName={projectName}
        onProjectNameChange={setProjectName}
        onClose={handleCloseEditor}
        currentResolution={selectedResolution}
        onSelectResolution={setSelectedResolution}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={historyIndex > 0}
        canRedo={historyIndex < history.length - 1}
        onExportClick={() => setIsExportModalOpen(true)}
        onSaveProject={handleSaveProject}
        onNewProject={handleNewProject}
        savedProjects={savedProjects}
        onLoadProject={handleLoadProject}
      />

      {/* 2. Main Center Work Area (Preview Canvas + Optional Layers Drawer) */}
      <div className={`relative flex-1 min-h-0 flex overflow-hidden ${isDark ? 'bg-gradient-to-b from-[var(--arv-canvas)] via-[var(--arv-canvas-elevated)] to-[var(--arv-canvas)]' : 'bg-gradient-to-b from-[var(--arv-canvas)] via-[var(--arv-surface-inset)] to-[var(--arv-surface-secondary)]'}`}>
        {/* Center Preview Viewport */}
        <div className="flex-1 flex flex-col p-2 sm:p-3 relative overflow-hidden min-h-0">
          <PreviewCanvas
            mainVideoUrl={currentVideoClip?.url || null}
            clips={clips}
            tracks={tracks}
            selectedClipId={selectedClipId}
            onSelectClip={handleSelectClip}
            onUpdateClip={handleUpdateClip}
            aspectRatio={selectedResolution?.aspect || '16:9'}
            resolutionLabel={selectedResolution?.label || null}
            filterId={filterId}
            adjustments={adjustments}
            activeEffect={activeEffect}
            isPlaying={isPlaying}
            onTogglePlay={handleTogglePlay}
            currentTime={currentTime}
            duration={totalDuration}
            onSeek={setCurrentTime}
            isLooping={isLooping}
            onToggleLoop={() => setIsLooping((v) => !v)}
            volume={volume}
            onVolumeChange={setVolume}
            isMuted={isMuted}
            onToggleMute={() => setIsMuted((v) => !v)}
            onStepFrame={(dir) => setCurrentTime((t) => Math.max(0, Math.min(totalDuration, t + dir / 30)))}
            layerOpacity={layerOpacity}
            stabilizeMode={stabilizeMode}
            isFreezeFrame={isFreezeFrame}
          />
          <button
            type="button"
            onClick={() => setIsLayersPanelOpen((v) => !v)}
            aria-expanded={isLayersPanelOpen}
            title="Toggle layers panel"
            className={`absolute top-4 right-4 z-40 flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-full text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              blurEnabled ? 'backdrop-blur' : ''
            } ${
              isLayersPanelOpen
                ? 'border-transparent text-onmedia shadow-lg'
                : isDark
                  ? 'bg-black/55 border-white/20 text-arv-ink-muted hover:bg-black/75'
                  : 'bg-white/95 border-arv-line text-arv-ink hover:bg-white shadow-sm'
            }`}
            style={isLayersPanelOpen ? { background: BRAND_GRADIENT } : undefined}
          >
            <LayersIcon className="w-3.5 h-3.5" />
            Layers
          </button>
        </div>

        {/* Floating / Docked Layers Manager Panel */}
        <AnimatePresence>
          {isLayersPanelOpen && (
            <motion.div
              initial={motionEnabled ? { x: 280, opacity: 0 } : false}
              animate={{ x: 0, opacity: 1 }}
              exit={motionEnabled ? { x: 280, opacity: 0 } : undefined}
              transition={motionEnabled ? { type: 'spring', damping: 25, stiffness: 200 } : { duration: 0 }}
              className={`absolute right-0 top-0 bottom-0 z-30 w-72 sm:w-80 p-3 border-l shadow-2xl ${
                blurEnabled ? 'backdrop-blur' : ''
              } ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/10' : 'bg-white/95 border-arv-line'}`}
            >
              <LayersPanel
                layers={layers}
                selectedLayerId={selectedClipId}
                onSelectLayer={handleSelectLayer}
                onAddLayer={handleAddTrack}
                onToggleVisibility={handleToggleLayerVisibility}
                onToggleLock={handleToggleLayerLock}
                onDeleteLayer={handleDeleteLayer}
                onDuplicateLayer={handleDuplicateLayer}
                onMoveLayer={handleMoveLayer}
                opacity={layerOpacity}
                onOpacityChange={setLayerOpacity}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 3. Timeline Toolbar (Timecode, Undo, Redo, Magnet, Split, Delete, Zoom) */}
      <div className={`px-3 sm:px-4 py-1.5 border-t ${isDark ? 'bg-arv-canvas border-white/10' : 'bg-white border-arv-line'}`}>
        <TimelineToolbar
          canUndo={historyIndex > 0}
          canRedo={historyIndex < history.length - 1}
          onUndo={handleUndo}
          onRedo={handleRedo}
          hasSelection={Boolean(selectedClipId)}
          zoomLevel={zoomLevel}
          onZoomChange={setZoomLevel}
          isMagnetOn={isMagnetSnap}
          onToggleMagnet={() => setIsMagnetSnap(!isMagnetSnap)}
          onSplit={handleSplitClip}
          onDelete={handleDeleteClip}
          onDuplicate={handleDuplicateClip}
        />
      </div>

      {/* 4. Multi-Track Timeline (Text, Stickers, Video Clips, Audio Waveforms) */}
      <div className={`h-44 sm:h-52 border-t border-b overflow-hidden relative ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/10' : 'bg-arv-canvas border-arv-line'}`}>
        <MultiTrackTimeline
          tracks={tracks}
          clips={clips}
          currentTime={currentTime}
          duration={totalDuration}
          zoomLevel={zoomLevel}
          isMagnetOn={isMagnetSnap}
          selectedClipId={selectedClipId}
          onSelectClip={handleSelectClip}
          onSeek={setCurrentTime}
          onUpdateClip={handleUpdateClip}
          onAddTrack={handleAddTrack}
          onToggleTrackVisibility={handleToggleTrackVisibility}
          onToggleTrackLock={handleToggleTrackLock}
        />
      </div>

      {/* 5. Horizontal Action Ribbon (Trim, Split, Transition, Filters, Adjust, Audio, Text, Stickers, AI...) */}
      <div className={`px-3 sm:px-4 py-1.5 border-b ${isDark ? 'bg-arv-canvas border-white/10' : 'bg-white border-arv-line'}`}>
        <ActionRibbon
          activeTool={activeTool}
          onSelectTool={setActiveTool}
        />
      </div>

      {/* 6. Context-Sensitive Sub Panel (Trim Subpanel vs Filter/Adjust/Text/Audio Panel) */}
      <div className={`px-3 sm:px-4 py-2 min-h-[100px] max-h-48 overflow-y-auto ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)]' : 'bg-arv-canvas'}`}>
        {activeTool === 'trim' || activeTool === 'split' ? (
          <TrimSubPanel
            selectedClip={selectedClip}
            activeSubAction={activeSubAction}
            onSelectSubAction={(sub) => {
              setActiveSubAction(sub);
              if (sub === 'split') handleSplitClip();
              if (sub === 'delete') handleDeleteClip();
            }}
            startTime={selectedClip ? selectedClip.startTime : 0}
            endTime={selectedClip ? selectedClip.startTime + selectedClip.duration : 0}
            duration={selectedClip ? selectedClip.duration : 0}
            onStartTimeChange={(newStart, opts) => {
              if (selectedClip) {
                const newDuration = Math.max(0.5, (selectedClip.startTime + selectedClip.duration) - newStart);
                const speed = Number(selectedClip.speed) > 0 ? Number(selectedClip.speed) : 1;
                handleUpdateClip(selectedClip.id, {
                  startTime: newStart,
                  duration: newDuration,
                  trimStart: Math.max(0, (Number(selectedClip.trimStart) || 0) + (newStart - selectedClip.startTime) * speed),
                  ...(opts?.commitHistory === false ? { _commitHistory: false } : {}),
                });
              }
            }}
            onEndTimeChange={(newEnd, opts) => {
              if (selectedClip) {
                const speed = Number(selectedClip.speed) > 0 ? Number(selectedClip.speed) : 1;
                const maxDuration = selectedClip.trimEnd
                  ? Math.max(0.5, (selectedClip.trimEnd - (selectedClip.trimStart || 0)) / speed)
                  : Number.MAX_SAFE_INTEGER;
                const newDuration = Math.max(0.5, Math.min(maxDuration, newEnd - selectedClip.startTime));
                handleUpdateClip(selectedClip.id, {
                  duration: newDuration,
                  ...(opts?.commitHistory === false ? { _commitHistory: false } : {}),
                });
              }
            }}
            speed={clipSpeed}
            onSpeedChange={(spd) => {
              setClipSpeed(spd);
              if (selectedClipId) {
                handleUpdateClip(selectedClipId, { speed: spd });
              }
            }}
            isReverse={isReverse}
            onToggleReverse={() => {
              const nextRev = !isReverse;
              setIsReverse(nextRev);
              if (selectedClipId) {
                handleUpdateClip(selectedClipId, { reversed: nextRev });
              }
            }}
            isFreezeFrame={isFreezeFrame}
            onToggleFreezeFrame={() => setIsFreezeFrame(!isFreezeFrame)}
            isRippleEdit={isRippleEdit}
            onToggleRippleEdit={() => setIsRippleEdit(!isRippleEdit)}
            snapMode={snapMode}
            onSelectSnapMode={setSnapMode}
          />
        ) : (
          <ToolPanels
            activeTool={activeTool}
            filterId={filterId}
            onSelectFilter={setFilterId}
            adjustments={adjustments}
            onUpdateAdjustment={handleUpdateAdjustment}
            onResetAdjustments={handleResetAdjustments}
            transitionId={activeTransition}
            onSelectTransition={setActiveTransition}
            activeEffect={activeEffect}
            onSelectEffect={setActiveEffect}
            onAddTextClip={handleAddTextClip}
            onAddStickerClip={handleAddStickerClip}
            onAddAudioClip={handleAddAudioClip}
            onApplyAITool={handleApplyAITool}
            isProcessingAI={isProcessingAI}
            aiStatusMessage={aiStatusMessage}
            playbackSpeed={clipSpeed}
            onSpeedChange={(spd) => {
              setClipSpeed(spd);
              if (selectedClipId) {
                handleUpdateClip(selectedClipId, { speed: spd });
              }
            }}
            isReverse={isReverse}
            onToggleReverse={() => {
              const nextRev = !isReverse;
              setIsReverse(nextRev);
              if (selectedClipId) {
                handleUpdateClip(selectedClipId, { reversed: nextRev });
              }
            }}
            selectedResolution={selectedResolution}
            onSelectResolution={setSelectedResolution}
            stabilizeMode={stabilizeMode}
            onSelectStabilizeMode={setStabilizeMode}
          />
        )}
      </div>

      {/* 7. Bottom Navigation & Action Bar (Media, Music, Big + Button, Record, Voiceover) */}
      <BottomBar
        onOpenMedia={() => setIsMediaDrawerOpen(true)}
        onOpenMusic={() => {
          setActiveTool('audio');
        }}
        onAddMediaClick={handleAddMediaFromDisk}
        onOpenRecord={() => {
          setRecordMode('record');
          setIsRecordModalOpen(true);
        }}
        onOpenVoiceover={() => {
          setRecordMode('voiceover');
          setIsRecordModalOpen(true);
        }}
      />

      {/* 8. Modals & Overlays */}
      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        projectName={projectName}
        duration={totalDuration}
        currentResolution={selectedResolution}
        tracks={tracks}
        filterId={filterId}
        adjustments={adjustments}
        activeEffect={activeEffect}
        layerOpacity={layerOpacity}
        stabilizeMode={stabilizeMode}
        isMuted={isMuted}
        volume={volume}
        returnTo={location.state?.returnTo || null}
        draftId={location.state?.draftId || null}
        mediaId={location.state?.mediaId || null}
      />

      <RecordVoiceModal
        isOpen={isRecordModalOpen}
        onClose={() => setIsRecordModalOpen(false)}
        mode={recordMode}
        onAddRecordedClip={(clip) => {
          if (clip.type === 'video') {
            const addRecordedClip = async () => {
              if (clip.url) ownedDiskUrlsRef.current.push(clip.url);
              const thumbnail = await captureVideoFrame(clip.url);
              if (!thumbnail) {
                toast.error('Could not decode a frame from the recording. Record again or import a file.');
                return;
              }
              const newClip = {
                id: `video-rec-${Date.now()}`,
                type: 'video',
                startTime: currentTime,
                duration: clip.duration,
                title: clip.title,
                url: clip.url,
                thumbnail,
                volume: 100,
              };
              const newTracks = tracksRef.current.map((t) =>
                t.id === 'track-video' ? { ...t, clips: [...(t.clips || []), newClip] } : t
              );
              pushHistory(newTracks);
              setSelectedClipId(newClip.id);
            };
            void addRecordedClip();
          } else {
            if (clip.url) ownedDiskUrlsRef.current.push(clip.url);
            void handleAddAudioClip({
              title: clip.title,
              url: clip.url,
              duration: clip.duration,
            });
          }
        }}
      />

      <MediaDrawer
        isOpen={isMediaDrawerOpen}
        onClose={() => setIsMediaDrawerOpen(false)}
        onAddMedia={(media) => {
          if (media.type === 'video') {
            if (!isValidMediaDuration(media.duration)) {
              toast.error('Could not read the video duration for this clip.');
              return;
            }
            const newClip = {
              id: `video-stock-${Date.now()}`,
              type: 'video',
              startTime: currentTime,
              duration: Number(media.duration),
              title: media.title,
              url: media.url,
              thumbnail: media.thumbnail,
              volume: 100,
            };
            const newTracks = tracksRef.current.map((t) =>
              t.id === 'track-video' ? { ...t, clips: [...(t.clips || []), newClip] } : t
            );
            pushHistory(newTracks);
            setSelectedClipId(newClip.id);
          } else {
            handleAddAudioClip(media);
          }
        }}
      />
    </div>
  );
}
