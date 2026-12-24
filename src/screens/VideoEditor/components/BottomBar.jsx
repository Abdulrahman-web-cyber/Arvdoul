// src/screens/VideoEditor/components/BottomBar.jsx

import { useRef } from "react";
import PropTypes from 'prop-types';
import {
  Image as ImageIcon, Music, Plus, Video, Mic, ChevronUp
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext';

export default function BottomBar({
  onOpenMedia,
  onOpenMusic,
  onAddMediaClick,
  onOpenRecord,
  onOpenVoiceover,
}) {
  const fileInputRef = useRef(null);
  const { isDark } = useTheme();

  const handleFileChange = (e) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onAddMediaClick?.(files[0]);
      e.target.value = '';
    }
  };

  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';
  const navBtnClass = isDark
    ? 'text-arv-ink-muted hover:text-onmedia'
    : 'text-arv-ink hover:text-arv-ink';
  const navIconClass = isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary';

  return (
    <nav
      aria-label="Studio import and capture"
      className={`relative z-30 flex items-center justify-between px-4 sm:px-12 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur border-t ${
        isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-white/10' : 'bg-white/95 border-arv-line'
      }`}
    >
      {/* Hidden File Upload Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,image/*,audio/*"
        aria-label="Import video, audio, or photo"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Left 1: Media with Chevron Up */}
      <button
        type="button"
        onClick={onOpenMedia}
        className={`min-w-[52px] min-h-[44px] px-2 rounded-xl flex flex-col items-center justify-center transition-colors group ${focusRing} ${navBtnClass}`}
      >
        <div className="flex items-center gap-0.5">
          <ImageIcon className={`w-5 h-5 group-hover:text-[var(--arv-brand-violet)] transition-colors ${navIconClass}`} />
          <ChevronUp className="w-3.5 h-3.5 text-arv-ink-muted -mt-1 group-hover:text-[var(--arv-brand-violet)] transition-colors" />
        </div>
        <span className="text-[11px] font-medium mt-0.5">Media</span>
      </button>

      {/* Left 2: Music */}
      <button
        type="button"
        onClick={onOpenMusic}
        className={`min-w-[52px] min-h-[44px] px-2 rounded-xl flex flex-col items-center justify-center transition-colors group ${focusRing} ${navBtnClass}`}
      >
        <Music className={`w-5 h-5 group-hover:text-[var(--arv-success)] transition-colors ${navIconClass}`} />
        <span className="text-[11px] font-medium mt-0.5">Music</span>
      </button>

      {/* Center: Big Brand Add Button */}
      <div className="relative -top-4">
        <button
          id="editor-big-add-btn"
          type="button"
          onClick={() => fileInputRef.current?.click()}
          aria-label="Import Video, Audio or Photo"
          title="Import Video, Audio or Photo"
          className={`relative group w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-arvdoul-gradient hover:opacity-95 text-onmedia flex items-center justify-center shadow-lg ring-4 transition-all duration-200 active:scale-95 cursor-pointer ${focusRing} ${
            isDark ? 'ring-[var(--arv-canvas)]' : 'ring-[var(--arv-canvas)]'
          }`}
        >
          <Plus className="w-7 h-7 sm:w-8 sm:h-8 stroke-[2.5] text-onmedia transition-transform group-hover:rotate-90 duration-300" />
        </button>
      </div>

      {/* Right 1: Record */}
      <button
        type="button"
        onClick={onOpenRecord}
        className={`min-w-[52px] min-h-[44px] px-2 rounded-xl flex flex-col items-center justify-center transition-colors group ${focusRing} ${navBtnClass}`}
      >
        <Video className={`w-5 h-5 group-hover:text-[var(--arv-error)] transition-colors ${navIconClass}`} />
        <span className="text-[11px] font-medium mt-0.5">Record</span>
      </button>

      {/* Right 2: Voiceover */}
      <button
        type="button"
        onClick={onOpenVoiceover}
        className={`min-w-[52px] min-h-[44px] px-2 rounded-xl flex flex-col items-center justify-center transition-colors group ${focusRing} ${navBtnClass}`}
      >
        <Mic className={`w-5 h-5 group-hover:text-[var(--arv-info)] transition-colors ${navIconClass}`} />
        <span className="text-[11px] font-medium mt-0.5">Voiceover</span>
      </button>
    </nav>
  );
}

BottomBar.propTypes = {
  onOpenMedia: PropTypes.func,
  onOpenMusic: PropTypes.func,
  onAddMediaClick: PropTypes.func,
  onOpenRecord: PropTypes.func,
  onOpenVoiceover: PropTypes.func,
};
