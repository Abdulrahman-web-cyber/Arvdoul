// src/screens/AudioEditor/AudioEditorScreen.jsx
//
// Multitrack editor backed by the Web Audio graph in ./audioEngine.
// Supports local audio import, live microphone recording via MediaRecorder,
// parametric EQ, pan/gain mixing, and offline WAV mixdown export / Post handoff.

import { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Upload, Mic, Square, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { cn } from '../../lib/utils';
import { tokens } from '../../design-system/tokens.js';
import StudioHeader from './components/StudioHeader';
import MultiTrackConsole from './components/MultiTrackConsole';
import TransportBar from './components/TransportBar';
import EqualizerModule from './components/EqualizerModule';
import ClipInspectorModule from './components/ClipInspectorModule';
import BottomStudioNav from './components/BottomStudioNav';
import { audioStudioEngine } from './audioEngine';
import { getPresetBands, DEFAULT_EQ_PRESET } from './audioPresets';
import audioEditorService from '../../services/audioEditorService.js';
import { logIgnored } from '../../utils/logIgnored.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const createUid = (prefix) => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID()}`;
    }
  } catch (error) { logIgnored('src/screens/AudioEditor/AudioEditorScreen.jsx:31')(error); /* fall through */ }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
};

const createEmptyTrack = (index) => ({
  id: createUid(`track_${index}`),
  name: `Track ${index + 1}`,
  color: '#00C4FF',
  volume: 0,
  pan: 0,
  muted: false,
  solo: false,
  locked: false,
  clips: [],
});

const getPlaybackTopologySignature = (tracks) =>
  (tracks || [])
    .map((t) =>
      `${t.id}:${(t.clips || [])
        .map((c) => `${c.id}@${c.start}:${c.duration}:${c.trimStart || 0}:${Boolean(c.reversed)}:${c.fadeStart || 0}:${c.fadeEnd || 0}:${Boolean(c.buffer)}`)
        .join(',')}`
    )
    .join('|');

function computeWaveformPeaks(audioBuffer, samples = 240) {
  if (!audioBuffer) return [];
  const data = audioBuffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(data.length / samples));
  const peaks = [];
  for (let i = 0; i < samples; i += 1) {
    let min = 1;
    let max = -1;
    const start = i * blockSize;
    const end = Math.min(data.length, start + blockSize);
    for (let j = start; j < end; j += 1) {
      const value = data[j];
      if (value < min) min = value;
      if (value > max) max = value;
    }
    peaks.push({ min: min === 1 ? 0 : min, max: max === -1 ? 0 : max });
  }
  return peaks;
}

export default function AudioEditorScreen() {
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [projectName, setProjectName] = useState(location.state?.title || 'Untitled Audio Session');
  const [tracks, setTracks] = useState([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [tempo, setTempo] = useState(128);
  const [isLooping, setIsLooping] = useState(false);
  const [isMetronome, setIsMetronome] = useState(false);
  const [selectedClip, setSelectedClip] = useState(null);
  const [sourceLoaded, setSourceLoaded] = useState(false);
  const [sourceError, setSourceError] = useState(null);
  const [eqBands, setEqBands] = useState(() => getPresetBands(DEFAULT_EQ_PRESET));
  const [eqEnabled, setEqEnabled] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Mic Recording & Project Settings Modal state
  const [isRecording, setIsRecording] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const settingsDialog = useDialogA11y({ open: showSettingsModal, onClose: () => setShowSettingsModal(false) });
  const [sampleRate, setSampleRate] = useState(48000);
  const [masterVolume, setMasterVolume] = useState(0.85);
  const mediaRecorderRef = useRef(null);
  const micStreamRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const audioInputRef = useRef(null);
  const eqSectionRef = useRef(null);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;

  const [history, setHistory] = useState([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyRef = useRef([]);
  historyRef.current = history;
  const historyIndexRef = useRef(-1);
  historyIndexRef.current = historyIndex;
  const rafRef = useRef(null);
  const positionRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  // Load the handed-over source once. No source means an empty, honest project.
  useEffect(() => {
    const audioUrl = location.state?.audioUrl;
    if (!audioUrl) {
      const empty = [createEmptyTrack(0)];
      setTracks(empty);
      setHistory([empty]);
      setHistoryIndex(0);
      return undefined;
    }

    let cancelled = false;
    (async () => {
      try {
        const project = audioEditorService.createProject({
          name: location.state?.title || 'Recorded Audio',
          sourceTrackId: location.state?.trackId,
          sourceArtist: location.state?.artist,
        });
        const info = await audioEditorService.loadAudio(audioUrl);
        const peaks = audioEditorService.generateWaveform();
        if (cancelled) return;

        const track = {
          id: 'source_track',
          name: location.state?.title || 'Source Audio',
          color: tokens.color.brand.violet,
          volume: 0,
          pan: 0,
          muted: false,
          solo: false,
          locked: false,
          clips: [
            {
              id: project.id,
              start: 0,
              duration: info.duration,
              name: location.state?.title || 'Source Audio',
              fadeStart: 0,
              fadeEnd: 0,
              buffer: audioEditorService.audioBuffer,
              peaks,
            },
          ],
        };
        setTracks([track]);
        setHistory([[track]]);
        setHistoryIndex(0);
        setTotalDuration(info.duration);
        setSourceLoaded(true);
        toast.success(`Loaded ${info.duration.toFixed(1)}s of audio.`);
      } catch (err) {
        if (cancelled) return;
        setSourceError(err?.message || 'Could not decode the audio source.');
        setTracks([createEmptyTrack(0)]);
        toast.error('Could not decode the audio source.');
      }
    })();

    return () => { cancelled = true; };
  }, [location.state?.audioUrl, location.state?.title, location.state?.trackId, location.state?.artist]);

  // Keep the engine's EQ graph and master gain in sync
  useEffect(() => {
    audioStudioEngine.applyEq(eqBands, eqEnabled);
  }, [eqBands, eqEnabled]);

  useEffect(() => {
    audioStudioEngine.setVolume(masterVolume);
  }, [masterVolume]);

  // Cleanup recorder & mic tracks if component unmounts
  useEffect(() => {
    return () => {
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch (error) { logIgnored('src/screens/AudioEditor/AudioEditorScreen.jsx:196')(error);
        // ignore unmount cleanup
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((tr) => tr.stop());
        micStreamRef.current = null;
      }
      audioStudioEngine.dispose().catch(logIgnored('AudioEditorScreen:dispose-engine'));
      audioEditorService.destroy?.();
    };
  }, []);

  useEffect(() => {
    const onBeforeUnload = (event) => {
      const hasWork = tracksRef.current.some((track) => (track.clips || []).length > 0) || isRecording;
      if (!hasWork) return undefined;
      event.preventDefault();
      event.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isRecording]);

  const playbackTopology = getPlaybackTopologySignature(tracks);

  // Live gain/pan/mute/solo adjustments flow directly to Web Audio GainNodes without restarting playback
  useEffect(() => {
    if (isPlaying) {
      audioStudioEngine.updateLiveMix(tracks);
    }
  }, [tracks, isPlaying]);

  // Transport: restarts scheduled BufferSources only when play state, clock, or clip timing/reverse topology changes.
  useEffect(() => {
    if (!isPlaying) {
      cancelAnimationFrame(rafRef.current);
      return undefined;
    }

    audioStudioEngine.start({
      position: positionRef.current,
      tracks: tracksRef.current,
      duration: totalDuration,
      loop: isLooping,
      tempo,
      metronome: isMetronome,
    });

    const tick = () => {
      const position = audioStudioEngine.getPosition();
      positionRef.current = position;
      if (audioStudioEngine.hasReachedEnd()) {
        if (isLooping) {
          positionRef.current = 0;
          setCurrentTime(0);
          audioStudioEngine.stop();
          audioStudioEngine.start({
            position: 0, tracks: tracksRef.current, duration: totalDuration, loop: true, tempo, metronome: isMetronome,
          });
          rafRef.current = requestAnimationFrame(tick);
          return;
        }
        audioStudioEngine.stop();
        positionRef.current = totalDuration;
        setCurrentTime(totalDuration);
        setIsPlaying(false);
        return;
      }
      setCurrentTime(position);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafRef.current);
      audioStudioEngine.stop();
    };
  }, [isPlaying, playbackTopology, totalDuration, isLooping, tempo, isMetronome]);

  const handleTracksChange = useCallback((updater) => {
    const prev = tracksRef.current;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    tracksRef.current = next;
    const maxDur = next.reduce((acc, tr) => {
      const trackEnd = (tr.clips || []).reduce((m, c) => Math.max(m, (c.start || 0) + (c.duration || 0)), 0);
      return Math.max(acc, trackEnd);
    }, 0);
    const nextHistory = [...historyRef.current.slice(0, historyIndexRef.current + 1), next]
      .slice(-50);
    historyRef.current = nextHistory;
    historyIndexRef.current = nextHistory.length - 1;
    setTracks(next);
    setTotalDuration(maxDur);
    setHistory(nextHistory);
    setHistoryIndex(nextHistory.length - 1);
  }, []);

  const addDecodedBufferTrack = useCallback((decodedBuffer, label) => {
    const peaks = computeWaveformPeaks(decodedBuffer);
    const clipId = createUid('clip');
    const newClip = {
      id: clipId,
      start: 0,
      duration: decodedBuffer.duration,
      name: label,
      fadeStart: 0,
      fadeEnd: 0,
      volume: 0,
      pan: 0,
      reversed: false,
      buffer: decodedBuffer,
      peaks,
    };

    handleTracksChange((prev) => {
      const emptyTrack = prev.find((t) => !t.clips || t.clips.length === 0);
      if (emptyTrack) {
        return prev.map((t) =>
          t.id === emptyTrack.id
            ? { ...t, name: label.slice(0, 22), clips: [newClip] }
            : t
        );
      }
      return [
        ...prev,
        {
          id: createUid('track'),
          name: label.slice(0, 22),
          color: tokens.color.brand.blue,
          volume: 0,
          pan: 0,
          muted: false,
          solo: false,
          locked: false,
          clips: [newClip],
        },
      ];
    });

    setSourceLoaded(true);
    setSourceError(null);
    setSelectedClip(newClip);
    toast.success(`Added "${label}" (${decodedBuffer.duration.toFixed(1)}s)`);
  }, [handleTracksChange]);

  const handleImportAudioFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let tempCtx = null;
    try {
      await audioStudioEngine.resume();
      const ctx = audioStudioEngine.ctx || (tempCtx = new (window.AudioContext || window.webkitAudioContext)());
      const arrayBuf = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      addDecodedBufferTrack(decoded, file.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      toast.error(err?.message || 'Could not decode uploaded audio file.');
    } finally {
      if (tempCtx && typeof tempCtx.close === 'function') {
        tempCtx.close().catch(logIgnored('AudioEditorScreen:close-import-ctx'));
      }
      e.target.value = '';
    }
  };

  const handleToggleRecord = async () => {
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error('Microphone recording is not supported in this browser.');
      return;
    }

    let cancelled = false;
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelled || !mountedRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      micStreamRef.current = stream;
      recordedChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      recorder.onerror = () => {
        if (micStreamRef.current) {
          micStreamRef.current.getTracks().forEach((tr) => tr.stop());
          micStreamRef.current = null;
        }
        setIsRecording(false);
        toast.error('Microphone recording failed.');
      };
      recorder.onstop = async () => {
        mediaRecorderRef.current = null;
        stream.getTracks().forEach((tr) => tr.stop());
        if (!mountedRef.current) return;
        if (micStreamRef.current === stream) micStreamRef.current = null;
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size === 0) {
          toast.error('Recording produced no audio. Check the selected input device and try again.');
          return;
        }
        let tempCtx = null;
        try {
          await audioStudioEngine.resume();
          const ctx = audioStudioEngine.ctx || (tempCtx = new (window.AudioContext || window.webkitAudioContext)());
          const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
          addDecodedBufferTrack(decoded, `Mic Take ${tracksRef.current.length + 1}`);
        } catch {
          toast.error('Failed to decode microphone recording.');
        } finally {
          if (tempCtx && typeof tempCtx.close === 'function') {
            tempCtx.close().catch(logIgnored('AudioEditorScreen:close-record-ctx'));
          }
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      toast.info('Recording from microphone — tap Stop when finished.');
    } catch (error) {
      cancelled = true;
      if (stream) stream.getTracks().forEach((tr) => tr.stop());
      micStreamRef.current = null;
      mediaRecorderRef.current = null;
      setIsRecording(false);
      const name = error?.name;
      toast.error(
        name === 'NotAllowedError' ? 'Microphone permission was denied.'
          : name === 'NotFoundError' ? 'No microphone was found on this device.'
            : name === 'NotReadableError' ? 'The microphone is already in use by another app.'
              : 'Could not start microphone recording.'
      );
    }
  };

  const handleUndo = () => {
    if (historyIndex <= 0) return;
    const idx = historyIndex - 1;
    const snapshot = history[idx];
    const maxDur = (snapshot || []).reduce((acc, tr) => {
      const trackEnd = (tr.clips || []).reduce((m, c) => Math.max(m, (c.start || 0) + (c.duration || 0)), 0);
      return Math.max(acc, trackEnd);
    }, 0);
    setHistoryIndex(idx);
    historyIndexRef.current = idx;
    tracksRef.current = snapshot;
    setTracks(snapshot);
    setTotalDuration(maxDur);
    setSelectedClip((cur) => {
      if (!cur) return null;
      for (const tr of snapshot || []) {
        const match = (tr.clips || []).find((c) => c.id === cur.id);
        if (match) return match;
      }
      return null;
    });
  };

  const handleRedo = () => {
    if (historyIndex >= history.length - 1) return;
    const idx = historyIndex + 1;
    const snapshot = history[idx];
    const maxDur = (snapshot || []).reduce((acc, tr) => {
      const trackEnd = (tr.clips || []).reduce((m, c) => Math.max(m, (c.start || 0) + (c.duration || 0)), 0);
      return Math.max(acc, trackEnd);
    }, 0);
    setHistoryIndex(idx);
    historyIndexRef.current = idx;
    tracksRef.current = snapshot;
    setTracks(snapshot);
    setTotalDuration(maxDur);
    setSelectedClip((cur) => {
      if (!cur) return null;
      for (const tr of snapshot || []) {
        const match = (tr.clips || []).find((c) => c.id === cur.id);
        if (match) return match;
      }
      return null;
    });
  };

  const handleSeek = (time) => {
    const clamped = Math.max(0, Math.min(totalDuration, time));
    setCurrentTime(clamped);
    positionRef.current = clamped;
  };

  const handleSeekCommit = useCallback((time) => {
    const clamped = Math.max(0, Math.min(totalDuration, Number(time) || 0));
    setCurrentTime(clamped);
    positionRef.current = clamped;
    if (isPlaying) {
      audioStudioEngine.stop();
      audioStudioEngine.start({
        position: clamped,
        tracks: tracksRef.current,
        duration: totalDuration,
        loop: isLooping,
        tempo,
        metronome: isMetronome,
      });
    }
  }, [totalDuration, isPlaying, isLooping, tempo, isMetronome]);

  const handlePlayPause = () => {
    if (!isPlaying) {
      const from = currentTime >= totalDuration - 0.001 ? 0 : currentTime;
      positionRef.current = from;
      setCurrentTime(from);
    }
    setIsPlaying((p) => !p);
  };

  const handleExport = async (format) => {
    const hasClips = tracks.some((t) => (t.clips || []).some((c) => Boolean(c.buffer)));
    if (!sourceLoaded && !hasClips) {
      toast.error('Import or record audio into the session before exporting.');
      return;
    }
    setExporting(true);
    try {
      const renderedBuffer = await audioStudioEngine.renderOfflineMix({
        tracks,
        duration: totalDuration,
        eqBands,
        eqEnabled,
        masterVolume,
        sampleRate,
      });
      const wavBlob = audioStudioEngine.encodeWavBlob(renderedBuffer);
      if (!wavBlob || wavBlob.size === 0) {
        throw new Error('empty_render');
      }

      if (format === 'Post') {
        const audioFile = new File([wavBlob], `${projectName}.wav`, { type: 'audio/wav' });
        const targetRoute = location.state?.returnTo || '/create-post';
        navigate(targetRoute, {
          state: {
            audioFile,
            title: projectName,
            prefillType: 'audio',
            draftId: location.state?.draftId || null,
          },
        });
        toast.success('Mix rendered — returning to Create Post composer.');
        return;
      }

      if (!user?.uid) {
        throw new Error('sign_in_required');
      }
      // Persist the master first. A session-only blob: URL produces a download
      // link that dies on reload and is unreachable from any other device.
      const uploaded = await audioEditorService.uploadExportedAudio(wavBlob, user.uid, {
        mimeType: 'audio/wav',
        extension: 'wav',
      });
      if (!uploaded?.url) {
        throw new Error('upload_unverified');
      }
      const a = document.createElement('a');
      a.href = uploaded.url;
      a.download = `${projectName}.wav`;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast.success(`Mix rendered and exported (${(wavBlob.size / 1024).toFixed(0)} KB WAV). Check your downloads.`);
    } catch (error) {
      if (error?.message === 'no_audible_clips') {
        toast.error('Every track is muted or soloed out — nothing would be exported.');
      } else if (error?.message === 'sign_in_required') {
        toast.error('Sign in to export and save your mix.');
      } else if (error?.message === 'upload_unverified' || error?.code === 'audio_editor/upload_unverified') {
        toast.error('The mix rendered, but the upload did not return a file. Nothing was downloaded.');
      } else if (/exceeds maximum allowed/i.test(error?.message || '')) {
        toast.error(error.message);
      } else if (error?.code === 'audio_editor/load_failed') {
        toast.error('Could not read the audio source. Check the file and try again.');
      } else {
        toast.error(error?.message || 'Export failed.');
      }
    } finally {
      setExporting(false);
    }
  };

  const updateSelectedClip = (patch) => {
    if (!selectedClip) return;
    handleTracksChange((prev) => prev.map((t) => ({
      ...t,
      clips: t.clips.map((c) => (c.id === selectedClip.id ? { ...c, ...patch } : c)),
    })));
    setSelectedClip((prev) => ({ ...prev, ...patch }));
  };

  // Keep latest handlers accessible for global studio shortcuts
  const shortcutsRef = useRef({});
  shortcutsRef.current = {
    isPlaying,
    totalDuration,
    exporting,
    showSettingsModal,
    canUndo: historyIndex > 0,
    canRedo: historyIndex < history.length - 1,
    onPlayPause: () => {
      if (totalDuration <= 0) return;
      if (!isPlaying) {
        const from = currentTime >= totalDuration - 0.001 ? 0 : currentTime;
        positionRef.current = from;
        setCurrentTime(from);
      }
      setIsPlaying((p) => !p);
    },
    onUndo: () => {
      if (historyIndex <= 0) return;
      const idx = historyIndex - 1;
      const snapshot = history[idx];
      const maxDur = (snapshot || []).reduce((acc, tr) => {
        const trackEnd = (tr.clips || []).reduce((m, c) => Math.max(m, (c.start || 0) + (c.duration || 0)), 0);
        return Math.max(acc, trackEnd);
      }, 0);
      setHistoryIndex(idx);
      historyIndexRef.current = idx;
      tracksRef.current = snapshot;
      setTracks(snapshot);
      setTotalDuration(maxDur);
    },
    onRedo: () => {
      if (historyIndex >= history.length - 1) return;
      const idx = historyIndex + 1;
      const snapshot = history[idx];
      const maxDur = (snapshot || []).reduce((acc, tr) => {
        const trackEnd = (tr.clips || []).reduce((m, c) => Math.max(m, (c.start || 0) + (c.duration || 0)), 0);
        return Math.max(acc, trackEnd);
      }, 0);
      setHistoryIndex(idx);
      historyIndexRef.current = idx;
      tracksRef.current = snapshot;
      setTracks(snapshot);
      setTotalDuration(maxDur);
    },
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.repeat) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
      if (e.target?.closest?.('button, a, [role="button"], [role="slider"], [role="menuitem"], [aria-modal="true"]')) return;
      if (shortcutsRef.current.exporting) return;
      const cmd = e.ctrlKey || e.metaKey;
      if (cmd && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) shortcutsRef.current.onRedo();
        else shortcutsRef.current.onUndo();
        return;
      }
      if (cmd && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        shortcutsRef.current.onRedo();
        return;
      }
      if (e.code === 'Space' && !cmd && !shortcutsRef.current.showSettingsModal) {
        e.preventDefault();
        shortcutsRef.current.onPlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div
      className={cn(
        'min-h-[100dvh] w-full select-none transition-colors duration-300 pb-28',
        isDark ? 'bg-arv-canvas text-onmedia' : 'bg-arv-canvas text-arv-ink'
      )}
    >
      <StudioHeader
        projectName={projectName}
        setProjectName={setProjectName}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={historyIndex > 0}
        canRedo={historyIndex < history.length - 1}
        onExport={handleExport}
        isExporting={exporting}
        hasSource={sourceLoaded}
        isDark={isDark}
      />

      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        onChange={handleImportAudioFile}
        className="hidden"
      />

      <div className="max-w-7xl mx-auto px-4 py-4 space-y-4">
        {sourceError && (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] px-4 py-3 text-sm text-[var(--arv-error)]">
            {sourceError}
          </div>
        )}

        {!sourceLoaded && !sourceError && (
          <div
            className={cn(
              'rounded-xl border px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3',
              isDark ? 'border-white/10 bg-arv-surface-raised text-arv-ink-muted' : 'border-arv-line bg-white text-arv-ink shadow-sm'
            )}
          >
            <span>
              {isRecording
                ? 'Microphone is live — tap Stop Recording when your take is ready.'
                : 'Session is ready. Import an audio file or record from your microphone to mix, EQ, and export a WAV master.'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-arvdoul-gradient text-onmedia text-xs font-semibold flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Upload className="w-4 h-4" /> Import Audio
              </button>
              <button
                type="button"
                onClick={handleToggleRecord}
                aria-pressed={isRecording}
                className={cn(
                  'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isRecording
                    ? 'bg-[var(--arv-error)] border-[var(--arv-error)] text-onmedia'
                    : isDark
                    ? 'border-white/15 bg-white/5 hover:bg-white/10 text-onmedia'
                    : 'border-arv-line bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                {isRecording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                {isRecording ? 'Stop Recording' : 'Record Mic'}
              </button>
            </div>
          </div>
        )}

        <TransportBar
          currentTime={currentTime}
          totalDuration={totalDuration}
          isPlaying={isPlaying}
          canPlay={totalDuration > 0}
          onPlayPause={handlePlayPause}
          onStop={() => {
            setIsPlaying(false);
            setCurrentTime(0);
            positionRef.current = 0;
            audioStudioEngine.stop();
          }}
          onSeek={handleSeekCommit}
          tempo={tempo}
          setTempo={setTempo}
          isLooping={isLooping}
          setIsLooping={setIsLooping}
          isMetronome={isMetronome}
          setIsMetronome={setIsMetronome}
          isDark={isDark}
        />

        <MultiTrackConsole
          tracks={tracks}
          setTracks={handleTracksChange}
          currentTime={currentTime}
          setCurrentTime={handleSeek}
          onSeekCommit={handleSeekCommit}
          totalDuration={totalDuration}
          isDark={isDark}
          selectedClipId={selectedClip?.id}
          onSelectClip={(clip) => setSelectedClip(clip)}
        />

        <div id="audio-eq-section" ref={eqSectionRef}>
          <EqualizerModule
            isDark={isDark}
            isPlaying={isPlaying}
            bands={eqBands}
            setBands={setEqBands}
            eqEnabled={eqEnabled}
            setEqEnabled={setEqEnabled}
          />
        </div>

        <ClipInspectorModule
          selectedClip={selectedClip}
          isDark={isDark}
          isPlaying={isPlaying}
          onUpdateClip={updateSelectedClip}
        />
      </div>

      {/* Project Audio Settings Modal */}
      {showSettingsModal && (
        <div
          className="fixed inset-0 z-50 arv-media-overlay flex items-center justify-center p-4"
          onClick={() => setShowSettingsModal(false)}
        >
          <div
            ref={settingsDialog.dialogRef}
            onKeyDown={settingsDialog.handleKeyDown}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="audio-settings-title"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'w-full max-w-md rounded-2xl border p-5 space-y-4 shadow-2xl',
              isDark ? 'bg-arv-surface-raised border-white/15 text-onmedia' : 'bg-white border-arv-line text-arv-ink'
            )}
          >
            <div className="flex items-center justify-between border-b border-arv-line dark:border-white/10 pb-3">
              <h3 id="audio-settings-title" className="font-semibold text-base">Audio Engine Preferences</h3>
              <button
                type="button"
                aria-label="Close settings"
                onClick={() => setShowSettingsModal(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink-secondary mb-2">
                  Export Sample Rate
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {[44100, 48000].map((rate) => (
                    <button
                      type="button"
                      key={rate}
                      aria-pressed={sampleRate === rate}
                      onClick={() => setSampleRate(rate)}
                      className={cn(
                        'min-h-[44px] py-2 rounded-xl text-xs font-semibold border tabular-nums cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        sampleRate === rate
                          ? 'bg-arvdoul-gradient border-transparent text-onmedia'
                          : isDark
                          ? 'border-white/15 bg-white/5 text-arv-ink-muted hover:bg-white/10'
                          : 'border-arv-line bg-arv-canvas-elevated text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                      )}
                    >
                      {(rate / 1000).toFixed(1)} kHz
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs font-medium mb-1">
                  <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">Master Output Gain</span>
                  <span className="font-mono tabular-nums">{Math.round(masterVolume * 100)}%</span>
                </div>
                <input
                  aria-label="Master Output Gain"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={masterVolume}
                  onChange={(e) => setMasterVolume(Number(e.target.value))}
                  className="w-full h-2 accent-arvdoul-purple cursor-pointer"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="w-full min-h-[44px] py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia text-sm font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Done
            </button>
          </div>
        </div>
      )}

      <BottomStudioNav
        isDark={isDark}
        isRecording={isRecording}
        onOpenMedia={() => audioInputRef.current?.click()}
        onOpenPlugins={() => {
          eqSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }}
        onRecord={handleToggleRecord}
        onOpenSettings={() => setShowSettingsModal(true)}
      />
    </div>
  );
}
