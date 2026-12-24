// src/screens/Advertising/CampaignBuilderScreen.jsx
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Wallet } from 'lucide-react';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { toast } from 'sonner';
import { useAuth } from '../../context/AuthContext.jsx';
import advertisingService from '../../services/advertisingService.js';
import { getFirestoreService } from '../../services/firestoreService.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import {
  AD_OBJECTIVES,
  AD_PLACEMENTS,
  INPUT_CLASS,
  PROMOTION_KINDS,
  SURFACE_GLASS_CLASS,
} from '../CreatePost/createPostConstants.js';

export default function CampaignBuilderScreen() {
  const navigate = useNavigate();
  const { hasTopAppBar } = useLayoutChrome();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();

  const [title, setTitle] = useState(
    searchParams.get('postId') ? 'Post Promotion Campaign' : ''
  );
  const [promotionKind, setPromotionKind] = useState(
    searchParams.get('kind') || (searchParams.get('postId') ? 'post' : 'website')
  );
  const [objective, setObjective] = useState(searchParams.get('objective') || 'reach');
  const [sourcePostId, setSourcePostId] = useState(searchParams.get('postId') || '');
  const [adAuthorizationCode, setAdAuthorizationCode] = useState(
    searchParams.get('authCode') || ''
  );
  const [placements, setPlacements] = useState(['home']);
  const [budgetType, setBudgetType] = useState('daily');
  const [budgetUsd, setBudgetUsd] = useState('15');
  const [durationDays, setDurationDays] = useState('7');
  const [bidCapCents, setBidCapCents] = useState('150');
  const [dailyFrequencyCap, setDailyFrequencyCap] = useState('3');
  const [headline, setHeadline] = useState('');
  const [bodyCopy, setBodyCopy] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [destinationUrl, setDestinationUrl] = useState('');
  const [ctaLabel, setCtaLabel] = useState('Learn More');
  const [searchKeywordsText, setSearchKeywordsText] = useState('');
  const [complianceNotes, setComplianceNotes] = useState('');
  const [submitNow, setSubmitNow] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [myPosts, setMyPosts] = useState([]);
  const [adAccount, setAdAccount] = useState(null);

  useEffect(() => {
    if (!user?.uid) return undefined;
    let active = true;
    Promise.all([
      advertisingService.getOrCreateAdAccount('USD').catch(() => null),
      getFirestoreService().getPostsByUser(user.uid, { limit: 15, forceRefresh: false }).catch(() => []),
    ]).then(([accRes, posts]) => {
      if (!active) return;
      if (accRes?.account) setAdAccount(accRes.account);
      if (Array.isArray(posts)) setMyPosts(posts.filter((p) => p && !p.isDeleted));
    });
    return () => {
      active = false;
    };
  }, [user?.uid]);

  const selectedPost = myPosts.find((p) => p.id === sourcePostId) || null;

  const togglePlacement = (id) => {
    setPlacements((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      return next.length > 0 ? next : ['home'];
    });
  };

  const handleSelectPost = (postId) => {
    setSourcePostId(postId);
    const found = myPosts.find((p) => p.id === postId);
    if (found) {
      if (!title.trim() || title === 'Post Promotion Campaign') {
        setTitle(`${(found.content || 'Post').slice(0, 40)} Campaign`);
      }
      if (!headline.trim()) setHeadline((found.content || '').slice(0, 80));
      if (!bodyCopy.trim()) setBodyCopy((found.content || '').slice(0, 240));
      const postThumb = found.thumbnailUrl || found.mediaUrl || found.media?.[0]?.url || '';
      if (!mediaUrl.trim() && postThumb) setMediaUrl(postThumb);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const budgetCents = Math.max(100, Math.round(Number(budgetUsd || 0) * 100));
    if (!title.trim()) {
      toast.error('Enter a campaign title.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await advertisingService.createAdCampaign({
        title: title.trim(),
        promotionKind,
        objective,
        sourcePostId: sourcePostId.trim() || null,
        adAuthorizationCode: adAuthorizationCode.trim(),
        placements,
        budgetType,
        budgetCents,
        bidCapCents: Math.max(10, Number(bidCapCents || 150)),
        dailyFrequencyCap: Math.max(1, Math.min(20, Number(dailyFrequencyCap || 3))),
        currency: 'USD',
        durationDays: Math.max(1, Math.min(90, Number(durationDays || 7))),
        headline: headline.trim() || title.trim(),
        body: bodyCopy.trim(),
        mediaUrl: mediaUrl.trim(),
        destinationUrl: destinationUrl.trim(),
        ctaLabel: ctaLabel.trim() || 'Learn More',
        complianceNotes: complianceNotes.trim(),
        submitForReview: submitNow,
        targeting: {
          keywords: searchKeywordsText
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        },
      });
      toast.success(
        submitNow
          ? 'Campaign created and submitted for ad review.'
          : 'Campaign saved as draft.'
      );
      navigate(res?.campaignId ? `/ads/analytics?campaignId=${encodeURIComponent(res.campaignId)}` : '/ads');
    } catch (err) {
      toast.error(err?.message || 'Could not create campaign.');
    } finally {
      setSubmitting(false);
    }
  };

  const isCreatorPostPromotion = promotionKind === 'post' || promotionKind === 'spark_video';
  const previewHeadline =
    headline.trim() ||
    title.trim() ||
    (isCreatorPostPromotion ? 'Your Sponsored Headline' : 'Your Ad Headline');
  const previewBody =
    bodyCopy.trim() ||
    selectedPost?.content ||
    (isCreatorPostPromotion
      ? 'Sponsored post preview across Arvdoul feeds.'
      : 'Promoted ad message preview across Arvdoul placements.');
  const previewMedia = mediaUrl.trim() || selectedPost?.thumbnailUrl || selectedPost?.mediaUrl || selectedPost?.media?.[0]?.url || '';
  const lowBalance = adAccount && Number(adAccount.balanceCents || 0) < 100;

  return (
    <div className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas text-arv-ink dark:text-onmedia px-4 sm:px-6 lg:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {!hasTopAppBar && (
              <button
                type="button"
                aria-label="Back to Advertising Center"
                onClick={() => navigate('/ads')}
                className="min-h-[44px] min-w-[44px] rounded-xl border border-arv-line dark:border-white/15 flex items-center justify-center hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            {!hasTopAppBar && (
              <div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                  Create Ad Campaign
                </h1>
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                  Spark-preserving promotion &amp; independent campaign builder
                </p>
              </div>
            )}
          </div>

          {adAccount && (
            <button
              type="button"
              onClick={() => navigate('/ads/billing')}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/15 text-xs font-semibold tabular-nums flex items-center gap-2"
            >
              <Wallet className="w-3.5 h-3.5 text-arvdoul-purple" />
              <span>Balance: ${(Number(adAccount.balanceCents || 0) / 100).toFixed(2)}</span>
            </button>
          )}
        </div>

        {lowBalance && (
          <div className="p-3.5 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="text-[var(--arv-warning)] dark:text-[var(--arv-warning)] font-medium">
              Your Ad Account balance is below $1.00. You can draft or submit now, and fund your account before activation.
            </span>
            <button
              type="button"
              onClick={() => navigate('/ads/billing')}
              className="min-h-[44px] px-3.5 py-1.5 rounded-xl bg-[var(--arv-warning)] text-onmedia font-semibold"
            >
              Fund Ad Account
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-4`}>
            <h2 className="text-sm font-semibold">1. Promotion Goal &amp; Format</h2>
            <div>
              <label htmlFor="camp-title" className="block text-xs font-medium mb-1">
                Campaign Name
              </label>
              <input
                id="camp-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Summer Collection Launch"
                className={INPUT_CLASS}
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {PROMOTION_KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setPromotionKind(k.id)}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    promotionKind === k.id
                      ? 'border-arvdoul-purple bg-arvdoul-purple/10'
                      : 'border-arv-line dark:border-white/10'
                  }`}
                >
                  <span className="text-xs font-semibold block">{k.label}</span>
                  <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary block mt-0.5">
                    {k.desc}
                  </span>
                </button>
              ))}
            </div>

            {myPosts.length > 0 && (promotionKind === 'post' || promotionKind === 'spark_video') && (
              <div>
                <label htmlFor="camp-pick-post" className="block text-xs font-medium mb-1">
                  Select From Your Published Posts (Preserves Organic Stats)
                </label>
                <select
                  id="camp-pick-post"
                  value={sourcePostId}
                  onChange={(e) => handleSelectPost(e.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="">Choose one of your posts...</option>
                  {myPosts.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{(p.type || 'post').toUpperCase()}] {(p.content || p.title || p.id).slice(0, 64)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label htmlFor="camp-source-post" className="block text-xs font-medium mb-1">
                  Existing Post / Spark ID (optional)
                </label>
                <input
                  id="camp-source-post"
                  type="text"
                  value={sourcePostId}
                  onChange={(e) => setSourcePostId(e.target.value)}
                  placeholder="Paste post ID to preserve organic stats"
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label htmlFor="camp-auth-code" className="block text-xs font-medium mb-1">
                  Creator Ad Authorization Code (if partner post)
                </label>
                <input
                  id="camp-auth-code"
                  type="text"
                  value={adAuthorizationCode}
                  onChange={(e) => setAdAuthorizationCode(e.target.value.toUpperCase())}
                  placeholder="ARV-XXXX-XXXX"
                  className={INPUT_CLASS}
                />
              </div>
            </div>
          </div>

          <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-4`}>
            <h2 className="text-sm font-semibold">2. Objective &amp; Placements</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {AD_OBJECTIVES.map((obj) => (
                <button
                  key={obj.id}
                  type="button"
                  onClick={() => setObjective(obj.id)}
                  className={`p-2.5 rounded-xl border text-left transition-colors ${
                    objective === obj.id
                      ? 'border-arvdoul-purple bg-arvdoul-purple/10'
                      : 'border-arv-line dark:border-white/10'
                  }`}
                >
                  <span className="text-xs font-semibold block">{obj.label}</span>
                  <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">{obj.desc}</span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {AD_PLACEMENTS.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => togglePlacement(pl.id)}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                    placements.includes(pl.id)
                      ? 'bg-arvdoul-purple text-onmedia border-arvdoul-purple'
                      : 'border-arv-line dark:border-white/10 text-arv-ink dark:text-arv-ink'
                  }`}
                >
                  {pl.label}
                </button>
              ))}
            </div>
          </div>

          <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-4`}>
            <h2 className="text-sm font-semibold">3. Creative Copy &amp; Destination</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="camp-headline" className="block text-xs font-medium mb-1">
                  {isCreatorPostPromotion ? 'Sponsored Headline' : 'Ad Headline'}
                </label>
                <input
                  id="camp-headline"
                  type="text"
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder={isCreatorPostPromotion ? 'Headline shown on sponsored post' : 'Headline shown on ad card'}
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label htmlFor="camp-media-url" className="block text-xs font-medium mb-1">
                  Creative Image URL (optional)
                </label>
                <input
                  id="camp-media-url"
                  type="url"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder="https://..."
                  className={INPUT_CLASS}
                />
              </div>
            </div>
            <div>
              <label htmlFor="camp-body" className="block text-xs font-medium mb-1">
                Primary Ad Text
              </label>
              <textarea
                id="camp-body"
                rows={2}
                value={bodyCopy}
                onChange={(e) => setBodyCopy(e.target.value)}
                placeholder="Tell viewers what makes your offer valuable..."
                className={INPUT_CLASS}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="camp-url" className="block text-xs font-medium mb-1">
                  Destination URL (optional)
                </label>
                <input
                  id="camp-url"
                  type="url"
                  value={destinationUrl}
                  onChange={(e) => setDestinationUrl(e.target.value)}
                  placeholder="https://..."
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label htmlFor="camp-cta" className="block text-xs font-medium mb-1">
                  CTA Button Label
                </label>
                <input
                  id="camp-cta"
                  type="text"
                  value={ctaLabel}
                  onChange={(e) => setCtaLabel(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            {/* Live Campaign Preview */}
            <div className="p-3.5 rounded-2xl border border-arv-line dark:border-white/10 bg-white/70 dark:bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_90%,transparent)] space-y-2">
              <div className="flex items-center justify-between text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">
                <span className="font-semibold text-arvdoul-purple">
                  {isCreatorPostPromotion ? 'Live Sponsored Preview' : 'Live Ad Preview'}
                </span>
                <span>{placements.join(' · ')}</span>
              </div>
              <p className="text-sm font-bold text-arv-ink dark:text-onmedia">{previewHeadline}</p>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink line-clamp-2">{previewBody}</p>
              {previewMedia && (
                <LazyImage
                  src={previewMedia}
                  alt={previewHeadline}
                  className="w-full max-h-48 object-cover rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10"
                />
              )}
              <div className="flex justify-end">
                <span
                  className="px-3.5 py-1.5 rounded-xl text-xs font-bold text-onmedia"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {ctaLabel.trim() || 'Learn More'}
                </span>
              </div>
            </div>
          </div>

          <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-4`}>
            <h2 className="text-sm font-semibold">4. Budget, Bidding &amp; Targeting</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="camp-budget-type" className="block text-xs font-medium mb-1">
                  Budget Type
                </label>
                <select
                  id="camp-budget-type"
                  value={budgetType}
                  onChange={(e) => setBudgetType(e.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="daily">Daily</option>
                  <option value="lifetime">Lifetime</option>
                </select>
              </div>
              <div>
                <label htmlFor="camp-budget-usd" className="block text-xs font-medium mb-1">
                  Budget (USD)
                </label>
                <input
                  id="camp-budget-usd"
                  type="number"
                  min="1"
                  max="50000"
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(e.target.value)}
                  className={`${INPUT_CLASS} tabular-nums`}
                  required
                />
              </div>
              <div>
                <label htmlFor="camp-duration" className="block text-xs font-medium mb-1">
                  Duration (Days)
                </label>
                <input
                  id="camp-duration"
                  type="number"
                  min="1"
                  max="90"
                  value={durationDays}
                  onChange={(e) => setDurationDays(e.target.value)}
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="camp-bid-cap" className="block text-xs font-medium mb-1">
                  Max Auction Bid Cap
                </label>
                <select
                  id="camp-bid-cap"
                  value={bidCapCents}
                  onChange={(e) => setBidCapCents(e.target.value)}
                  className={`${INPUT_CLASS} tabular-nums`}
                >
                  <option value="50">$0.50 (Economy)</option>
                  <option value="100">$1.00 (Standard)</option>
                  <option value="150">$1.50 (Priority)</option>
                  <option value="250">$2.50 (Aggressive)</option>
                  <option value="500">$5.00 (Dominant)</option>
                </select>
              </div>
              <div>
                <label htmlFor="camp-freq-cap" className="block text-xs font-medium mb-1">
                  Daily Cap / Viewer
                </label>
                <input
                  id="camp-freq-cap"
                  type="number"
                  min="1"
                  max="20"
                  value={dailyFrequencyCap}
                  onChange={(e) => setDailyFrequencyCap(e.target.value)}
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
            </div>

            {placements.includes('search') && (
              <div>
                <label htmlFor="camp-search-keywords" className="block text-xs font-medium mb-1">
                  Search Keywords (comma-separated, up to 25)
                </label>
                <input
                  id="camp-search-keywords"
                  type="text"
                  value={searchKeywordsText}
                  onChange={(e) => setSearchKeywordsText(e.target.value)}
                  placeholder="camera presets, luts, editing, creators"
                  className={INPUT_CLASS}
                />
              </div>
            )}

            <div>
              <label htmlFor="camp-notes" className="block text-xs font-medium mb-1">
                Review Compliance Notes (optional)
              </label>
              <input
                id="camp-notes"
                type="text"
                value={complianceNotes}
                onChange={(e) => setComplianceNotes(e.target.value)}
                placeholder="Context for ad reviewers"
                className={INPUT_CLASS}
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={submitNow}
                onChange={(e) => setSubmitNow(e.target.checked)}
                className="w-4 h-4 accent-arvdoul-purple rounded"
              />
              <span>Submit directly to Ad Policy Review after creation</span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => navigate('/ads')}
              className="min-h-[44px] px-5 py-2 rounded-xl border border-arv-line dark:border-white/15 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-6 py-2 rounded-xl text-onmedia text-sm font-semibold shadow-lg disabled:opacity-50"
              style={{ background: BRAND_GRADIENT }}
            >
              {submitting ? 'Creating Campaign...' : submitNow ? 'Create & Submit Campaign' : 'Save Draft'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
