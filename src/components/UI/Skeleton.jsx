// src/components/UI/Skeleton.jsx
//
// Dual-theme Arvdoul loading skeletons (var(--arv-canvas) dark / var(--arv-canvas) light).
// Used strictly during cold/un-cached loads or lazy route chunk fetches;
// warm-cached screens paint instantaneously on frame 1 without skeleton flash.

import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useDevLoadStatus } from '../../utils/devLoadDiagnostics.js';

function DevWaitBanner({ fallbackLabel }) {
  const devStatus = useDevLoadStatus();
  if (!import.meta.env.DEV || !devStatus.enabled) return null;
  const reason = devStatus.primaryWaitReason;
  const label = reason?.text || fallbackLabel;
  if (!label) return null;

  return (
    <div
      className="mb-3 arv-glass-c rounded-xl px-3.5 py-2 text-xs text-arv-ink flex items-center justify-between gap-2.5 shadow-sm"
      role="status"
      aria-live="polite"
    >
      <div className="min-w-0 flex-1">
        <span className="font-semibold uppercase tracking-wide text-[10px] text-arv-ink-muted mr-2">
          Dev wait
        </span>
        <span className="leading-snug break-words">{label}</span>
      </div>
      {reason?.activeCount > 1 && (
        <span className="text-[10px] font-mono text-arv-ink-muted shrink-0">
          +{reason.activeCount - 1} active
        </span>
      )}
    </div>
  );
}

function resolveIsDark(isDark) {
  if (typeof isDark === 'boolean') return isDark;
  if (typeof document !== 'undefined') {
    return document.documentElement.classList.contains('dark');
  }
  return true;
}

/**
 * Base Skeleton block.
 * `height`/`width` are applied as inline styles so numeric pixel values
 * or CSS strings render consistently without collapsing.
 */
export const Skeleton = ({ className, height, width, style, isDark, ...props }) => {
  const dark = resolveIsDark(isDark);
  return (
    <div
      className={cn(
        'motion-safe:animate-pulse rounded',
        dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_82%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]',
        className
      )}
      style={{ height, width, ...style }}
      {...props}
    />
  );
};

export function ConnectionsSkeleton({ isDark, count = 6, includeHeader = false }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-arv-surface-raised border-white/[0.11]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_96%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_68%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading connections">
      {includeHeader && <DevWaitBanner fallbackLabel="Fetching connections and relationship state..." />}
      <div className="space-y-3 motion-safe:animate-pulse">
        {includeHeader && (
          <>
            <div className={cn('p-1 rounded-2xl border flex gap-1.5', surface)}>
              {[1, 2, 3].map((i) => (
                <div key={i} className={cn('h-10 flex-1 rounded-xl', blockSoft)} />
              ))}
            </div>
            <div className={cn('h-11 rounded-2xl border', surface)} />
            <div className={cn('h-11 rounded-2xl border', surface)} />
          </>
        )}
        <div className="space-y-2.5">
          {Array.from({ length: count }).map((_, idx) => (
            <div key={idx} className={cn('flex items-center justify-between gap-3 p-3.5 rounded-2xl border', surface)}>
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className={cn('w-12 h-12 rounded-xl shrink-0', block)} />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex items-center gap-2">
                    <div className={cn('h-3.5 w-32 rounded-md', block)} />
                    <div className={cn('h-4 w-12 rounded-full', blockSoft)} />
                  </div>
                  <div className={cn('h-3 w-24 rounded-md', blockSoft)} />
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div className={cn('w-11 h-11 rounded-xl', blockSoft)} />
                <div className={cn('h-9 w-24 rounded-xl', block)} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function FeedSkeleton({ isDark, count = 3 }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.07]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_82%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div
      className="w-full max-w-2xl mx-auto px-4 pt-3 pb-20 space-y-4"
      aria-busy="true"
      aria-label="Loading feed"
    >
      <DevWaitBanner fallbackLabel="Loading feed stream and safety graph..." />
      <div className="space-y-4 motion-safe:animate-pulse">
        {/* Quick vibe/post bar placeholder */}
        <div className={cn('rounded-2xl border p-3.5 flex items-center gap-3', surface)}>
          <div className={cn('w-10 h-10 rounded-full shrink-0', block)} />
          <div className={cn('h-9 flex-1 rounded-full', blockSoft)} />
          <div className={cn('h-9 w-20 rounded-full shrink-0', block)} />
        </div>

        {Array.from({ length: count }).map((_, idx) => (
          <div key={idx} className={cn('rounded-3xl border p-4 space-y-3.5', surface)}>
            <div className="flex items-center gap-3">
              <div className={cn('w-11 h-11 rounded-full shrink-0', block)} />
              <div className="flex-1 space-y-2">
                <div className={cn('h-3.5 w-36 rounded-md', block)} />
                <div className={cn('h-3 w-24 rounded-md', blockSoft)} />
              </div>
              <div className={cn('w-8 h-8 rounded-full', blockSoft)} />
            </div>
            <div className="space-y-2">
              <div className={cn('h-3.5 w-full rounded-md', block)} />
              <div className={cn('h-3.5 w-4/5 rounded-md', blockSoft)} />
            </div>
            {idx % 2 === 0 && (
              <div className={cn('w-full h-56 rounded-2xl', blockSoft)} />
            )}
            <div className="flex items-center justify-between pt-1">
              <div className="flex items-center gap-3">
                <div className={cn('h-8 w-16 rounded-full', blockSoft)} />
                <div className={cn('h-8 w-16 rounded-full', blockSoft)} />
                <div className={cn('h-8 w-14 rounded-full', blockSoft)} />
              </div>
              <div className={cn('h-8 w-10 rounded-full', blockSoft)} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ProfileContentSkeleton({ isDark, viewMode = 'grid', activeTab = 'posts' }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.07]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_82%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  if (activeTab === 'audio') {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 w-full animate-pulse">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className={cn('rounded-[22px] p-4 border space-y-3', surface)}>
            <div className="flex items-center gap-3">
              <div className={cn('w-12 h-12 rounded-2xl shrink-0', block)} />
              <div className="flex-1 space-y-2">
                <div className={cn('h-3.5 w-36 rounded-md', block)} />
                <div className={cn('h-3 w-24 rounded-md', blockSoft)} />
              </div>
              <div className={cn('w-9 h-9 rounded-xl shrink-0', blockSoft)} />
            </div>
            <div className={cn('h-8 w-full rounded-xl', blockSoft)} />
          </div>
        ))}
      </div>
    );
  }

  if (viewMode === 'feed') {
    return (
      <div className="space-y-4 max-w-2xl mx-auto w-full animate-pulse">
        {[1, 2].map((i) => (
          <div key={i} className={cn('rounded-3xl border p-4 space-y-3.5', surface)}>
            <div className="flex items-center gap-3">
              <div className={cn('w-10 h-10 rounded-full shrink-0', block)} />
              <div className="flex-1 space-y-2">
                <div className={cn('h-3.5 w-32 rounded-md', block)} />
                <div className={cn('h-3 w-20 rounded-md', blockSoft)} />
              </div>
            </div>
            <div className="space-y-2">
              <div className={cn('h-3.5 w-full rounded-md', block)} />
              <div className={cn('h-3.5 w-4/5 rounded-md', blockSoft)} />
            </div>
            <div className={cn('w-full h-52 rounded-2xl', blockSoft)} />
          </div>
        ))}
      </div>
    );
  }

  if (viewMode === 'masonry') {
    const heights = ['aspect-[4/5]', 'aspect-square', 'aspect-[3/4]', 'aspect-[4/5]', 'aspect-[5/4]', 'aspect-[4/5]'];
    return (
      <div className="columns-2 sm:columns-3 gap-3 space-y-3 animate-pulse">
        {heights.map((aspectClass, idx) => (
          <div key={idx} className={cn('w-full break-inside-avoid rounded-2xl border', aspectClass, surface)} />
        ))}
      </div>
    );
  }

  const isVerticalTab = activeTab === 'reels' || activeTab === 'stories';
  const isVideoTab = activeTab === 'videos';
  const gridClass = isVideoTab
    ? 'grid grid-cols-1 sm:grid-cols-2 gap-3.5 animate-pulse'
    : 'grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-3.5 animate-pulse';
  const cardAspect = isVerticalTab
    ? 'aspect-[9/16]'
    : isVideoTab
      ? 'aspect-video'
      : 'aspect-square';

  return (
    <div className={gridClass}>
      {[1, 2, 3, 4, 5, 6].map((i) => (
        <div key={i} className={cn(cardAspect, 'rounded-2xl border p-3 flex flex-col justify-between', surface)}>
          <div className="flex justify-end">
            <div className={cn('w-7 h-7 rounded-full', blockSoft)} />
          </div>
          <div className="space-y-2">
            <div className={cn('h-3 w-3/4 rounded-md', block)} />
            <div className={cn('h-2.5 w-1/2 rounded-md', blockSoft)} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProfileSkeleton({ isDark }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_82%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div
      className={cn(
        'w-full min-h-[100dvh] max-w-[1040px] mx-auto px-3 sm:px-5 lg:px-7 pt-2 pb-20 space-y-4 sm:space-y-5 lg:space-y-6',
        'arv-page'
      )}
      aria-busy="true"
      aria-label="Loading profile"
    >
      <DevWaitBanner fallbackLabel="Resolving profile identity, privacy projection, and metrics..." />
      <div className="space-y-4 sm:space-y-5 lg:space-y-6 motion-safe:animate-pulse">
      {/* Centered Portrait Hero matching ProfileHeroSection 1:1 */}
      <div className="w-full max-w-[520px] mx-auto pt-1 pb-1 flex flex-col items-center text-center">
        <div className={cn('w-24 h-24 sm:w-28 sm:h-28 rounded-full', block)} />
        <div className={cn('h-7 w-44 rounded-lg mt-2.5', block)} />
        <div className={cn('h-4 w-28 rounded-md mt-1.5', blockSoft)} />

        {/* Level & earned designations row */}
        <div className="flex items-center justify-center gap-1.5 mt-2">
          <div className={cn('h-[30px] w-24 rounded-full', block)} />
          <div className={cn('h-[30px] w-20 rounded-full', blockSoft)} />
        </div>

        {/* One metadata row: Location · Website · Joined */}
        <div className="flex items-center justify-center gap-3 mt-2.5">
          <div className={cn('h-3.5 w-20 rounded-md', blockSoft)} />
          <div className={cn('h-3.5 w-24 rounded-md', blockSoft)} />
          <div className={cn('h-3.5 w-16 rounded-md', blockSoft)} />
        </div>

        {/* Bio + Bio Links */}
        <div className="w-full max-w-[44ch] space-y-1.5 mt-2.5">
          <div className={cn('h-3.5 w-5/6 mx-auto rounded-md', blockSoft)} />
          <div className={cn('h-3.5 w-3/5 mx-auto rounded-md', blockSoft)} />
        </div>
        <div className="flex items-center justify-center gap-2 mt-2.5">
          <div className={cn('h-7 w-28 rounded-[10px]', blockSoft)} />
          <div className={cn('h-7 w-24 rounded-[10px]', blockSoft)} />
        </div>

        {/* Action row: primary button + 4 icon controls */}
        <div className="flex items-stretch justify-center gap-1.5 sm:gap-2 w-full mt-3">
          <div className={cn('h-[44px] sm:h-[46px] flex-1 rounded-[16px]', block)} />
          <div className={cn('w-[44px] h-[44px] sm:w-[46px] sm:h-[46px] rounded-[16px] shrink-0', blockSoft)} />
          <div className={cn('w-[44px] h-[44px] sm:w-[46px] sm:h-[46px] rounded-[16px] shrink-0', blockSoft)} />
          <div className={cn('w-[44px] h-[44px] sm:w-[46px] sm:h-[46px] rounded-[16px] shrink-0', blockSoft)} />
          <div className={cn('w-[44px] h-[44px] sm:w-[46px] sm:h-[46px] rounded-[16px] shrink-0', blockSoft)} />
        </div>
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className={cn('h-[74px] rounded-2xl border p-3 flex flex-col justify-between', surface)}>
            <div className={cn('h-3 w-16 rounded-md', blockSoft)} />
            <div className={cn('h-5 w-12 rounded-md', block)} />
          </div>
        ))}
      </div>

      {/* Progression Card */}
      <div className={cn('rounded-2xl border p-4 space-y-2.5', surface)}>
        <div className="flex items-center justify-between">
          <div className={cn('h-4 w-32 rounded-md', block)} />
          <div className={cn('h-4 w-16 rounded-md', blockSoft)} />
        </div>
        <div className={cn('h-2.5 w-full rounded-full', blockSoft)} />
      </div>

      {/* Story Highlights Strip */}
      <div className={cn('rounded-[22px] border p-3.5 flex items-center gap-4 overflow-hidden', surface)}>
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex flex-col items-center gap-1.5 shrink-0">
            <div className={cn('w-14 h-14 sm:w-16 sm:h-16 rounded-full', block)} />
            <div className={cn('h-2.5 w-12 rounded-md', blockSoft)} />
          </div>
        ))}
      </div>

      {/* Tabs Bar */}
      <div className={cn('rounded-2xl border p-2 flex gap-2', surface)}>
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className={cn('h-9 flex-1 rounded-xl', blockSoft)} />
        ))}
      </div>

      {/* Content Grid */}
      <ProfileContentSkeleton isDark={dark} viewMode="grid" activeTab="posts" />
      </div>
    </div>
  );
}

export function StoriesSkeleton({ isDark, count = 5, standalone = false }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-arv-surface-inset border-white/10'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_82%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  const cards = Array.from({ length: count }).map((_, idx) => (
    <div
      key={idx}
      className={cn(
        'relative aspect-[3/4.5] rounded-3xl overflow-hidden border p-3.5 flex flex-col justify-between animate-pulse',
        surface
      )}
      aria-hidden="true"
    >
      <div className="flex items-center justify-between">
        <div className={cn('w-10 h-10 rounded-full', block)} />
        <div className={cn('w-12 h-5 rounded-full', blockSoft)} />
      </div>
      <div className="space-y-2">
        <div className={cn('h-3.5 w-24 rounded-md', block)} />
        <div className={cn('h-3 w-16 rounded-md', blockSoft)} />
      </div>
    </div>
  ));

  if (!standalone) return <>{cards}</>;

  return (
    <div
      className="max-w-6xl mx-auto px-4 pt-4 pb-24 space-y-4"
      aria-busy="true"
      aria-label="Loading vibes"
    >
      <DevWaitBanner fallbackLabel="Loading Vibes stories and media URLs..." />
      <div className={cn('h-11 rounded-2xl border motion-safe:animate-pulse', surface)} />
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
        {cards}
      </div>
    </div>
  );
}

export function NotificationsSkeleton({ isDark, count = 6 }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-arv-surface-raised border-white/[0.11]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_96%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_68%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div className="space-y-2.5" aria-busy="true" aria-label="Loading notifications">
      <DevWaitBanner fallbackLabel="Fetching notifications inbox..." />
      <div className="space-y-2.5 motion-safe:animate-pulse">
        {Array.from({ length: count }).map((_, idx) => (
          <div key={idx} className={cn('flex items-center gap-3.5 p-3.5 rounded-2xl border', surface)}>
            <div className={cn('w-11 h-11 rounded-full shrink-0', block)} />
            <div className="flex-1 min-w-0 space-y-2">
              <div className={cn('h-3.5 w-3/4 rounded-md', block)} />
              <div className={cn('h-3 w-1/3 rounded-md', blockSoft)} />
            </div>
            <div className={cn('w-2.5 h-2.5 rounded-full shrink-0', block)} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ConversationsSkeleton({ isDark, count = 7 }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-arv-surface-raised border-white/[0.11]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_96%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_68%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div className="space-y-2" aria-busy="true" aria-label="Loading conversations">
      <DevWaitBanner fallbackLabel="Hydrating conversations, presence, and unread counts..." />
      <div className="space-y-2 motion-safe:animate-pulse">
        {Array.from({ length: count }).map((_, idx) => (
          <div key={idx} className={cn('flex items-center gap-3 p-3 rounded-2xl border', surface)}>
            <div className={cn('w-12 h-12 rounded-full shrink-0', block)} />
            <div className="flex-1 min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className={cn('h-3.5 w-32 rounded-md', block)} />
                <div className={cn('h-3 w-10 rounded-md', blockSoft)} />
              </div>
              <div className={cn('h-3 w-48 rounded-md', blockSoft)} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ChatSkeleton({ isDark }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] border-white/[0.08] backdrop-blur'
    : 'bg-white/90 border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm backdrop-blur';
  const bubbleLeft = dark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border border-white/[0.07]' : 'bg-white border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-2xs';
  const bubbleRight = dark
    ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_82%,transparent)] border border-arvdoul-purple/25'
    : 'bg-arvdoul-purple/[0.08] border border-arvdoul-purple/20';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_88%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div
      className={cn(
        'flex flex-col flex-1 min-h-[70dvh] w-full',
        'arv-page'
      )}
      aria-busy="true"
      aria-label="Loading conversation"
    >
      <div className={cn('px-4 py-3 border-b flex items-center gap-3 motion-safe:animate-pulse', surface)}>
        <div
          className="w-10 h-10 rounded-full shrink-0 p-[2px] opacity-60"
          style={{ background: BRAND_GRADIENT }}
        >
          <div className={cn('w-full h-full rounded-full', dark ? 'bg-arv-surface-raised' : 'bg-white')} />
        </div>
        <div className="space-y-1.5 flex-1">
          <div className={cn('h-3.5 w-36 rounded-md', block)} />
          <div className={cn('h-2.5 w-20 rounded-md', blockSoft)} />
        </div>
      </div>

      <div className="flex-1 max-w-4xl w-full mx-auto px-4 py-5 space-y-3.5">
        <DevWaitBanner fallbackLabel="Loading thread history and participant keys..." />
        <div className="space-y-3.5 motion-safe:animate-pulse">
          <div className={cn('h-12 w-56 rounded-2xl rounded-bl-sm', bubbleLeft)} />
          <div className={cn('h-14 w-64 rounded-2xl rounded-br-sm ml-auto', bubbleRight)} />
          <div className={cn('h-16 w-72 rounded-2xl rounded-bl-sm', bubbleLeft)} />
          <div className={cn('h-11 w-48 rounded-2xl rounded-br-sm ml-auto', bubbleRight)} />
          <div className={cn('h-14 w-60 rounded-2xl rounded-bl-sm', bubbleLeft)} />
        </div>
      </div>

      <div className={cn('p-3 border-t flex items-center gap-2 motion-safe:animate-pulse', surface)}>
        <div className={cn('h-11 flex-1 rounded-full', block)} />
        <div className={cn('h-11 w-11 rounded-full shrink-0', block)} />
      </div>
    </div>
  );
}

export function SparksSkeleton({ isDark }) {
  const dark = resolveIsDark(isDark);
  const frame = dark
    ? 'bg-arv-surface-raised border-white/10'
    : 'bg-white border-arv-line shadow-lg';
  const block = dark ? 'bg-white/10' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_68%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div
      className={cn(
        'h-full w-full flex flex-col items-center justify-center p-4',
        'arv-page'
      )}
      aria-busy="true"
      aria-label="Loading sparks"
    >
      <div className="w-full max-w-[420px]">
        <DevWaitBanner fallbackLabel="Loading Sparks video feed..." />
      </div>
      <div className={cn('relative w-full max-w-[420px] h-[78dvh] max-h-[760px] rounded-3xl border overflow-hidden p-4 flex flex-col justify-between motion-safe:animate-pulse', frame)}>
        <div className="flex items-center justify-between">
          <div className={cn('h-8 w-36 rounded-full', blockSoft)} />
          <div className={cn('h-9 w-9 rounded-full', block)} />
        </div>

        <div className="flex items-end justify-between gap-4">
          <div className="flex-1 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <div className={cn('w-10 h-10 rounded-full', block)} />
              <div className={cn('h-3.5 w-28 rounded-md', block)} />
            </div>
            <div className={cn('h-3.5 w-full rounded-md', blockSoft)} />
            <div className={cn('h-3 w-3/4 rounded-md', blockSoft)} />
          </div>

          <div className="flex flex-col items-center gap-3 pb-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className={cn('w-11 h-11 rounded-full', block)} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function CommentsSkeleton({
  isDark,
  count = 5,
  compact = false,
  label = 'Loading comments...',
}) {
  const dark = resolveIsDark(isDark);
  const divider = dark ? 'border-white/[0.06]' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_88%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';
  const lineWidths = ['w-11/12', 'w-4/5', 'w-3/4'];

  return (
    <div
      className={cn('w-full', compact ? 'py-2 space-y-2' : 'px-4 py-3 space-y-3')}
      aria-busy="true"
      aria-live="polite"
      aria-label={label}
    >
      {!compact && (
        <div className="flex items-center gap-2 pb-1">
          <span
            aria-hidden="true"
            className="w-3.5 h-3.5 rounded-full border-2 border-arvdoul-purple/70 border-t-transparent animate-spin shrink-0"
          />
          <span className={cn('text-xs font-medium', dark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary')}>
            {label}
          </span>
        </div>
      )}
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className={cn(
            'flex items-start gap-3 pb-3 animate-pulse',
            idx < count - 1 ? `border-b ${divider}` : ''
          )}
        >
          <div className={cn('w-9 h-9 rounded-full shrink-0', block)} />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-2">
              <div className={cn('h-3.5 w-28 rounded-md', block)} />
              <div className={cn('h-2.5 w-14 rounded-md', blockSoft)} />
            </div>
            <div className="space-y-1.5">
              <div className={cn('h-3.5 rounded-md', lineWidths[idx % lineWidths.length], block)} />
              {idx % 2 === 0 && <div className={cn('h-3 w-2/3 rounded-md', blockSoft)} />}
            </div>
            {!compact && (
              <div className="flex items-center gap-3 pt-0.5">
                <div className={cn('h-3 w-10 rounded-md', blockSoft)} />
                <div className={cn('h-3 w-10 rounded-md', blockSoft)} />
                <div className={cn('h-3 w-12 rounded-md', blockSoft)} />
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DiscoverySkeleton({ isDark }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_88%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div
      className="max-w-5xl mx-auto px-4 pt-4 pb-24 space-y-4"
      aria-busy="true"
      aria-label="Loading discovery"
    >
      <DevWaitBanner fallbackLabel="Querying search and discovery results..." />
      <div className="space-y-4 motion-safe:animate-pulse">
        <div className={cn('h-12 rounded-2xl border p-2.5 flex items-center gap-3', surface)}>
          <div className={cn('w-5 h-5 rounded-full shrink-0', block)} />
          <div className={cn('h-4 flex-1 rounded-md', blockSoft)} />
        </div>
        <div className="flex gap-2 overflow-hidden">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className={cn('h-9 w-24 rounded-xl border shrink-0', surface)} />
          ))}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
            <div key={i} className={cn('aspect-[4/5] rounded-2xl border p-3 flex flex-col justify-end gap-2', surface)}>
              <div className={cn('h-3.5 w-3/4 rounded-md', block)} />
              <div className={cn('h-3 w-1/2 rounded-md', blockSoft)} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function EditorSkeleton({ isDark }) {
  const dark = resolveIsDark(isDark);
  const surface = dark
    ? 'bg-arv-surface-raised border-white/[0.08]'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm';
  const block = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_88%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_85%,transparent)]';
  const blockSoft = dark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)]' : 'bg-arv-surface-inset';

  return (
    <div
      className={cn(
        'h-[100dvh] w-full flex flex-col motion-safe:animate-pulse',
        'arv-page'
      )}
      aria-busy="true"
      aria-label="Loading studio"
    >
      <div className={cn('h-14 px-4 border-b flex items-center justify-between', surface)}>
        <div className="flex items-center gap-2">
          <div className={cn('w-10 h-10 rounded-full', blockSoft)} />
          <div className={cn('h-4 w-32 rounded-md', block)} />
        </div>
        <div className={cn('h-9 w-24 rounded-full', block)} />
      </div>
      <div className="flex-1 p-4 flex items-center justify-center">
        <div className={cn('w-full max-w-3xl aspect-video rounded-3xl border', surface)} />
      </div>
      <div className={cn('h-32 px-4 py-3 border-t space-y-2', surface)}>
        <div className={cn('h-8 w-full rounded-xl', blockSoft)} />
        <div className={cn('h-14 w-full rounded-xl', blockSoft)} />
      </div>
    </div>
  );
}

export function RouteSkeletonFallback({ pathname = '', isDark }) {
  const dark = resolveIsDark(isDark);
  const path = String(pathname || '').toLowerCase();

  if (path === '/' || path.startsWith('/home')) return <FeedSkeleton isDark={dark} />;
  if (path.startsWith('/stories') || path.startsWith('/vibes') || path.startsWith('/story/')) {
    return <StoriesSkeleton isDark={dark} standalone />;
  }
  if (path.startsWith('/sparks') || path.startsWith('/videos') || path.startsWith('/reels')) {
    return <SparksSkeleton isDark={dark} />;
  }
  if (path.startsWith('/explore') || path.startsWith('/search')) {
    return <DiscoverySkeleton isDark={dark} />;
  }
  if (
    path.startsWith('/video-editor') ||
    path.startsWith('/audio-editor') ||
    path.startsWith('/thumbnail-designer') ||
    path.startsWith('/create-story')
  ) {
    return <EditorSkeleton isDark={dark} />;
  }
  if (path.startsWith('/create-post') || path.startsWith('/edit/')) {
    return <FeedSkeleton isDark={dark} count={1} />;
  }
  if (path.startsWith('/messages/')) return <ChatSkeleton isDark={dark} />;
  if (path.startsWith('/messages')) {
    return (
      <div className="max-w-3xl mx-auto px-4 pt-4 pb-24">
        <ConversationsSkeleton isDark={dark} />
      </div>
    );
  }
  if (path.startsWith('/notifications')) {
    return (
      <div className="max-w-2xl mx-auto px-4 pt-4 pb-24">
        <NotificationsSkeleton isDark={dark} />
      </div>
    );
  }
  if (
    path.includes('/connections') ||
    path.includes('/followers') ||
    path.includes('/following') ||
    path.includes('/friends')
  ) {
    return (
      <div className="max-w-3xl mx-auto px-4 pt-2 sm:pt-4 pb-24">
        <ConnectionsSkeleton isDark={dark} includeHeader />
      </div>
    );
  }
  if (path.startsWith('/profile') || path.startsWith('/passport')) {
    return <ProfileSkeleton isDark={dark} />;
  }

  return (
    <div className="max-w-3xl mx-auto px-4 pt-4 pb-24">
      <NotificationsSkeleton isDark={dark} count={5} />
    </div>
  );
}

export default Skeleton;
