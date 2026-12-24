// src/screens/CreatePost/sections/ComposerControlCenter.jsx
import { useMemo, useState } from 'react';
import {
  Globe,
  Users,
  Lock,
  Sparkles,
  Megaphone,
  BadgeCheck,
  BarChart2,
  Calendar,
  Link as LinkIcon,
  Headphones,
  Film,
  Image as ImageIcon,
} from 'lucide-react';
import { useCreatePostState } from '../CreatePostContext.jsx';
import { COMPOSER_SECTIONS, SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { ModerationStatus, ReviewSummary } from '../ComposerPanels.jsx';
import { LazyImage } from '../../../components/Shared/LazyImage.jsx';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import { pickDisplayName, deriveHandle } from '../../../services/profileReadModel.js';
import { getSafeAvatarUrl } from '../../../utils/avatarUtils.js';
import { useAuth } from '../../../context/AuthContext.jsx';
import PublishingIdentitySection from './PublishingIdentitySection.jsx';
import AudienceDistributionSection from './AudienceDistributionSection.jsx';
import EngagementCommunitySection from './EngagementCommunitySection.jsx';
import CommercialPartnershipsSection from './CommercialPartnershipsSection.jsx';
import CreatorProgramsSection from './CreatorProgramsSection.jsx';
import PromotionIntentSection from './PromotionIntentSection.jsx';
import ComposerAnalyticsSection from './ComposerAnalyticsSection.jsx';
import SafetyAccessibilitySection from './SafetyAccessibilitySection.jsx';
import SchedulingLifecycleSection from './SchedulingLifecycleSection.jsx';

function LivePostPreviewCard({ state, user }) {
  const authorName = pickDisplayName([user?.displayName, user?.name, user?.username], { fallback: 'A member' });
  const handle = deriveHandle(user?.username);
  const avatar = getSafeAvatarUrl(user?.photoURL, authorName, user?.uid);
  const visibility = state.visibility || 'public';
  const VisibilityIcon = visibility === 'private' ? Lock : visibility === 'connections' || visibility === 'followers' ? Users : Globe;
  const visibilityLabel =
    visibility === 'private'
      ? 'Only me'
      : visibility === 'connections'
      ? 'Connections'
      : visibility === 'followers'
      ? 'Followers'
      : 'Public';

  const mediaList = Array.isArray(state.mediaItems) ? state.mediaItems : [];
  const plainText = useMemo(() => {
    const raw = typeof state.content === 'string' ? state.content : '';
    return raw.replace(/<[^>]+>/g, '').trim();
  }, [state.content]);

  const disclosure = state.commercialSettings?.disclosureType || 'none';
  const hasPoll = state.postType === 'poll' && Array.isArray(state.typeData?.poll?.options);
  const hasEvent = state.postType === 'event' && (state.typeData?.event?.title || state.typeData?.event?.date);
  const hasLink = state.postType === 'link' && state.typeData?.link?.url;
  const hasAudio = state.postType === 'audio' && (state.typeData?.audio?.title || state.typeData?.audio?.url);

  return (
    <section
      aria-label="Live feed post preview"
      className={`${SURFACE_GLASS_CLASS} p-4 space-y-3 relative overflow-hidden`}
    >
      <div className="absolute top-0 inset-x-0 h-[2px]" style={{ background: BRAND_GRADIENT }} />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-arv-ink-secondary dark:text-arv-ink-secondary">
          Feed Preview
        </span>
        <div className="flex items-center gap-1.5">
          {state.promotionIntent?.enabled && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)]">
              <Sparkles className="w-3 h-3" aria-hidden="true" />
              <span>Ad Draft</span>
            </span>
          )}
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-arv-surface-inset dark:bg-arv-surface-raised text-arv-ink-secondary dark:text-arv-ink">
            <VisibilityIcon className="w-3 h-3" aria-hidden="true" />
            <span>{visibilityLabel}</span>
          </span>
        </div>
      </div>

      {/* Author Row */}
      <div className="flex items-center gap-2.5">
        <LazyImage
          src={avatar}
          alt={authorName}
          className="w-9 h-9 rounded-full object-cover shrink-0 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/15"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-xs font-bold text-arv-ink dark:text-arv-ink truncate">{authorName}</span>
            {user?.isVerified && <BadgeCheck className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />}
          </div>
          <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
            {handle ? `@${handle}` : 'Arvdoul Citizen'} · {state.scheduledTime ? 'Scheduled' : 'Just now'}
          </p>
        </div>
      </div>

      {/* Commercial / Partnership Disclosure */}
      {disclosure !== 'none' && (
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-semibold bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)] border border-[color-mix(in_srgb,var(--arv-info)_20%,transparent)]">
          <Megaphone className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>
            {disclosure === 'paid_partnership'
              ? `Paid partnership${state.commercialSettings?.brandPartnerName ? ` with ${state.commercialSettings.brandPartnerName}` : ''}`
              : disclosure === 'sponsored_ad'
              ? 'Sponsored post'
              : 'Promotional / Affiliate'}
          </span>
        </div>
      )}

      {/* Body text */}
      {plainText ? (
        <p className="text-xs leading-relaxed text-arv-ink dark:text-arv-ink line-clamp-4 whitespace-pre-line">
          {plainText}
        </p>
      ) : null}

      {/* Media strip */}
      {mediaList.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5">
          {mediaList.slice(0, 3).map((m, idx) => {
            const thumb = m.thumbnailUrl || m.thumbnail || m.preview || m.url;
            const isVideo = m.type?.startsWith('video') || m.file?.type?.startsWith('video');
            return (
              <div
                key={m.id || idx}
                className="relative aspect-square rounded-xl overflow-hidden bg-arv-surface-inset dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 flex items-center justify-center"
              >
                {thumb ? (
                  <LazyImage src={thumb} alt={`Media ${idx + 1}`} className="w-full h-full object-cover" />
                ) : isVideo ? (
                  <Film className="w-5 h-5 text-arv-ink-muted" aria-hidden="true" />
                ) : (
                  <ImageIcon className="w-5 h-5 text-arv-ink-muted" aria-hidden="true" />
                )}
                {idx === 2 && mediaList.length > 3 && (
                  <div className="absolute inset-0 bg-black/55 text-onmedia text-xs font-bold flex items-center justify-center tabular-nums">
                    +{mediaList.length - 3}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Specialized post-type card preview */}
      {hasPoll && (
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-arv-ink dark:text-arv-ink">
            <BarChart2 className="w-3.5 h-3.5 shrink-0 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]" aria-hidden="true" />
            <span className="truncate">{state.typeData.poll.question || 'Poll options'}</span>
          </div>
          {state.typeData.poll.options.filter(Boolean).slice(0, 2).map((opt, i) => (
            <div
              key={i}
              className="px-2.5 py-1 rounded-lg text-[11px] bg-white/80 dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] text-arv-ink-secondary dark:text-arv-ink truncate"
            >
              {opt}
            </div>
          ))}
        </div>
      )}

      {hasEvent && (
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] flex items-center gap-2 text-[11px]">
          <Calendar className="w-4 h-4 shrink-0 text-[var(--arv-warning)]" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold text-arv-ink dark:text-arv-ink truncate">
              {state.typeData.event.title || 'Community Event'}
            </p>
            {state.typeData.event.date && (
              <p className="text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                {new Date(state.typeData.event.date).toLocaleString()}
              </p>
            )}
          </div>
        </div>
      )}

      {hasLink && (
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] flex items-center gap-2 text-[11px]">
          <LinkIcon className="w-3.5 h-3.5 shrink-0 text-[var(--arv-info)]" aria-hidden="true" />
          <span className="truncate text-arv-ink dark:text-arv-ink">
            {state.typeData.link.title || state.typeData.link.url}
          </span>
        </div>
      )}

      {hasAudio && (
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] flex items-center gap-2 text-[11px]">
          <Headphones className="w-3.5 h-3.5 shrink-0 text-[var(--arv-success)]" aria-hidden="true" />
          <span className="truncate text-arv-ink dark:text-arv-ink">
            {state.typeData.audio.title || 'Audio Post'}
          </span>
        </div>
      )}
    </section>
  );
}

export default function ComposerControlCenter() {
  const { user, userProfile } = useAuth();
  const { state, dispatch } = useCreatePostState();
  const [activeKey, setActiveKey] = useState('identity');

  const jumpToSection = (key) => {
    setActiveKey(key);
    if (key === 'content') {
      dispatch({ type: 'SET_STEP', payload: 2 });
      return;
    }
    const el = document.getElementById(`composer-section-${key}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="max-w-6xl mx-auto py-5 pb-8 space-y-5">
      {/* Sticky 01..10 Jump Navigation */}
      <nav
        aria-label="Composer control center sections"
        className="sticky top-[64px] z-10 -mx-1 overflow-x-auto rounded-2xl border border-arv-line bg-arv-canvas px-2 py-2"
      >
        <div className="flex items-center gap-1.5 min-w-max">
          {COMPOSER_SECTIONS.map((sec) => {
            const isActive = activeKey === sec.key;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => jumpToSection(sec.key)}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  isActive
                    ? 'text-onmedia shadow-sm'
                    : 'text-arv-ink-secondary dark:text-arv-ink hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)] dark:hover:bg-arv-surface-raised'
                }`}
                style={isActive ? { background: BRAND_GRADIENT } : undefined}
              >
                {sec.label}
              </button>
            );
          })}
        </div>
      </nav>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-5">
          <div className="lg:hidden">
            <LivePostPreviewCard state={state} user={userProfile || user} />
          </div>
          <PublishingIdentitySection />
          <AudienceDistributionSection />
          <EngagementCommunitySection />
          <CommercialPartnershipsSection />
          <CreatorProgramsSection />
          <PromotionIntentSection />
          <ComposerAnalyticsSection />
          <SafetyAccessibilitySection />
          <SchedulingLifecycleSection />
        </div>

        <aside className="lg:col-span-4 space-y-4 lg:sticky lg:top-[128px]">
          <div className="hidden lg:block">
            <LivePostPreviewCard state={state} user={userProfile || user} />
          </div>
          <ReviewSummary />
          <ModerationStatus defaultOpen={true} />
        </aside>
      </div>
    </div>
  );
}

