import { Eye, CheckCircle2, Radio } from 'lucide-react';
import LazyImage from '../Shared/LazyImage.jsx';
import { formatCount } from '../../lib/searchUtils.jsx';
import { resolveActorName, resolveAvatarUrl } from '../../services/profileReadModel.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';

function formatElapsedShort(startTimeIso) {
  if (!startTimeIso) return null;
  const startedMs = new Date(startTimeIso).getTime();
  if (!Number.isFinite(startedMs)) return null;
  const mins = Math.max(0, Math.floor((Date.now() - startedMs) / 60000));
  if (mins < 1) return 'Just started';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function LiveDiscoverySkeleton({ isDark }) {
  return (
    <div
      className={
        isDark
          ? 'rounded-2xl overflow-hidden border border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] animate-pulse'
          : 'rounded-2xl overflow-hidden border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] bg-white shadow-sm animate-pulse'
      }
    >
      <div className={isDark ? 'aspect-video bg-white/[0.06]' : 'aspect-video bg-[color-mix(in_srgb,var(--arv-surface-secondary)_80%,transparent)]'} />
      <div className="p-4 flex items-start gap-3">
        <div className={isDark ? 'w-10 h-10 rounded-full bg-white/[0.08] shrink-0' : 'w-10 h-10 rounded-full bg-arv-surface-secondary shrink-0'} />
        <div className="flex-1 min-w-0 space-y-2">
          <div className={isDark ? 'h-4 w-3/4 rounded bg-white/[0.08]' : 'h-4 w-3/4 rounded bg-arv-surface-secondary'} />
          <div className={isDark ? 'h-3 w-1/2 rounded bg-white/[0.06]' : 'h-3 w-1/2 rounded bg-arv-surface-inset'} />
          <div className={isDark ? 'h-3 w-2/3 rounded bg-white/[0.05]' : 'h-3 w-2/3 rounded bg-arv-surface-inset'} />
        </div>
      </div>
    </div>
  );
}

export default function LiveDiscoveryCard({ stream, isDark, materialTier = 'liquid', onWatch }) {
  const hostName = resolveActorName(
    [stream?.streamerName, stream?.userName, stream?.userProfile?.displayName, stream?.streamerUsername],
    stream?.userId
  );
  const avatarUrl = resolveAvatarUrl(stream?.streamerAvatar || stream?.userProfile?.photoURL, hostName, stream?.userId);
  const elapsed = formatElapsedShort(stream?.startTime);
  const category = stream?.category || 'General';
  const coinGoal = Number(stream?.monetization?.coinGoal) || 0;
  const giftsEnabled = stream?.monetization?.giftsEnabled !== false;
  const tipsEnabled = stream?.monetization?.tipsEnabled !== false;

  const monetizationLabel = coinGoal > 0
    ? `Goal: ${formatCount(coinGoal)} coins`
    : (giftsEnabled && tipsEnabled
      ? 'Gifts & Tips on'
      : giftsEnabled
        ? 'Gifts on'
        : tipsEnabled
          ? 'Tips on'
          : 'Chat only');

  return (
    <button
      type="button"
      data-material-tier={materialTier}
      onClick={() => onWatch(stream)}
      className={
        isDark
          ? 'group text-left w-full rounded-2xl overflow-hidden border border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] hover:border-white/20 transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple shadow-lg'
          : 'group text-left w-full rounded-2xl overflow-hidden border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] bg-white hover:border-arv-line transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple shadow-sm hover:shadow-md'
      }
    >
      {/* 16:9 Ambient Stage */}
      <div className="aspect-video relative overflow-hidden bg-arv-canvas-elevated text-onmedia flex items-center justify-center">
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-25 group-hover:opacity-35 transition-opacity duration-300"
          style={{ background: BRAND_GRADIENT }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-black/35"
        />

        {/* Host Centerpiece */}
        <div className="relative z-10 flex flex-col items-center">
          <div className="relative">
            <LazyImage
              src={avatarUrl}
              alt={hostName}
              className="w-16 h-16 rounded-full object-cover border-2 border-white/25 shadow-lg transition-transform duration-300 group-hover:scale-105"
              loading="lazy"
            />
            <span
              aria-hidden="true"
              className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-[var(--arv-error)] border-2 border-[var(--arv-canvas-elevated)] flex items-center justify-center"
            >
              <Radio className="w-2.5 h-2.5 text-onmedia" />
            </span>
          </div>
        </div>

        {/* Top Bar Overlays */}
        <div className="absolute top-3 left-3 right-3 z-10 flex items-center justify-between gap-2">
          <span className="px-2.5 py-1 rounded-md bg-[var(--arv-error)] text-onmedia text-[11px] font-semibold tracking-wide flex items-center gap-1.5 tabular-nums">
            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
            LIVE{elapsed ? ` · ${elapsed}` : ''}
          </span>
          <span className="px-2.5 py-1 rounded-md bg-black/65 backdrop-blur border border-white/10 text-onmedia text-[11px] font-medium flex items-center gap-1.5 tabular-nums">
            <Eye className="w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
            {formatCount(stream?.viewerCount)}
          </span>
        </div>

        {/* Bottom Subtle Category Stamp */}
        <div className="absolute bottom-2.5 left-3 right-3 z-10 flex items-center justify-between text-[11px] text-[color-mix(in_srgb,var(--arv-text-muted)_90%,transparent)]">
          <span className="font-medium truncate">{category}</span>
          <span className="opacity-85 group-hover:opacity-100 transition-opacity font-medium">
            Tap to watch
          </span>
        </div>
      </div>

      {/* Card Body */}
      <div className="p-4 flex items-start gap-3">
        <LazyImage
          src={avatarUrl}
          alt=""
          aria-hidden="true"
          className="w-10 h-10 rounded-full object-cover shrink-0 border border-white/10"
          loading="lazy"
        />
        <div className="min-w-0 flex-1">
          <h3 className={isDark ? 'font-semibold text-[15px] leading-snug text-onmedia truncate' : 'font-semibold text-[15px] leading-snug text-arv-ink truncate'}>
            {stream?.title || 'Untitled live broadcast'}
          </h3>
          <div className="flex items-center gap-1 mt-0.5">
            <span className={isDark ? 'text-xs font-medium text-arv-ink-muted truncate' : 'text-xs font-medium text-arv-ink truncate'}>
              {hostName}
            </span>
            {stream?.streamerVerified && (
              <CheckCircle2 className="w-3.5 h-3.5 text-arvdoul-blue shrink-0" aria-label="Verified creator" />
            )}
          </div>
          <p className={isDark ? 'text-[11px] text-arv-ink-muted mt-1 truncate tabular-nums' : 'text-[11px] text-arv-ink-secondary mt-1 truncate tabular-nums'}>
            {category} · {monetizationLabel}
          </p>
        </div>
      </div>
    </button>
  );
}
