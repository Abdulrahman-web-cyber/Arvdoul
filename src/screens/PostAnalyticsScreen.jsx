// src/screens/PostAnalyticsScreen.jsx

import { useState, useEffect } from "react";
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Eye, Heart, MessageCircle, Share2, TrendingUp, BarChart3, Bookmark, Sparkles, Gift, Clock, Film, Megaphone, Coins, ExternalLink } from "lucide-react";
import { Loader2, AlertTriangle } from 'lucide-react';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useAuth } from '../context/AuthContext';
import { formatWatchTime } from '../utils/videoUtils';
import { LazyImage } from '../components/Shared/LazyImage';
import postAnalyticsService from '../services/postAnalyticsService.js';
import { countersManager } from '../utils/CountersManager.js';
import { logger } from '../utils/Logger.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

export default function PostAnalyticsScreen() {
  const { postId } = useParams();
  const navigate = useNavigate();
  const { hasTopAppBar } = useLayoutChrome();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [post, setPost] = useState(null);
  const [separated, setSeparated] = useState(null);
  const [metrics, setMetrics] = useState({
    views: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    gifts: null,
    watchTime: null,
    engagementRate: null,
    trendingScore: null,
  });

  useEffect(() => {
    let active = true;
    const fetchPostData = async () => {
      if (!postId) {
        setLoadError('Missing post identifier.');
        setLoading(false);
        return;
      }
      if (!authInitialized) return;
      if (!user?.uid) {
        setLoadError('Please sign in to view post analytics.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const [{ default: postService }, sepRes] = await raceWithTimeout(
          Promise.all([
            import('../services/postService.js'),
            postAnalyticsService.getPostSeparatedAnalytics(postId).catch((err) => {
              logger.warn('Separated post analytics unavailable', { postId, error: err?.message });
              return null;
            }),
          ]),
          10000,
          { timeoutError: 'Loading post analytics timed out. Please try again.' }
        );
        const postDoc = await raceWithTimeout(
          postService.getPost(postId),
          10000,
          { timeoutError: 'Loading post analytics timed out. Please try again.' }
        );
        if (!active) return;
        if (sepRes?.success) {
          setSeparated(sepRes);
        }
        if (!postDoc) {
          setLoadError('This post could not be found, or you do not have access to its analytics.');
          return;
        }
        if (!user?.uid || postDoc.authorId !== user.uid) {
          // The sharded engagement counters are not owner-scoped, so the screen
          // must not render another author's analytics.
          setLoadError('Only the author can view analytics for this post.');
          return;
        }
        if (postDoc) {
          setPost(postDoc);
          const stat = (value) => (typeof value === 'number' ? value : null);
          let views = null;
          try {
            views = await countersManager.get({
              docPath: `posts/${postId}`,
              field: 'views',
              fallback: stat(postDoc.stats?.views) ?? 0,
            });
          } catch {
            views = stat(postDoc.stats?.views);
          }
          const likes = stat(postDoc.stats?.likes ?? postDoc.likesCount);
          const comments = stat(postDoc.stats?.comments ?? postDoc.commentsCount);
          const shares = stat(postDoc.stats?.shares ?? postDoc.sharesCount);
          const saves = stat(postDoc.stats?.saves ?? postDoc.savesCount);
          const gifts = stat(postDoc.stats?.gifts ?? postDoc.giftsCount);
          const watchTime = stat(postDoc.stats?.totalWatchTime ?? postDoc.stats?.watchTime ?? postDoc.totalWatchTime);
          const known = [likes, comments, shares, saves];
          const totalEngagements = known.some((v) => v === null)
            ? null
            : known.reduce((sum, v) => sum + v, 0);
          const engagementRate = views && totalEngagements !== null
            ? ((totalEngagements / views) * 100).toFixed(1)
            : null;

          const trendingScore = stat(postDoc.trendingScore);

          setMetrics({ views, likes, comments, shares, saves, gifts, watchTime, engagementRate, trendingScore });
        }
      } catch (err) {
        logger.warn('Failed to load post analytics', { postId, error: err?.message });
        if (active) setLoadError(err?.message || 'Could not load analytics for this post.');
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchPostData();
    return () => {
      active = false;
    };
  }, [postId, user?.uid, authInitialized]);

  const show = (value, suffix = '') => (value == null ? '—' : `${value.toLocaleString()}${suffix}`);
  const isVideoPost = Boolean(
    post && (post.type === 'video' || post.type === 'reel' || post.type === 'spark' || post.muxPlaybackId || post.videoUrl)
  );
  const previewThumb =
    post?.thumbnailUrl ||
    post?.media?.[0]?.thumbnailUrl ||
    (post?.muxPlaybackId ? `https://image.mux.com/${post.muxPlaybackId}/thumbnail.jpg` : null) ||
    post?.mediaUrl ||
    null;

  return (
    <div className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas text-arv-ink dark:text-onmedia p-4 sm:p-8 pb-24">
      <div className="max-w-5xl mx-auto space-y-6">

        {/* Navigation & Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {!hasTopAppBar ? (
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label="Go back"
                onClick={() => navigate(-1)}
                className="p-2.5 rounded-xl border border-arv-line dark:border-white/10 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-all text-arv-ink-secondary dark:text-arv-ink"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div>
                <h1 className="text-2xl font-bold tracking-tight">Post Analytics</h1>
                <p className="text-xs sm:text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
                  Performance insights for post <span className="font-mono text-[var(--arv-brand-violet)]">{postId}</span>
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs sm:text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
              Insights for <span className="font-mono text-[var(--arv-brand-violet)]">{postId}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {post && (
              <button
                type="button"
                onClick={() => navigate(isVideoPost ? `/sparks/${postId}` : `/post/${postId}`)}
                className="px-3 py-2 rounded-xl text-xs font-semibold border border-arv-line dark:border-white/10 bg-white dark:bg-white/[0.06] hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors flex items-center gap-1.5"
              >
                <Film className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />
                {isVideoPost ? 'Open Spark' : 'Open Post'}
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/video-analytics')}
              className="px-3 py-2 rounded-xl text-xs font-semibold border border-arv-line dark:border-white/10 bg-white dark:bg-white/[0.06] hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--arv-info)]" />
              Sparks Studio
            </button>
            <button
              type="button"
              onClick={() => navigate('/profile/analytics')}
              className="px-3 py-2 rounded-xl text-xs font-semibold border border-arv-line dark:border-white/10 bg-white dark:bg-white/[0.06] hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors flex items-center gap-1.5"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[var(--arv-success)]" />
              Creator Dashboard
            </button>
          </div>
        </div>

        {loading && (
          <div className="flex items-center justify-center py-16 text-arv-ink-secondary dark:text-arv-ink-secondary">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
        )}

        {!loading && loadError && (
          <div className="p-6 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-[var(--arv-warning)]" />
            <p className="text-sm text-arv-ink dark:text-arv-ink">{loadError}</p>
          </div>
        )}

        {/* Post Preview Summary */}
        {post && (
          <div className="p-4 sm:p-6 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm flex items-start gap-4">
            {previewThumb && (
              <LazyImage
                src={previewThumb}
                alt="Post media"
                className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl object-cover flex-shrink-0"
              />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm line-clamp-2 text-arv-ink dark:text-arv-ink">
                {post.title || post.content || post.text || post.caption || 'No text content'}
              </p>
              <div className="mt-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary flex items-center gap-4">
                <span>Created: {post.createdAt?.toDate ? post.createdAt.toDate().toLocaleDateString() : '—'}</span>
                {isVideoPost && <span className="font-semibold text-[var(--arv-brand-violet)]">Spark</span>}
              </div>
            </div>
          </div>
        )}

        {/* High-level KPI Cards */}
        {!loadError && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary">
                <span className="text-xs font-medium uppercase tracking-wider">Views</span>
                <Eye className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              </div>
              <div className="text-2xl font-bold tabular-nums">{show(metrics.views)}</div>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary">
                <span className="text-xs font-medium uppercase tracking-wider">Likes</span>
                <Heart className="w-4 h-4 text-[var(--arv-error)]" />
              </div>
              <div className="text-2xl font-bold tabular-nums">{show(metrics.likes)}</div>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary">
                <span className="text-xs font-medium uppercase tracking-wider">Comments</span>
                <MessageCircle className="w-4 h-4 text-[var(--arv-info)]" />
              </div>
              <div className="text-2xl font-bold tabular-nums">{show(metrics.comments)}</div>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary">
                <span className="text-xs font-medium uppercase tracking-wider">Engagement</span>
                <TrendingUp className="w-4 h-4 text-[var(--arv-success)]" />
              </div>
              <div className="text-2xl font-bold tabular-nums">{show(metrics.engagementRate, '%')}</div>
            </div>
          </div>
        )}

        {/* Detailed Breakdown */}
        {!loadError && (
          <div className="p-6 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-4">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              Audience Interaction Breakdown
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Share2 className="w-4 h-4 text-[var(--arv-info)]" />
                  <span className="text-sm font-medium">Shares</span>
                </div>
                <span className="font-bold text-sm tabular-nums">{show(metrics.shares)}</span>
              </div>

              <div className="p-4 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Bookmark className="w-4 h-4 text-[var(--arv-warning)]" />
                  <span className="text-sm font-medium">Saves / Bookmarks</span>
                </div>
                <span className="font-bold text-sm tabular-nums">{show(metrics.saves)}</span>
              </div>

              <div className="p-4 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Sparkles className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                  <span className="text-sm font-medium">Trending Score</span>
                </div>
                <span className="font-bold text-sm tabular-nums">
                  {metrics.trendingScore == null ? 'Unavailable' : metrics.trendingScore.toFixed(2)}
                </span>
              </div>

              {(isVideoPost || metrics.gifts != null) && (
                <div className="p-4 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Gift className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                    <span className="text-sm font-medium">Gifts Received</span>
                  </div>
                  <span className="font-bold text-sm tabular-nums">{show(metrics.gifts)}</span>
                </div>
              )}

              {(isVideoPost || metrics.watchTime != null) && (
                <div className="p-4 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Clock className="w-4 h-4 text-[var(--arv-info)]" />
                    <span className="text-sm font-medium">Watch Time</span>
                  </div>
                  <span className="font-bold text-sm tabular-nums">
                    {metrics.watchTime == null ? '—' : formatWatchTime(metrics.watchTime)}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Separated Organic vs Paid & Creator Attribution */}
        {!loadError && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Paid Campaign Delivery */}
            <div className="p-6 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-[var(--arv-info)]" />
                  Paid Campaign Delivery
                </h2>
                <button
                  type="button"
                  onClick={() => navigate(`/ads/create?postId=${encodeURIComponent(postId)}`)}
                  className="text-xs font-semibold text-[var(--arv-brand-violet)] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <span>Promote</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                {[
                  ['Impressions', show(separated?.paid?.impressions)],
                  ['Unique Reach', show(separated?.paid?.reach)],
                  ['Clicks', show(separated?.paid?.clicks)],
                  ['CTR', separated?.paid?.ctr != null ? `${separated.paid.ctr}%` : '—'],
                  ['Spend', separated?.paid?.spendCents != null ? `$${(separated.paid.spendCents / 100).toFixed(2)}` : '—'],
                  ['Conversions', show(separated?.paid?.conversions)],
                  ['CPM', separated?.paid?.cpmCents != null ? `$${(separated.paid.cpmCents / 100).toFixed(2)}` : '—'],
                  ['CPC', separated?.paid?.cpcCents != null ? `$${(separated.paid.cpcCents / 100).toFixed(2)}` : '—'],
                  ['Boost Status', separated?.paid?.hasActiveBoost ? 'Active' : 'None'],
                ].map(([label, val]) => (
                  <div key={label} className="p-3 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10">
                    <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary block">{label}</span>
                    <span className="font-bold text-sm tabular-nums mt-0.5 block">{val}</span>
                  </div>
                ))}
              </div>
              {Array.isArray(separated?.paid?.campaigns) && separated.paid.campaigns.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-arv-line dark:border-white/10">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-arv-ink-secondary dark:text-arv-ink-secondary">
                    Linked Campaigns
                  </p>
                  {separated.paid.campaigns.map((camp) => (
                    <button
                      type="button"
                      key={camp.id}
                      onClick={() => navigate(`/ads/analytics?campaignId=${encodeURIComponent(camp.id)}`)}
                      className="w-full p-2.5 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between text-xs hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] cursor-pointer"
                    >
                      <span className="font-semibold truncate">{camp.title || camp.id}</span>
                      <span className="text-[var(--arv-brand-violet)] font-semibold shrink-0">{camp.status}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Creator Earnings Attribution */}
            <div className="p-6 rounded-2xl bg-white dark:bg-white/[0.05] border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 shadow-sm space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <Coins className="w-4 h-4 text-[var(--arv-warning)]" />
                  Creator Earnings Attribution
                </h2>
                <button
                  type="button"
                  onClick={() => navigate('/creator-payout')}
                  className="text-xs font-semibold text-[var(--arv-brand-violet)] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <span>Payouts</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
              <div className="p-4 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between">
                <span className="text-sm font-medium">Gift Value Attributed</span>
                <span className="font-bold text-base tabular-nums text-[var(--arv-warning)]">
                  {separated?.creatorAttribution?.giftValueCoins == null ? '—' : `${separated.creatorAttribution.giftValueCoins.toLocaleString()} Coins`}
                </span>
              </div>
              {Array.isArray(separated?.creatorAttribution?.ledgerEntries) && separated.creatorAttribution.ledgerEntries.length > 0 ? (
                <div className="space-y-2">
                  {separated.creatorAttribution.ledgerEntries.map((entry) => (
                    <div key={entry.id} className="p-3 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between text-xs">
                      <span className="font-medium capitalize">{(entry.source || entry.type || 'earning').replace(/_/g, ' ')}</span>
                      <span className="font-bold tabular-nums text-[var(--arv-success)]">
                        {entry.amountCoins != null ? `+${entry.amountCoins} Coins` : entry.amountCents != null ? `+$${(entry.amountCents / 100).toFixed(2)}` : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                  No direct creator ledger entries attributed to this post yet.
                </p>
              )}
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
