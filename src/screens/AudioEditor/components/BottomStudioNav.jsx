// src/screens/AudioEditor/components/BottomStudioNav.jsx

import { FolderOpen, Grid, Plus, Mic, Settings } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';

export default function BottomStudioNav({
  isDark = true,
  isRecording = false,
  onOpenMedia,
  onOpenPlugins,
  onRecord,
  onOpenSettings,
}) {
  return (
    <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-1.5rem)]">
      <nav
        aria-label="Audio Studio dock"
        className={cn(
          "flex items-center gap-2 sm:gap-5 px-3 sm:px-6 py-2 rounded-full border backdrop-blur shadow-2xl transition-colors",
          isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-white/10 text-arv-ink-muted" : "bg-white/95 border-arv-line text-arv-ink"
        )}
      >
        {/* Media */}
        <button
          type="button"
          onClick={onOpenMedia}
          className="min-w-[44px] min-h-[44px] px-2 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold hover:text-arvdoul-purple transition cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          <FolderOpen className="w-4 h-4" aria-hidden="true" />
          <span>Media</span>
        </button>

        {/* Plugins */}
        <button
          type="button"
          onClick={onOpenPlugins}
          className="min-w-[44px] min-h-[44px] px-2 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold hover:text-arvdoul-purple transition cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          <Grid className="w-4 h-4" aria-hidden="true" />
          <span>Plugins</span>
        </button>

        {/* Elevated Center (+) Import / Add Track Button */}
        <button
          type="button"
          onClick={onOpenMedia}
          className="w-12 h-12 -mt-4 rounded-full flex items-center justify-center text-onmedia shadow-lg hover:brightness-110 active:scale-95 transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          style={{ background: BRAND_GRADIENT }}
          aria-label="Import Audio Track"
          title="Import Audio Track"
        >
          <Plus className="w-6 h-6 stroke-[2.5]" />
        </button>

        {/* Record Mic */}
        <button
          type="button"
          onClick={onRecord}
          aria-pressed={isRecording}
          className={cn(
            "min-w-[44px] min-h-[44px] px-2 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isRecording ? "text-[var(--arv-error)]" : "hover:text-[var(--arv-error)]"
          )}
        >
          <Mic className="w-4 h-4" aria-hidden="true" />
          <span>{isRecording ? 'Stop' : 'Record'}</span>
        </button>

        {/* Settings */}
        <button
          type="button"
          onClick={onOpenSettings}
          className="min-w-[44px] min-h-[44px] px-2 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold hover:text-arvdoul-purple transition cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          <Settings className="w-4 h-4" aria-hidden="true" />
          <span>Settings</span>
        </button>
      </nav>
    </div>
  );
}
