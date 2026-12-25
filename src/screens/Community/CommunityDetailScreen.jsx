// src/screens/Community/CommunityDetailScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { Settings, Shield, Globe, Lock, UserPlus, UserMinus, MessageCircle, FileText, Share2 } from "lucide-react";
import { getCommunityService } from '../../services/communityService';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { copyToClipboard } from '../../utils/shareUtils';
import { unknownNumber } from '../../lib/unknownNumber.js';
import { resolveActorName } from '../../services/profileReadModel.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import ScreenHeader from '../../components/Shared/ScreenHeader';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import CommunityChannels from '../../components/Community/CommunityChannels';
import { readWarmCommunity, removeWarmCommunity, writeWarmCommunity } from '../../utils/localContentCache.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const CommunityDetailScreen = () => {
  const { communityId } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const { isDark } = useTheme();
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();
  const communityService = getCommunityService();

  // State. The uid-scoped warm snapshot paints the header/posts on frame 1;
  // the service refresh converges membership and counters in the background.
  const [warmSnapshot] = useState(() => readWarmCommunity(user?.uid || null, communityId));
  const [community, setCommunity] = useState(warmSnapshot || null);
  const [loading, setLoading] = useState(!warmSnapshot);
  const [searchParams] = useSearchParams();
  const deepLinkTab = searchParams.get('tab');
  const deepLinkChannelId = searchParams.get('channel');
  const [activeTab, setActiveTab] = useState(() => (
    ['feed', 'channels', 'about', 'members', 'moderation'].includes(deepLinkTab) ? deepLinkTab : 'feed'
  ));
  const [posts, setPosts] = useState(Array.isArray(warmSnapshot?.posts) ? warmSnapshot.posts : []);
  const [postsCursor, setPostsCursor] = useState(null);
  const [postsHasMore, setPostsHasMore] = useState(false);
  const [postsLoadingMore, setPostsLoadingMore] = useState(false);
  const [members, setMembers] = useState([]);
  const [showAllMembers, setShowAllMembers] = useState(false);
  const [pendingRequests, setPendingRequests] = useState([]);
  const [pendingPosts, setPendingPosts] = useState([]);
  const [showBannedUsers, setShowBannedUsers] = useState(false);
  const [isMember, setIsMember] = useState(Boolean(warmSnapshot?.viewerIsMember));
  const [isAdmin, setIsAdmin] = useState(
    ['owner', 'admin', 'moderator'].includes(warmSnapshot?.viewerMembership?.role)
  );
  const [accessDenied, setAccessDenied] = useState(false);

  // Load community
  const loadCommunity = useCallback(async () => {
    if (!communityId) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setAccessDenied(false);
      
      const data = await raceWithTimeout(
        communityService.getCommunity(communityId, { viewerId: user?.uid }),
        10000
      );
      if (!data) {
        toast.error('Community not found');
        navigate('/community');
        return;
      }

      setCommunity(data);

      // Check membership. A warm snapshot stores only the viewer's own role,
      // never the full members map.
      const membership = data.members?.[user?.uid] || data.viewerMembership || null;
      if (user?.uid) {
        setIsMember(Boolean(membership));
        setIsAdmin(['owner', 'admin', 'moderator'].includes(membership?.role));
      }

      // Load posts. Warm posts are already on screen; this refreshes them.
      if (data.privacy === 'public' || membership) {
        const page = await raceWithTimeout(
          communityService.getCommunityPostsPage(communityId, { viewerId: user?.uid }),
          10000
        );
        setPosts(page.posts);
        setPostsCursor(page.nextCursor);
        setPostsHasMore(page.hasMore);
        writeWarmCommunity(user?.uid || null, communityId, {
          ...data,
          viewerMembership: membership,
          posts: page.posts,
        });
      } else {
        const existingWarm = readWarmCommunity(user?.uid || null, communityId);
        writeWarmCommunity(user?.uid || null, communityId, {
          ...existingWarm,
          ...data,
          viewerMembership: membership,
          posts: existingWarm?.posts || [],
        });
      }

      // Load members
      const memberList = Object.entries(data.members || {}).map(([id, data]) => ({
        id,
        ...data
      }));
      setMembers(memberList);

    } catch (error) {
      // A secret community a non-member requests is denied by the rules (the
      // document read rejects). That is an authorization outcome, not a
      // transport failure — show the members-only state instead of a toast.
      if (error?.code === 'permission-denied') {
        removeWarmCommunity(user?.uid || null, communityId);
        setCommunity(null);
        setPosts([]);
        setAccessDenied(true);
      } else {
        __log.error('Failed to load community:', error);
        toast.error('Failed to load community');
      }
    } finally {
      setLoading(false);
    }
  }, [communityId, user?.uid, communityService, navigate]);

  const loadMorePosts = useCallback(async () => {
    if (!postsCursor || postsLoadingMore) return;
    setPostsLoadingMore(true);
    try {
      const page = await communityService.getCommunityPostsPage(communityId, {
        viewerId: user?.uid,
        cursorId: postsCursor,
      });
      setPosts((prev) => {
        const merged = new Map(prev.map((post) => [post.id, post]));
        for (const post of page.posts) merged.set(post.id, post);
        return Array.from(merged.values());
      });
      setPostsCursor(page.nextCursor);
      setPostsHasMore(page.hasMore);
    } catch (error) {
      __log.error('Failed to load more community posts:', error);
      toast.error('Failed to load more posts');
    } finally {
      setPostsLoadingMore(false);
    }
  }, [communityId, postsCursor, postsLoadingMore, user?.uid, communityService]);

  // Initial load
  useEffect(() => {
    loadCommunity();
  }, [loadCommunity]);

  // Subscribe to updates
  useEffect(() => {
    if (!communityId) return;

    const unsubscribe = communityService.subscribeToCommunity(communityId, (updated) => {
      setCommunity(prev => ({ ...prev, ...updated }));
      if (updated.members) {
        setMembers(Object.entries(updated.members).map(([id, member]) => ({ id, ...member })));
        const membership = updated.members[user?.uid] || null;
        setIsMember(Boolean(membership));
        setIsAdmin(['owner', 'admin', 'moderator'].includes(membership?.role));
      }
      const warm = readWarmCommunity(user?.uid || null, communityId);
      if (warm) {
        writeWarmCommunity(user?.uid || null, communityId, {
          ...warm,
          ...updated,
          viewerMembership: updated.members?.[user?.uid] || warm.viewerMembership || null,
          posts: warm.posts || [],
        });
      }
    });

    return () => unsubscribe();
  }, [communityId, communityService, user?.uid]);

  // Subscribe to pending requests (for admins)
  useEffect(() => {
    if (!communityId || !isAdmin) return;

    const unsubscribe = communityService.subscribeToPendingRequests(communityId, (requests) => {
      setPendingRequests(requests);
    });

    return () => unsubscribe();
  }, [communityId, isAdmin, communityService]);

  // Pending community posts are a server-read queue (posts status pending is
  // not client-listable), so they load through the staff-only callable.
  useEffect(() => {
    if (!communityId || !isAdmin || activeTab !== 'moderation') return undefined;
    let cancelled = false;
    communityService.getPendingCommunityPosts(communityId)
      .then((posts) => { if (!cancelled) setPendingPosts(posts); })
      .catch((error) => {
        __log.warn('Failed to load pending community posts', error?.message);
        if (!cancelled) setPendingPosts([]);
      });
    return () => { cancelled = true; };
  }, [communityId, isAdmin, activeTab, communityService]);

  const handleModeratePost = useCallback(async (postId, action) => {
    try {
      await communityService.moderateCommunityPost(communityId, postId, action, user?.uid);
      setPendingPosts((prev) => prev.filter((post) => post.id !== postId));
      toast.success(action === 'approve' ? 'Post approved' : 'Post rejected');
      loadCommunity();
    } catch (error) {
      __log.error(`Failed to ${action} community post:`, error);
      toast.error(error?.message || `Could not ${action} the post.`);
    }
  }, [communityId, communityService, user?.uid, loadCommunity]);

  const handleUnban = useCallback(async (targetUserId) => {
    try {
      await communityService.unbanUser(communityId, targetUserId, user?.uid);
      toast.success('User unbanned');
      loadCommunity();
    } catch (error) {
      __log.error('Failed to unban community member:', error);
      toast.error(error?.message || 'Could not unban this user.');
    }
  }, [communityId, communityService, user?.uid, loadCommunity]);

  const handleJoinRequest = useCallback(async (requestId, action) => {
    try {
      const result = action === 'approve'
        ? await communityService.approveJoinRequest(communityId, requestId, user.uid)
        : await communityService.rejectJoinRequest(communityId, requestId, user.uid);
      if (result?.success === false) {
        throw new Error(result?.error || `Could not ${action} the request.`);
      }
      setPendingRequests((prev) => prev.filter((request) => request.id !== requestId));
      toast.success(action === 'approve' ? 'Request approved' : 'Request rejected');
    } catch (error) {
      __log.error(`Failed to ${action} join request:`, error);
      toast.error(error?.message || `Could not ${action} the request.`);
    }
  }, [communityId, communityService, user?.uid]);

  // Handle join/leave
  const handleJoinLeave = useCallback(async () => {
    if (!isAuthenticated) {
      toast.error('Please sign in to join this community');
      return;
    }

    try {
      if (isMember) {
        await communityService.leaveCommunity(communityId, user.uid);
        toast.success('Left community');
        setIsMember(false);
      } else if (community.privacy === 'public') {
        const result = await communityService.joinCommunity(communityId, user.uid);
        if (result.requiresApproval) {
          toast.info('Your request has been sent for approval');
        } else {
          toast.success('Joined community!');
          setIsMember(true);
        }
      } else {
        await communityService.requestToJoin(communityId, user.uid);
        toast.info('Join request sent');
      }
      loadCommunity();
    } catch (error) {
      __log.error('Failed to join/leave:', error);
      toast.error(error.message || 'Failed to update membership');
    }
  }, [isAuthenticated, isMember, community, communityId, user?.uid, communityService, loadCommunity]);

  // Share a canonical link to this community.
  const handleShareCommunity = useCallback(async () => {
    const url = `${window.location.origin}/community/${communityId}`;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: community?.name || 'Arvdoul community', url });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    try {
      await copyToClipboard(url);
      toast.success('Community link copied');
    } catch {
      toast.error('Could not copy link');
    }
  }, [communityId, community?.name]);

  // Get role badge color
  const getRoleBadgeColor = (role) => {
    switch (role) {
      case 'owner':
        return 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_50%,transparent)] dark:text-[var(--arv-brand-soft-violet)]';
      case 'admin':
        return 'bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-[var(--arv-info)] dark:bg-[color-mix(in_srgb,var(--arv-info)_50%,transparent)] dark:text-[var(--arv-info)]';
      case 'moderator':
        return 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_50%,transparent)] dark:text-[var(--arv-success)]';
      default:
        return 'bg-arv-surface-inset text-arv-ink dark:bg-[var(--arv-bg-dark-glass)] dark:text-arv-ink';
    }
  };

  // Privacy icon
  const PrivacyIcon = community?.privacy === 'private' ? Lock : 
                      community?.privacy === 'secret' ? Shield : Globe;

  if (loading && !community) {
    return (
      <div className="min-h-[100dvh] bg-arv-surface-inset flex items-center justify-center">
        <div className="w-12 h-12 border-4 border-[var(--arv-info)] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div className="min-h-[100dvh] bg-arv-surface-inset flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-arv-surface-inset flex items-center justify-center">
            <Shield className="w-8 h-8 text-arv-ink-secondary dark:text-arv-ink-secondary" />
          </div>
          <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia mb-2">
            This community is private
          </h2>
          <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary mb-6">
            Secret communities are visible only to their members. Ask a member to invite you.
          </p>
          <button type="button"
            onClick={() => navigate('/community')}
            className="px-4 py-2 rounded-xl bg-[var(--arv-info)] text-onmedia text-sm font-medium hover:bg-[var(--arv-info)] transition-colors"
          >
            Back to Communities
          </button>
        </div>
      </div>
    );
  }

  if (!community) {
    return (
      <div className="min-h-[100dvh] bg-arv-surface-inset flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia mb-2">
            Community not found
          </h2>
          <button type="button"
            onClick={() => navigate('/community')}
            className="text-[var(--arv-info)] hover:text-[var(--arv-info)]"
          >
            Back to Communities
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-arv-surface-inset">
      {/* Header */}
      <ScreenHeader
        title={community.name}
        subtitle={
          <span className="inline-flex items-center gap-1.5 capitalize">
            <PrivacyIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>{community.privacy}</span>
            <span>•</span>
            <span>
              {typeof community.stats?.memberCount === 'number'
                ? community.stats.memberCount.toLocaleString()
                : '—'}{' '}
              members
            </span>
          </span>
        }
        onBack={hasTopAppBar ? undefined : () => navigate(-1)}
        actions={
          <div className="flex items-center gap-2 shrink-0">
            {isMember && (
              <button
                type="button"
                onClick={handleShareCommunity}
                aria-label="Share community"
                className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-bg-dark-glass)] rounded-xl transition-colors cursor-pointer"
              >
                <Share2 className="w-5 h-5 text-arv-ink dark:text-arv-ink" />
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => navigate(`/community/${communityId}/settings`)}
                aria-label="Community settings"
                className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-bg-dark-glass)] rounded-xl transition-colors cursor-pointer"
              >
                <Settings className="w-5 h-5 text-arv-ink dark:text-arv-ink" />
              </button>
            )}
            {isMember ? (
              <button
                type="button"
                onClick={handleJoinLeave}
                className="flex items-center gap-2 px-3.5 py-2 bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-accent)] text-arv-ink dark:text-arv-ink rounded-xl text-sm font-medium transition-colors cursor-pointer"
              >
                <UserMinus className="w-4 h-4" />
                <span>Leave</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleJoinLeave}
                className="flex items-center gap-2 px-3.5 py-2 bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-xl text-sm font-medium transition-colors cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>{community.privacy === 'public' ? 'Join' : 'Request'}</span>
              </button>
            )}
          </div>
        }
      />

      {/* Tabs */}
      <div
        data-material-tier={tier}
        className={`border-b ${
          blurEnabled ? 'backdrop-blur' : ''
        } ${
          isDark
            ? blurEnabled
              ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_80%,transparent)] border-arv-line-strong'
              : 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong'
            : blurEnabled
              ? 'bg-white/80 border-arv-line'
              : 'bg-white border-arv-line'
        }`}
      >
        <div className="max-w-4xl mx-auto px-4">
          <div className="flex gap-6 overflow-x-auto scrollbar-none">
            {['feed', 'channels', 'about', 'members'].filter((tab) => tab !== 'channels' || isMember).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`
                  py-3 text-sm font-medium border-b-2 transition-colors capitalize shrink-0 cursor-pointer
                  ${activeTab === tab
                    ? 'border-[var(--arv-info)] text-[var(--arv-info)] dark:text-[var(--arv-info)]'
                    : 'border-transparent text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink-muted'}
                `}
              >
                {tab}
              </button>
            ))}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveTab('moderation')}
                className={`
                  py-3 text-sm font-medium border-b-2 transition-colors shrink-0 cursor-pointer
                  ${activeTab === 'moderation'
                    ? 'border-[var(--arv-info)] text-[var(--arv-info)] dark:text-[var(--arv-info)]'
                    : 'border-transparent text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink-muted'}
                `}
              >
                Moderation
                {pendingRequests.length > 0 && (
                  <span className="ml-2 px-2 py-0.5 bg-[var(--arv-error)] text-onmedia text-xs rounded-full">
                    {pendingRequests.length}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 py-6">
        <AnimatePresence mode="wait">
          {/* Feed Tab */}
          {activeTab === 'feed' && (
            <motion.div
              key="feed"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
            >
              {isMember && posts.length > 0 && (
                <div className="flex justify-end mb-4">
                  <button
                    type="button"
                    onClick={() => navigate(`/create-post?community=${communityId}`)}
                    className="px-4 py-2.5 bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-xl text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Create Post
                  </button>
                </div>
              )}
              {!isMember && community.privacy !== 'public' ? (
                <div className="arv-glass-c text-center py-16 rounded-2xl">
                  <Lock className="w-16 h-16 mx-auto mb-4 text-arv-ink-muted" />
                  <h3 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-2">
                    Private Community
                  </h3>
                  <p className="text-arv-ink-secondary dark:text-arv-ink-secondary mb-6">
                    Join this community to see posts and content
                  </p>
                  <button type="button"
                    onClick={handleJoinLeave}
                    className="px-6 py-3 bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-xl font-medium"
                  >
                    Request to Join
                  </button>
                </div>
              ) : posts.length === 0 ? (
                <div className="arv-glass-c text-center py-16 rounded-2xl">
                  <MessageCircle className="w-16 h-16 mx-auto mb-4 text-arv-ink-muted" />
                  <h3 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-2">
                    No posts yet
                  </h3>
                  <p className="text-arv-ink-secondary dark:text-arv-ink-secondary mb-6">
                    Be the first to post in this community!
                  </p>
                  {isMember && (
                    <button type="button"
                      onClick={() => navigate(`/create-post?community=${communityId}`)}
                      className="px-6 py-3 bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-xl font-medium"
                    >
                      Create Post
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {posts.map((post) => (
                    <div key={post.id} className="arv-glass-c rounded-2xl p-4">
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-full bg-arv-surface-secondary overflow-hidden">
                          {post.authorAvatar ? (
                            <LazyImage src={post.authorAvatar} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full bg-gradient-to-br from-[var(--arv-info)] to-[var(--arv-brand-violet)]" />
                          )}
                        </div>
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-arv-ink dark:text-onmedia">{post.authorName}</span>
                            <span className="text-sm text-arv-ink-secondary">
                              {new Date(post.createdAt?.seconds * 1000).toLocaleDateString()}
                            </span>
                          </div>
                          <p className="mt-1 text-arv-ink dark:text-arv-ink">{post.content}</p>
                          {post.media && post.media.length > 0 && (
                            <div className="mt-3 grid grid-cols-2 gap-2">
                              {post.media.slice(0, 4).map((media, i) => (
                                <div key={i} className="aspect-video bg-arv-surface-inset rounded-lg overflow-hidden">
                                  <LazyImage src={media.url} alt="" className="w-full h-full object-cover" />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                  {postsHasMore && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        onClick={loadMorePosts}
                        disabled={postsLoadingMore}
                        className="px-5 py-2.5 rounded-xl border border-[var(--arv-info)] text-[var(--arv-info)] dark:text-[var(--arv-info)] dark:border-[color-mix(in_srgb,var(--arv-info)_40%,transparent)] text-sm font-medium disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        {postsLoadingMore ? 'Loading…' : 'Load more posts'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          )}

          {/* About Tab */}
          {/* Channels Tab */}
          {activeTab === 'channels' && isMember && (
            <motion.div
              key="channels"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
            >
              <CommunityChannels
                communityId={communityId}
                canManage={isAdmin}
                initialChannelId={deepLinkChannelId}
              />
            </motion.div>
          )}

          {activeTab === 'about' && (
            <motion.div
              key="about"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
            >
              <div className="arv-glass-c rounded-2xl p-6">
                {/* Cover */}
                {community.cover && (
                  <div className="h-40 -mx-6 -mt-6 mb-6 rounded-t-2xl overflow-hidden">
                    <LazyImage src={community.cover} alt="" className="w-full h-full object-cover" />
                  </div>
                )}

                <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia mb-4">
                  About
                </h2>
                
                {community.description ? (
                  <p className="text-arv-ink dark:text-arv-ink mb-6 whitespace-pre-wrap">
                    {community.description}
                  </p>
                ) : (
                  <p className="text-arv-ink-secondary dark:text-arv-ink-secondary mb-6 italic">
                    No description provided
                  </p>
                )}

                {community.rules && (
                  <>
                    <h3 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-3">
                      Community Rules
                    </h3>
                    <div className="p-4 bg-arv-surface-inset rounded-xl mb-6">
                      <pre className="whitespace-pre-wrap text-arv-ink dark:text-arv-ink text-sm">
                        {community.rules}
                      </pre>
                    </div>
                  </>
                )}

                {/* Stats */}
                <div className="grid grid-cols-3 gap-4">
                  {[['Members', community.stats?.memberCount], ['Posts', community.stats?.postCount], ['Events', community.stats?.eventCount]].map(([label, value]) => (
                    <div key={label} className="text-center p-4 bg-arv-surface-inset rounded-xl">
                      <div className="text-2xl font-bold text-[var(--arv-info)]">
                        {typeof value === 'number' ? value : '—'}
                      </div>
                      <div className="text-sm text-arv-ink-secondary">{label}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-4 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setActiveTab('members')}
                    className="text-sm font-medium text-[var(--arv-info)] hover:text-[var(--arv-info)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
                  >
                    See all members
                  </button>
                </div>

                {/* Tags */}
                {community.tags && community.tags.length > 0 && (
                  <div className="mt-6">
                    <h3 className="text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">Tags</h3>
                    <div className="flex flex-wrap gap-2">
                      {community.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-3 py-1 bg-arv-surface-inset text-arv-ink dark:text-arv-ink rounded-full text-sm"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {/* Members Tab */}
          {activeTab === 'members' && (
            <motion.div
              key="members"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
            >
              <div className="arv-glass-c rounded-2xl p-6">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia">
                    Members ({typeof community.stats?.memberCount === 'number' ? community.stats.memberCount : '—'})
                  </h2>
                  {members.length > 12 && (
                    <button
                      type="button"
                      onClick={() => setShowAllMembers((value) => !value)}
                      className="text-sm text-[var(--arv-info)] hover:text-[var(--arv-info)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
                    >
                      {showAllMembers ? 'Show fewer' : `View all (${members.length})`}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                  {(showAllMembers ? members : members.slice(0, 12)).map((member) => (
                    <button
                      type="button"
                      key={member.id}
                      aria-label={`View ${member.name || 'member'}'s profile`}
                      className="p-4 bg-arv-surface-inset rounded-xl text-center cursor-pointer hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-bg-dark-accent)] transition-colors"
                      onClick={() => navigate(`/profile/${member.id}`)}
                    >
                      <div className="w-16 h-16 mx-auto rounded-full bg-arv-surface-secondary overflow-hidden mb-3">
                        <div className="w-full h-full bg-gradient-to-br from-[var(--arv-info)] to-[var(--arv-brand-violet)]" />
                      </div>
                      <p className="font-medium text-arv-ink dark:text-onmedia truncate">
                        {resolveActorName([member.displayName, member.username], member.id || member.uid)}
                      </p>
                      <span className={`inline-block mt-1 px-2 py-0.5 text-xs rounded-full ${getRoleBadgeColor(member.role)}`}>
                        {member.role}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          )}

          {/* Moderation Tab */}
          {activeTab === 'moderation' && isAdmin && (
            <motion.div
              key="moderation"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
            >
              {/* Pending Posts */}
              {pendingPosts.length > 0 && (
                <div className="arv-glass-c rounded-2xl p-6 mb-6">
                  <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia mb-4">
                    Pending Posts ({pendingPosts.length})
                  </h2>
                  <div className="space-y-3">
                    {pendingPosts.map((post) => (
                      <div key={post.id} className="p-3 bg-arv-surface-inset rounded-xl">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-medium text-arv-ink dark:text-onmedia truncate">
                              {resolveActorName([post.authorName, post.authorUsername], post.authorId)}
                            </p>
                            <p className="text-sm text-arv-ink-secondary dark:text-arv-ink line-clamp-3">
                              {post.content || post.title || 'Media post'}
                            </p>
                          </div>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              onClick={() => handleModeratePost(post.id, 'approve')}
                              className="px-3 py-1 bg-[var(--arv-success)] hover:bg-[var(--arv-success)] text-onmedia text-sm rounded-lg cursor-pointer"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => handleModeratePost(post.id, 'reject')}
                              className="px-3 py-1 bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-sm rounded-lg cursor-pointer"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Pending Requests */}
              {pendingRequests.length > 0 && (
                <div className="arv-glass-c rounded-2xl p-6 mb-6">
                  <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia mb-4">
                    Pending Requests ({pendingRequests.length})
                  </h2>
                  <div className="space-y-3">
                    {pendingRequests.map((request) => (
                      <div key={request.id} className="flex items-center justify-between p-3 bg-arv-surface-inset rounded-xl">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-arv-surface-secondary" />
                          <span className="font-medium text-arv-ink dark:text-onmedia">
                            {resolveActorName([request.displayName, request.userName], request.id)}
                          </span>
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleJoinRequest(request.id, 'approve')}
                            className="px-3 py-1 bg-[var(--arv-success)] hover:bg-[var(--arv-success)] text-onmedia text-sm rounded-lg cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleJoinRequest(request.id, 'reject')}
                            className="px-3 py-1 bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia text-sm rounded-lg cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Moderation Actions */}
              <div className="arv-glass-c rounded-2xl p-6">
                <h2 className="text-xl font-bold text-arv-ink dark:text-onmedia mb-4">
                  Moderation Tools
                </h2>

                <div className="space-y-4">
                  {/* Content Approval */}
                  <label className="flex items-center justify-between p-4 bg-arv-surface-inset rounded-xl cursor-pointer">
                    <div className="flex items-center gap-3">
                      <FileText className="w-5 h-5 text-arv-ink-secondary" />
                      <div>
                        <p className="font-medium text-arv-ink dark:text-onmedia">Content Approval</p>
                        <p className="text-sm text-arv-ink-secondary">Posts require approval before going live</p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={community.moderation?.contentApproval}
                      onChange={async (e) => {
                        if (e.target.checked) {
                          await communityService.enableContentApproval(communityId, user.uid);
                        } else {
                          await communityService.disableContentApproval(communityId, user.uid);
                        }
                        loadCommunity();
                      }}
                      className="w-5 h-5 rounded text-[var(--arv-info)]"
                    />
                  </label>

                  {/* Slow Mode */}
                  <label className="flex items-center justify-between p-4 bg-arv-surface-inset rounded-xl cursor-pointer">
                    <div className="flex items-center gap-3">
                      <MessageCircle className="w-5 h-5 text-arv-ink-secondary" />
                      <div>
                        <p className="font-medium text-arv-ink dark:text-onmedia">Slow Mode</p>
                        <p className="text-sm text-arv-ink-secondary">Limit message frequency</p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={community.moderation?.slowMode}
                      onChange={async (e) => {
                        if (e.target.checked) {
                          await communityService.enableSlowMode(communityId, 10, user.uid);
                        } else {
                          await communityService.disableSlowMode(communityId, user.uid);
                        }
                        loadCommunity();
                      }}
                      className="w-5 h-5 rounded text-[var(--arv-info)]"
                    />
                  </label>

                  {/* Banned Users */}
                  <div className="p-4 bg-arv-surface-inset rounded-xl">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-3">
                        <Shield className="w-5 h-5 text-arv-ink-secondary" />
                        <div>
                          <p className="font-medium text-arv-ink dark:text-onmedia">Banned Users</p>
                          <p className="text-sm text-arv-ink-secondary">
                            {unknownNumber(community.moderation?.bannedUsers?.length) ?? '—'} banned
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowBannedUsers((visible) => !visible)}
                        className="text-sm text-[var(--arv-info)] hover:text-[var(--arv-info)]"
                      >
                        {showBannedUsers ? 'Hide' : 'Manage'}
                      </button>
                    </div>
                    {showBannedUsers && (
                      <div className="space-y-2">
                        {(community.moderation?.bannedUsers || []).length === 0 ? (
                          <p className="text-sm text-arv-ink-secondary">No banned users.</p>
                        ) : (
                          (community.moderation?.bannedUsers || []).map((bannedId) => (
                            <div key={bannedId} className="flex items-center justify-between gap-3 p-2 bg-arv-surface-raised rounded-lg">
                              <span className="text-sm font-medium text-arv-ink dark:text-onmedia truncate">
                                {resolveActorName([], bannedId)}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleUnban(bannedId)}
                                className="px-3 py-1 bg-[var(--arv-success)] hover:bg-[var(--arv-success)] text-onmedia text-sm rounded-lg cursor-pointer"
                              >
                                Unban
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

export default CommunityDetailScreen;
