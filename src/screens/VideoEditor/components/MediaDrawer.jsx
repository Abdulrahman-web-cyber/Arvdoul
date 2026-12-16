// src/screens/VideoEditor/components/MediaDrawer.jsx

import { useState, useEffect } from "react";
import PropTypes from 'prop-types';
import { motion } from "framer-motion";
import { X, Image as ImageIcon, Video, Music, Plus } from "lucide-react";
import { STOCK_VIDEOS, STOCK_AUDIO } from '../constants';
import { LazyImage } from '../../../components/Shared/LazyImage';
import { useTheme } from '../../../context/ThemeContext';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';

export default function MediaDrawer({
  isOpen,
  onClose,
  onAddMedia,
}) {
  const [activeTab, setActiveTab] = useState('stock_videos');
  const { isDark } = useTheme();
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500';

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="media-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-xl"
    >
      <motion.div
        initial={{ opacity: 0, y: 50 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 50 }}
        className={`w-full max-w-2xl border-t sm:border rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 max-h-[85vh] flex flex-col ${
          isDark ? 'bg-[#03071B]/95 border-white/15 text-white' : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        {/* Header */}
        <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-white/10' : 'border-slate-200'}`}>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl text-white flex items-center justify-center shadow-sm" style={{ background: BRAND_GRADIENT }}>
              <ImageIcon className="w-4 h-4" />
            </div>
            <h3 id="media-drawer-title" className={`text-base font-bold ${isDark ? 'text-white' : 'text-slate-900'}`}>
              Media Library & Stock Clips
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors ${focusRing} ${
              isDark ? 'bg-white/10 hover:bg-white/20 text-gray-300 hover:text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Buttons */}
        <div className="flex items-center gap-2 pt-3" role="tablist" aria-label="Media library categories">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stock_videos'}
            onClick={() => setActiveTab('stock_videos')}
            className={`min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all tabular-nums ${focusRing} ${
              activeTab === 'stock_videos'
                ? 'text-white shadow-sm'
                : isDark
                  ? 'bg-white/5 text-gray-400 hover:text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
            style={activeTab === 'stock_videos' ? { background: BRAND_GRADIENT } : undefined}
          >
            <Video className="w-3.5 h-3.5" />
            <span>Stock Videos ({STOCK_VIDEOS.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stock_audio'}
            onClick={() => setActiveTab('stock_audio')}
            className={`min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all tabular-nums ${focusRing} ${
              activeTab === 'stock_audio'
                ? 'text-white shadow-sm'
                : isDark
                  ? 'bg-white/5 text-gray-400 hover:text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
            style={activeTab === 'stock_audio' ? { background: BRAND_GRADIENT } : undefined}
          >
            <Music className="w-3.5 h-3.5" />
            <span>Soundtracks ({STOCK_AUDIO.length})</span>
          </button>
        </div>

        {/* Media Grid */}
        <div className="flex-1 overflow-y-auto py-4">
          {activeTab === 'stock_videos' ? (
            STOCK_VIDEOS.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {STOCK_VIDEOS.map((video) => (
                  <button
                    key={video.id}
                    type="button"
                    aria-label={`Add ${video.title} to timeline`}
                    className={`group relative text-left rounded-2xl overflow-hidden border hover:border-arvdoul-purple-500 transition-all cursor-pointer shadow-sm ${focusRing} ${
                      isDark ? 'bg-[#080F2E] border-white/10' : 'bg-slate-50 border-slate-200'
                    }`}
                    onClick={() => {
                      onAddMedia?.({
                        type: 'video',
                        title: video.title,
                        url: video.url,
                        thumbnail: video.thumbnail,
                        duration: video.duration,
                      });
                      onClose();
                    }}
                  >
                    <div className="aspect-video relative overflow-hidden">
                      {video.thumbnail ? (
                        <LazyImage
                          src={video.thumbnail}
                          alt={video.title}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full bg-gradient-to-br from-arvdoul-purple-900/70 to-indigo-900/70 flex items-center justify-center">
                          <Video className="w-8 h-8 text-white/40" />
                        </div>
                      )}
                      <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono tabular-nums text-white font-bold">
                        {video.duration}s
                      </span>
                    </div>
                    <div className="p-2.5 flex items-center justify-between gap-2">
                      <div className={`text-xs font-semibold truncate ${isDark ? 'text-white' : 'text-slate-900'}`}>{video.title}</div>
                      <span className="p-1.5 rounded-lg bg-arvdoul-purple-500/20 group-hover:bg-arvdoul-purple-600 text-arvdoul-purple-400 group-hover:text-white transition-colors shrink-0" aria-hidden="true">
                        <Plus className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center px-6">
                <Video className={`w-10 h-10 mb-3 ${isDark ? 'text-gray-500' : 'text-slate-400'}`} />
                <p className={`text-sm font-semibold mb-1 ${isDark ? 'text-white' : 'text-slate-900'}`}>No stock videos available</p>
                <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-slate-600'}`}>
                  The stock library will appear here once a licensed media source is connected. Add your own files with the + button.
                </p>
              </div>
            )
          ) : (
            STOCK_AUDIO.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {STOCK_AUDIO.map((audio) => (
                  <button
                    key={audio.id}
                    type="button"
                    aria-label={`Add ${audio.title} to timeline`}
                    className={`flex items-center justify-between text-left w-full min-h-[56px] p-3 rounded-2xl border hover:border-arvdoul-purple-500 transition-all cursor-pointer ${focusRing} ${
                      isDark ? 'bg-[#080F2E] border-white/10' : 'bg-slate-50 border-slate-200'
                    }`}
                    onClick={() => {
                      onAddMedia?.({
                        type: 'audio',
                        title: audio.title,
                        url: audio.url,
                        duration: 45,
                      });
                      onClose();
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-500 flex items-center justify-center shrink-0">
                        <Music className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className={`text-xs font-bold truncate ${isDark ? 'text-white' : 'text-slate-900'}`}>{audio.title}</div>
                        <div className={`text-[10px] tabular-nums ${isDark ? 'text-gray-400' : 'text-slate-600'}`}>{audio.genre} • {audio.duration}</div>
                      </div>
                    </div>

                    <span className="p-1.5 rounded-lg bg-arvdoul-purple-500/20 group-hover:bg-arvdoul-purple-600 text-arvdoul-purple-400 group-hover:text-white shrink-0" aria-hidden="true">
                      <Plus className="w-3.5 h-3.5" />
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center px-6">
                <Music className={`w-10 h-10 mb-3 ${isDark ? 'text-gray-500' : 'text-slate-400'}`} />
                <p className={`text-sm font-semibold mb-1 ${isDark ? 'text-white' : 'text-slate-900'}`}>No soundtracks available</p>
                <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-slate-600'}`}>
                  The music library will appear here once a licensed audio source is connected. Add your own audio with the + button.
                </p>
              </div>
            )
          )}
        </div>
      </motion.div>
    </div>
  );
}

MediaDrawer.propTypes = {
  isOpen: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  onAddMedia: PropTypes.func,
};
