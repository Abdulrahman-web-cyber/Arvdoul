import { logIgnored } from '../../utils/logIgnored.js';
// src/screens/Sounds/SoundsScreen.jsx
//
// Viral audio tracks, real-time waveform playback, Spark creation integration, and audio stem library

import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Play, Pause, Music, Bookmark, Plus, TrendingUp, Video, Sliders, Flame, Search, Disc, Clock, Zap } from "lucide-react";
import { toast } from 'sonner';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import soundService from '../../services/soundService';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { LazyImage } from '../../components/Shared/LazyImage';
import { TopAppLoadingBanner } from '../../components/Navigation/RouteProgressBar';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const GENRES = ['All', 'Hyperpop', 'Lo-Fi / Chill', 'Cyberpunk', 'Afrobeat', 'Cinematic'];

export default function SoundsScreen() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { theme, resolvedTheme, isDark: ctxIsDark } = useTheme();
  const { user } = useAuth();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (resolvedTheme === 'dark' || resolvedTheme === 'midnight' || theme === 'dark' || theme === 'midnight');

  const [sounds, setSounds] = useState([]);
  const [selectedGenre, setSelectedGenre] = useState('All');
  const [loading, setLoading] = useState(true);
  const [savedIds, setSavedIds] = useState(new Set());
  const urlQuery = searchParams.get('q') || '';
  const [searchQuery, setSearchQuery] = useState(urlQuery);

  useEffect(() => {
    if (urlQuery) {
      setSearchQuery(urlQuery);
    }
  }, [urlQuery]);

  // Audio Playback state
  const [currentSound, setCurrentSound] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const audioRef = useRef(null);

  // Upload modal
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  useEscapeClose(isUploadOpen, () => setIsUploadOpen(false));
  const [newTitle, setNewTitle] = useState('');
  const [newGenre, setNewGenre] = useState('Original Audio');
  const [selectedFile, setSelectedFile] = useState(null);

  const loadSounds = useCallback(async () => {
    setLoading(true);
    try {
      const data = await raceWithTimeout(
        soundService.getTrendingSounds(selectedGenre, user?.uid),
        10000,
        { timeoutError: 'Loading audio library timed out.' }
      );
      setSounds(data);
      setCurrentSound((prev) => prev || data[0] || null);
      if (user?.uid) {
        const saved = await raceWithTimeout(
          soundService.getSavedSounds(user.uid),
          8000,
          { fallback: [] }
        );
        setSavedIds(new Set(saved.map(s => s.id)));
      }
    } catch {
      toast.error('Failed to load audio library');
    } finally {
      setLoading(false);
    }
  }, [selectedGenre, user?.uid]);

  useEffect(() => {
    loadSounds();
  }, [loadSounds]);

  const handlePlaySound = (snd) => {
    if (currentSound?.id === snd.id) {
      if (isPlaying) {
        audioRef.current?.pause();
        setIsPlaying(false);
      } else {
        audioRef.current?.play();
        setIsPlaying(true);
      }
    } else {
      setCurrentSound(snd);
      setIsPlaying(true);
      setProgress(0);
      if (audioRef.current) {
        audioRef.current.src = snd.audioUrl;
        audioRef.current.play().catch(logIgnored('src/screens/Sounds/SoundsScreen.jsx:83'));
      }
    }
  };

  const handleToggleSave = async (sndId) => {
    if (!user?.uid) {
      toast.error('Sign in to save sounds');
      return;
    }
    try {
      const res = await soundService.toggleSaveSound(sndId, user.uid);
      setSavedIds(new Set(res.saved ? [...savedIds, sndId] : [...savedIds].filter(id => id !== sndId)));
      toast.success(res.saved ? 'Saved to your sound library! 🎧' : 'Removed from saved sounds');
    } catch (err) {
      toast.error(err?.message || 'Could not update saved sounds');
    }
  };

  const handleUseInSpark = (snd) => {
    toast.success(`Opening Spark Creator with "${snd.title}"! 🎬`);
    navigate('/create-post', { state: { selectedAudio: snd } });
  };

  const handleOpenAudioEditor = (snd) => {
    navigate('/audio-editor', { state: { audioUrl: snd.audioUrl || snd.url || '', trackId: snd.id, title: snd.title || 'Untitled Audio' } });
  };

  const handleUploadAudio = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    if (!selectedFile) {
      toast.error('Select an audio file to upload');
      return;
    }
    if (!user?.uid) {
      toast.error('Sign in to upload a sound');
      return;
    }
    try {
      const uploaded = await soundService.uploadCustomSound({
        title: newTitle,
        genre: newGenre,
        creatorId: user.uid,
        artist: user.displayName || '',
        file: selectedFile
      });
      setSounds([uploaded, ...sounds]);
      setIsUploadOpen(false);
      setNewTitle('');
      setSelectedFile(null);
      toast.success('Original sound published to Arvdoul! 🚀');
    } catch {
      toast.error('Failed to upload audio');
    }
  };

  const filteredSounds = sounds.filter(s =>
    String(s.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
    String(s.artist || '').toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="min-h-[100dvh] pb-36 pt-2 max-w-5xl mx-auto px-3 sm:px-6">
      {/* Hidden Native Audio Element */}
      <audio
        ref={audioRef}
        onTimeUpdate={() => {
          if (audioRef.current) {
            const cur = audioRef.current.currentTime;
            const dur = audioRef.current.duration;
            if (Number.isFinite(dur) && dur > 0) setProgress((cur / dur) * 100);
          }
        }}
        onEnded={() => {
          setIsPlaying(false);
          setProgress(0);
        }}
      />

      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Flame className="w-4 h-4 text-[var(--arv-warning)]" />
            <span className="text-xs font-bold text-[var(--arv-warning)] dark:text-[var(--arv-warning)] uppercase tracking-wider">Music & Sound Library</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-arv-ink dark:text-onmedia tracking-tight flex items-center gap-2">
            Trending Creator Sounds <Disc className="w-6 h-6 text-[var(--arv-brand-violet)] animate-spin" style={{ animationDuration: '8s' }} />
          </h1>
          <p className="text-arv-ink-secondary dark:text-arv-ink-secondary text-xs sm:text-sm mt-1">
            Discover viral audio tracks, add music to your Sparks, mix waveforms, and publish original audio stems.
          </p>
        </div>

        <button type="button"
          onClick={() => setIsUploadOpen(true)}
          className="flex items-center gap-2 px-5 py-3 rounded-2xl bg-arvdoul-gradient text-onmedia font-bold text-sm shadow-sm hover:opacity-95 transition-all"
        >
          <Plus className="w-4 h-4" /> Upload Sound
        </button>
      </div>

      {/* Search & Genre Filters */}
      <div className="space-y-4 mb-6">
        <div className="relative">
          <Search className="w-4 h-4 text-arv-ink-muted absolute left-4 top-1/2 -translate-y-1/2" />
          <input aria-label="Search sounds, artists, genres or BPM..."
            type="text"
            placeholder="Search sounds, artists, genres or BPM..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={`w-full pl-11 pr-4 py-3 rounded-2xl text-sm border focus:ring-2 focus:ring-arvdoul-purple outline-none ${
              isDark ? 'bg-[var(--arv-bg-dark)] border-arv-line-strong text-onmedia' : 'bg-white border-arv-line'
            }`}
          />
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-none">
          {GENRES.map((g) => (
            <button type="button"
              key={g}
              onClick={() => setSelectedGenre(g)}
              className={`px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all ${
                selectedGenre === g
                  ? 'bg-arvdoul-gradient text-onmedia shadow-sm'
                  : isDark ? 'bg-white/[0.06] text-arv-ink-muted hover:text-onmedia border border-white/10' : 'bg-white text-arv-ink border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-xs'
              }`}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      {/* Sound List */}
      <div className="space-y-3">
        {loading && sounds.length === 0 ? (
          <div className="py-8 flex justify-center">
            <TopAppLoadingBanner isAnimating={true} label="Loading sounds..." />
          </div>
        ) : filteredSounds.length === 0 ? (
          <div className={`rounded-3xl border p-10 sm:p-14 text-center space-y-3 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_60%,transparent)] border-arv-line-strong' : 'bg-white border-arv-line shadow-sm'}`}>
            <Music className="w-10 h-10 mx-auto text-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)]" aria-hidden="true" />
            <h2 className="text-base font-bold text-arv-ink dark:text-onmedia">
              {searchQuery.trim() || selectedGenre !== 'All' ? 'No matching sounds' : 'No sounds yet'}
            </h2>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary max-w-sm mx-auto">
              {searchQuery.trim() || selectedGenre !== 'All'
                ? 'Try a different search or genre.'
                : 'Be the first to publish an original track to the library.'}
            </p>
            <button
              type="button"
              onClick={() => setIsUploadOpen(true)}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia text-xs font-bold inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Upload Sound
            </button>
          </div>
        ) : (
          filteredSounds.map((snd, index) => {
            const isThisPlaying = currentSound?.id === snd.id && isPlaying;
            const isSaved = savedIds.has(snd.id);

            return (
              <div
                key={snd.id}
                className={`p-4 rounded-2xl border transition-all duration-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  currentSound?.id === snd.id
                    ? isDark ? 'bg-white/[0.08] border-arvdoul-purple/60 shadow-sm' : 'bg-arvdoul-purple/[0.05] border-arvdoul-purple/40 shadow-sm'
                    : 'arv-glass-c'
                }`}
              >
                {/* Left Info */}
                <div className="flex items-center gap-4 min-w-0">
                  <span className="text-sm font-extrabold text-arv-ink-secondary w-5">{index + 1}</span>

                  <button type="button" aria-label={`${isThisPlaying ? 'Pause' : 'Play'} ${snd.title || 'sound'}`} className="relative w-14 h-14 rounded-2xl overflow-hidden shrink-0 group cursor-pointer" onClick={() => handlePlaySound(snd)}>
                    {snd.coverUrl ? (
                      <LazyImage src={snd.coverUrl} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_70%,transparent)] flex items-center justify-center">
                        <Music className="w-5 h-5 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-black/40 flex items-center justify-center transition-opacity">
                      {isThisPlaying ? (
                        <Pause className="w-6 h-6 text-onmedia" />
                      ) : (
                        <Play className="w-6 h-6 text-onmedia" />
                      )}
                    </div>
                  </button>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-sm text-arv-ink dark:text-onmedia truncate">{snd.title}</h3>
                      {snd.isTrending && (
                        <span className="px-2 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] text-[10px] font-extrabold flex items-center gap-1">
                          <TrendingUp className="w-3 h-3" /> Viral
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">{snd.artist || '—'} • {snd.genre || 'Audio'}</p>
                    <div className="flex items-center gap-3 text-[11px] text-arv-ink-secondary mt-1">
                      <span className="inline-flex items-center gap-1"><Clock className="w-3 h-3" aria-hidden="true" /> {snd.duration || '—'}</span>
                      {snd.bpm != null && <span className="inline-flex items-center gap-1"><Zap className="w-3 h-3" aria-hidden="true" /> {snd.bpm} BPM</span>}
                    </div>
                  </div>
                </div>

                {/* Right Interactive Buttons */}
                <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                  <button type="button"
                    onClick={() => handleToggleSave(snd.id)}
                    className={`p-2.5 rounded-xl border text-xs transition-all ${
                      isSaved
                        ? 'border-[var(--arv-brand-violet)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)]'
                        : isDark ? 'border-arv-line-strong bg-[var(--arv-bg-dark-elevated)] text-arv-ink-muted hover:text-onmedia' : 'border-arv-line'
                    }`}
                    title="Save Sound"
                  >
                    <Bookmark className={`w-4 h-4 ${isSaved ? 'fill-[var(--arv-brand-violet)]' : ''}`} />
                  </button>

                  <button type="button"
                    onClick={() => handleOpenAudioEditor(snd)}
                    className={`p-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1 ${isDark ? 'border-arv-line-strong bg-[var(--arv-bg-dark-elevated)] hover:bg-[var(--arv-bg-dark-glass)] text-arv-ink-muted' : 'border-arv-line bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'}`}
                    title="Open in Audio Editor"
                  >
                    <Sliders className="w-4 h-4" />
                  </button>

                  <button type="button"
                    onClick={() => handleUseInSpark(snd)}
                    className="px-4 py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia font-bold text-xs flex items-center gap-1.5 shadow-md hover:opacity-95"
                  >
                    <Video className="w-4 h-4" /> Use in Spark
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ==================== BOTTOM STICKY AUDIO PLAYER BAR ==================== */}
      {currentSound && (
        <div className="fixed bottom-16 left-0 right-0 z-40 px-3 sm:px-6">
          <div className="max-w-4xl mx-auto rounded-3xl arv-glass-d p-4 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3 w-full sm:w-auto">
              {currentSound.coverUrl ? (
                <LazyImage src={currentSound.coverUrl} alt="" className="w-12 h-12 rounded-xl object-cover" />
              ) : (
                <div className="w-12 h-12 rounded-xl bg-arvdoul-gradient flex items-center justify-center shrink-0">
                  <Music className="w-5 h-5 text-onmedia" />
                </div>
              )}
              <div className="min-w-0">
                <h4 className={`font-bold text-xs truncate ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>{currentSound.title}</h4>
                <p className={`text-[11px] truncate ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{currentSound.artist || '—'}</p>
              </div>
            </div>

            {/* Waveform bar (real analyzed peaks, neutral bars when unknown) */}
            <div className="flex-1 w-full flex items-center gap-3">
              <button type="button"
                onClick={() => handlePlaySound(currentSound)}
                className="w-10 h-10 rounded-full bg-arvdoul-gradient hover:opacity-95 text-onmedia flex items-center justify-center shadow-sm shrink-0"
              >
                {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
              </button>

              <div className="flex-1 flex items-center gap-1 h-6">
                {(currentSound.waveformData && currentSound.waveformData.length > 0
                  ? currentSound.waveformData
                  : [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]
                ).map((barHeight, idx, arr) => (
                  <div
                    key={idx}
                    className={`flex-1 rounded-full transition-all duration-200 ${
                      (idx / arr.length) * 100 <= progress
                        ? 'bg-[var(--arv-brand-violet)]'
                        : 'bg-[var(--arv-bg-dark-glass)]'
                    }`}
                    style={{ height: `${barHeight}%` }}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button type="button"
                onClick={() => handleUseInSpark(currentSound)}
                className="px-4 py-2 bg-arvdoul-gradient text-onmedia rounded-xl text-xs font-bold flex items-center gap-1 hover:opacity-95"
              >
                <Video className="w-3.5 h-3.5" /> Make Spark
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== UPLOAD SOUND MODAL ==================== */}
      <AnimatePresence>
        {isUploadOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="w-full max-w-md p-6 rounded-3xl arv-glass-f space-y-4"
            >
              <div className="flex items-center justify-between pb-3 border-b border-arv-line-strong">
                <h3 className="text-lg font-bold text-onmedia flex items-center gap-2">
                  <Music className="w-5 h-5 text-[var(--arv-brand-violet)]" /> Upload Original Sound
                </h3>
                <button type="button" onClick={() => setIsUploadOpen(false)} className="text-arv-ink-muted hover:text-onmedia">
                  ✕
                </button>
              </div>

              <form onSubmit={handleUploadAudio} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Track Title</label>
                  <input aria-label="Track Title"
                    type="text"
                    required
                    placeholder="e.g. Midnight Horizon Beat (Prod. by Me)"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className={`w-full p-3.5 rounded-xl text-sm border focus:ring-2 focus:ring-arvdoul-purple outline-none ${
                      isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Genre / Mood</label>
                  <select aria-label="Genre / Mood"
                    value={newGenre}
                    onChange={(e) => setNewGenre(e.target.value)}
                    className={`w-full p-3.5 rounded-xl text-xs border ${isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'}`}
                  >
                    {GENRES.map((g) => (
                      <option key={g}>{g}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Audio File</label>
                  <label className="p-6 border-2 border-dashed border-arv-line-strong rounded-2xl text-center space-y-2 block cursor-pointer hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] transition-colors">
                    <Music className="w-8 h-8 text-[var(--arv-brand-violet)] mx-auto" />
                    {selectedFile ? (
                      <p className="text-xs font-bold text-onmedia break-all">{selectedFile.name} ({(selectedFile.size / 1024 / 1024).toFixed(1)} MB)</p>
                    ) : (
                      <p className="text-xs font-bold text-onmedia">Select MP3, WAV or AAC Audio File</p>
                    )}
                    <span className="text-[10px] text-arv-ink-muted block">Max 25MB — the real file is uploaded to Storage; no demo audio is used</span>
                    <input
                      type="file"
                      accept="audio/*,.mp3,.wav,.aac,.m4a,.ogg"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        if (f && f.size > 25 * 1024 * 1024) {
                          toast.error('File exceeds 25MB limit');
                          setSelectedFile(null);
                          e.target.value = '';
                          return;
                        }
                        setSelectedFile(f);
                      }}
                    />
                  </label>
                </div>

                <button
                  type="submit"
                  className="w-full py-4 rounded-2xl font-bold bg-arvdoul-gradient text-onmedia shadow-sm hover:opacity-95"
                >
                  🚀 Publish to Sound Library
                </button>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
