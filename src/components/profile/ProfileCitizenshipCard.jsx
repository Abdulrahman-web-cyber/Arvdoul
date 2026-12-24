// src/components/profile/ProfileCitizenshipCard.jsx
//
// Institutional Digital Nation Citizenship Card for Profile embedding.
// Adheres to Zero-Pill discipline, heraldic dignity, and real system telemetry.

import { memo, useState, useEffect } from "react";
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Stamp, ArrowRight, ChevronRight, Landmark, Swords, Palette, ScrollText, Crown } from "lucide-react";
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import passportService from '../../services/passportService';

const STAMP_ICONS = {
  landmark: Landmark,
  shield: ShieldCheck,
  sword: Swords,
  palette: Palette,
  scroll: ScrollText,
  crown: Crown,
};

export const ProfileCitizenshipCard = memo(function ProfileCitizenshipCard({
  userId,
  viewerId = null,
  profile = {},
  isOwner = false,
  theme = 'dark',
  className = '',
}) {
  const navigate = useNavigate();
  const isDark = theme === 'dark' || theme === 'midnight';
  const [passport, setPassport] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    if (!userId) return;

    // Pass the real viewer so the card resolves the same relationship (and
    // capability decision) the passport screen does; a null viewer always
    // resolves PUBLIC and under-reports for followers/connections.
    passportService.getPassport(userId, viewerId || (isOwner ? userId : null), profile)
      .then((data) => {
        if (mounted) {
          setPassport(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [userId, viewerId, isOwner, profile]);

  if (loading) {
    return (
      <div className={cn(
        "p-6 rounded-3xl border animate-pulse",
        isDark ? "bg-[color-mix(in_srgb,var(--arv-bg-dark)_40%,transparent)] border-arv-line-strong" : "bg-white border-arv-line",
        className
      )}>
        <div className="h-6 w-48 bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_30%,transparent)] rounded mb-4" />
        <div className="h-20 bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_20%,transparent)] rounded-2xl mb-4" />
        <div className="h-10 bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_20%,transparent)] rounded-xl" />
      </div>
    );
  }

  if (!passport) {
    return null;
  }

  const unlockedStamps = passport.visaStamps?.filter((s) => s.verified) || [];

  return (
    <div className={cn(
      "rounded-3xl border relative overflow-hidden transition-all shadow-xl backdrop-blur",
      isDark
        ? "bg-white/[0.025] border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-arv-ink-muted shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
        : "bg-gradient-to-b from-white via-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)]/20 to-[var(--arv-surface-inset)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-arv-ink",
      className
    )}>
      {/* Decorative Guilloche Border Element */}
      <div className="absolute top-0 right-0 w-32 h-32 bg-[color-mix(in_srgb,var(--arv-warning)_5%,transparent)] rounded-full blur-2xl pointer-events-none" />

      {/* Card Header: National Sovereign Crest & Title */}
      <div className="p-5 sm:p-6 border-b border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] flex items-center justify-center text-[var(--arv-warning)] font-bold shrink-0">
            <ShieldCheck className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <span className="text-[10px] uppercase font-bold tracking-[0.25em] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] block font-mono">
              Arvdoul Digital Commonwealth
            </span>
            <h3 className="text-sm font-extrabold text-arv-ink dark:text-onmedia">
              Sovereign Citizenship Dossier
            </h3>
            <span className="text-[10px] text-arv-ink-muted font-mono">
              ID • {passport.citizenId}
            </span>
          </div>
        </div>

        <span className={cn(
          "text-[10px] font-mono font-bold px-2 py-0.5 rounded border uppercase",
          isDark ? "border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)]" : "border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)]"
        )}>
          {passport.citizenTier?.tier || '—'}
        </span>
      </div>

      {/* Core Demographic & Civic Metrics */}
      <div className="p-5 sm:p-6 space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
          <div className={cn(
            "p-3 rounded-2xl border",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_70%,transparent)] border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <span className="text-[9px] uppercase tracking-wider text-arv-ink-muted block font-mono">Rank Title</span>
            <span className="font-bold text-[var(--arv-info)] mt-0.5 block truncate">
              {passport.rankTitle || '—'}
            </span>
          </div>

          <div className={cn(
            "p-3 rounded-2xl border",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_70%,transparent)] border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <span className="text-[9px] uppercase tracking-wider text-arv-ink-muted block font-mono">Civic Level</span>
            <span className="font-bold text-[var(--arv-warning)] mt-0.5 block tabular-nums">
              Level {passport.level ?? '—'}
            </span>
          </div>

          <div className={cn(
            "p-3 rounded-2xl border",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_70%,transparent)] border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <span className="text-[9px] uppercase tracking-wider text-arv-ink-muted block font-mono">Active Days</span>
            <span className="font-bold text-[var(--arv-success)] mt-0.5 block tabular-nums">
              {passport.activeDaysCount ?? '—'}
            </span>
          </div>

          <div className={cn(
            "p-3 rounded-2xl border",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_70%,transparent)] border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <span className="text-[9px] uppercase tracking-wider text-arv-ink-muted block font-mono">Visa Stamps</span>
            <span className="font-bold text-[var(--arv-brand-violet)] mt-0.5 block tabular-nums">
              {unlockedStamps.length} Verified
            </span>
          </div>
        </div>

        {/* Visa Stamps Showcase Strip */}
        <div className="pt-2">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] uppercase font-bold tracking-wider text-arv-ink-muted font-mono flex items-center gap-1.5">
              <Stamp className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
              <span>National Visa Seals ({unlockedStamps.length})</span>
            </span>
            <button
              type="button"
              onClick={() => navigate(isOwner ? '/passport' : `/passport/${userId}`)}
              className="text-[11px] text-[var(--arv-warning)] hover:text-[var(--arv-warning)] flex items-center gap-0.5 font-semibold cursor-pointer"
            >
              <span>View All</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
            {unlockedStamps.map((stamp) => {
              const StampGlyph = STAMP_ICONS[stamp.iconKey] || Stamp;
              return (
                <div
                  key={stamp.id}
                  title={`${stamp.title} (${stamp.code})`}
                  className={cn(
                    "flex items-center gap-2 p-2.5 rounded-xl border shrink-0 text-left min-w-[150px]",
                    isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]" : "bg-white border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]"
                  )}
                >
                  <span className="w-7 h-7 rounded-lg bg-[color-mix(in_srgb,var(--arv-warning)_12%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] flex items-center justify-center text-[var(--arv-warning)] shrink-0">
                    <StampGlyph className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <span className="text-[9px] font-mono uppercase text-arv-ink-muted block truncate">{stamp.code}</span>
                    <span className="text-xs font-bold text-arv-ink dark:text-arv-ink block truncate">{stamp.title}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Primary Call to Action: Full Passport Inspection */}
        <div className="pt-2 flex flex-col sm:flex-row items-center gap-2">
          <button
            type="button"
            onClick={() => navigate(isOwner ? '/passport' : `/passport/${userId}`)}
            style={{ background: BRAND_GRADIENT }}
            className="w-full sm:flex-1 min-h-[44px] py-3 px-4 rounded-2xl hover:brightness-110 text-onmedia text-xs font-bold shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Open Sovereign Passport Booklet</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => navigate('/progress')}
            className={cn(
              "w-full sm:w-auto min-h-[44px] py-3 px-4 rounded-2xl border text-xs font-semibold transition-colors cursor-pointer",
              isDark ? "border-white/10 hover:bg-white/[0.06] text-arv-ink-muted" : "border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink"
            )}
          >
            <span>Progression Track</span>
          </button>
        </div>
      </div>
    </div>
  );
});

export default ProfileCitizenshipCard;
