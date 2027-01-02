// src/components/Videos/VideoBottomSheet.jsx
//
// Share, save, collection, download, not-interested, delete, and report bottom sheet

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useEffect, memo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, Share2, Bookmark, Download, Flag, Check, MessageCircle,
  Twitter, Facebook, Link as LinkIcon, Plus, Clock, AlertTriangle,
  EyeOff, Trash2, ExternalLink, BarChart3, Send,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { SPRING_ANIMATION, REPORT_REASONS, generateShareUrl } from '../../utils/videoUtils';
import { copyToClipboard } from '../../utils/shareUtils.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { unknownNumber } from '../../lib/unknownNumber.js';
import { useVideoStore } from '../../store/videoStore.js';
import { toast } from 'sonner';
import PropTypes from 'prop-types';

function triggerExternalLink(url) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const VideoBottomSheet = memo(({
  isOpen = false,
  onClose,
  video,
  initialView = 'share',
  onDeleted,
  onNotInterested,
  onShared,
  onSaveStateChange,
}) => {
  const { isDark } = useTheme();
  const { user } = useAuth();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const navigate = useNavigate();
  const [showReportModal, setShowReportModal] = useState(initialView === 'report');
  const [reportReason, setReportReason] = useState('');
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [showCollectionPicker, setShowCollectionPicker] = useState(false);
  const [collections, setCollections] = useState([]);
  const [collectionsLoading, setCollectionsLoading] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [collectionBusy, setCollectionBusy] = useState(false);

  const canonicalId = video?.canonicalPostId || video?.id;
  const ownerId = video?.authorId || video?.userId || video?.creator?.id || null;
  const isOwner = Boolean(user?.uid && ownerId && user.uid === ownerId);
  const downloadsDisabled = !isOwner && (
    video?.allowDownload === false || video?.distributionSettings?.allowDownloads === false
  );

  useEffect(() => {
    if (isOpen) {
      setShowReportModal(initialView === 'report');
      setShowCollectionPicker(false);
    }
  }, [isOpen, initialView, video?.id]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (showReportModal) setShowReportModal(false);
      else if (showCollectionPicker) setShowCollectionPicker(false);
      else onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, showReportModal, showCollectionPicker, onClose]);

  if (!isOpen) return null;

  const surfaceBtnClass = isDark
    ? 'bg-white/5 hover:bg-white/10 text-onmedia border border-white/10'
    : 'bg-black/[0.04] hover:bg-black/[0.08] text-arv-ink border border-black/10';

  const recordShare = async (platform = 'arvdoul') => {
    if (!video?.id) return;
    try {
      const { getVideoService } = await import('../../services/videoService.js');
      const res = await getVideoService().shareVideo(video.id, platform);
      if (res?.success) {
        onShared?.(video, platform);
      }
    } catch (error) { logIgnored('src/components/Videos/VideoBottomSheet.jsx:100')(error);
      /* counter remains server-authoritative */
    }
  };

  const handleCopyLink = async () => {
    const url = generateShareUrl(canonicalId);
    try {
      await copyToClipboard(url);
      setCopied(true);
      toast.success('Spark link copied!');
      recordShare('copy_link');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Failed to copy link');
    }
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: video?.title || 'Watch this Spark on Arvdoul',
          text: video?.description || '',
          url: generateShareUrl(canonicalId),
        });
        recordShare('native_share');
      } catch (err) {
        if (err.name !== 'AbortError') {
          toast.error('Failed to share');
        }
      }
    } else {
      handleCopyLink();
    }
  };

  const handleExternalShare = (platform) => {
    const url = encodeURIComponent(generateShareUrl(canonicalId));
    const text = encodeURIComponent(video?.title || 'Watch this Spark on Arvdoul!');

    const shareUrls = {
      twitter: `https://twitter.com/intent/tweet?text=${text}&url=${url}`,
      facebook: `https://www.facebook.com/sharer/sharer.php?u=${url}`,
      whatsapp: `https://wa.me/?text=${text}%20${url}`,
      telegram: `https://t.me/share/url?url=${url}&text=${text}`,
    };

    if (shareUrls[platform]) {
      triggerExternalLink(shareUrls[platform]);
      recordShare(platform);
    }
  };

  const handleDownload = async () => {
    if (!video?.id || downloading) return;
    if (downloadsDisabled) {
      toast.error('Creator disabled downloads for this Spark');
      return;
    }

    setDownloading(true);
    try {
      const [{ getVideoService }, { downloadMediaFile, isHlsPlaylistUrl }] = await Promise.all([
        import('../../services/videoService.js'),
        import('../../utils/mediaDownload.js'),
      ]);
      const res = await getVideoService().getWatermarkedDownloadUrl(video.id);
      const fallbackUrl = [video?.downloadUrl, video?.originalVideoUrl, video?.videoUrl]
        .find((u) => typeof u === 'string' && /^https?:\/\//i.test(u) && !isHlsPlaylistUrl(u));
      const url = res?.url || fallbackUrl;
      if (!url) throw new Error('Download URL unavailable');
      await downloadMediaFile(url, `${video.title || 'arvdoul-spark'}.mp4`);
      toast.success('Saved to your downloads!');
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Download unavailable for this Spark');
    } finally {
      setDownloading(false);
    }
  };

  const handleSave = async () => {
    if (!video?.id || saving) return;
    setSaving(true);
    const store = useVideoStore.getState();
    const wasSaved = Boolean(video?.isSaved) || (store.isInWatchLater ? store.isInWatchLater(video.id) : false);

    if (wasSaved) store.removeFromWatchLater(video.id);
    else store.addToWatchLater(video);
    onSaveStateChange?.(video.id, !wasSaved);

    try {
      const { getVideoService } = await import('../../services/videoService.js');
      const service = getVideoService();
      if (wasSaved) {
        await service.unsaveVideo(video.id, user?.uid || '');
      } else {
        await service.saveVideo(video.id, user?.uid || '');
      }
      toast.success(wasSaved ? 'Removed from Watch Later' : 'Added to Watch Later');
    } catch (err) {
      if (wasSaved) store.addToWatchLater(video);
      else store.removeFromWatchLater(video.id);
      onSaveStateChange?.(video.id, wasSaved);
      toast.error(err?.message || 'Could not update Watch Later. Are you signed in?');
    } finally {
      setSaving(false);
      onClose();
    }
  };

  const handleNotInterested = () => {
    if (!video?.id) return;
    useVideoStore.getState().markNotInterested(video.id);
    if (user?.uid) {
      import('../../services/videoService.js')
        .then(({ getVideoService }) => getVideoService().recordRecommendationFeedback(video.id, 'not_interested'))
        .catch(logIgnored('src/components/Videos/VideoBottomSheet.jsx:notInterested'));
    }
    onNotInterested?.(video.id);
    toast.success('We will show fewer Sparks like this');
    onClose();
  };

  const handleDeleteSpark = async () => {
    if (!video?.id || !isOwner || deleting) return;
    setDeleting(true);
    try {
      const { getVideoService } = await import('../../services/videoService.js');
      await getVideoService().deleteVideo(video.id);
      useVideoStore.getState().removeVideo(video.id);
      onDeleted?.(video.id);
      toast.success('Spark deleted');
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Could not delete Spark');
    } finally {
      setDeleting(false);
    }
  };

  const openCollectionPicker = async () => {
    if (!user?.uid) {
      toast.error('Sign in to save to a collection');
      return;
    }
    setShowCollectionPicker(true);
    setCollectionsLoading(true);
    try {
      const { getCollectionsService } = await import('../../services/collectionsService.js');
      const res = await getCollectionsService().getCollections(user.uid);
      setCollections(res?.collections || []);
    } catch {
      toast.error('Could not load your collections');
      setCollections([]);
    } finally {
      setCollectionsLoading(false);
    }
  };

  const addToCollection = async (collectionId) => {
    if (!user?.uid || !video?.id || collectionBusy) return;
    setCollectionBusy(true);
    try {
      const { getCollectionsService } = await import('../../services/collectionsService.js');
      await getCollectionsService().addToCollection(user.uid, collectionId, {
        id: canonicalId,
        title: video.title || video.caption || '',
        videoUrl: video.videoUrl || video.url || '',
        thumbnail: video.thumbnailUrl || video.thumbnail || '',
        type: 'video',
      });
      toast.success('Added to collection');
      setShowCollectionPicker(false);
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Could not add to collection');
    } finally {
      setCollectionBusy(false);
    }
  };

  const createCollectionAndAdd = async () => {
    const name = newCollectionName.trim();
    if (!name || !user?.uid || collectionBusy) return;
    setCollectionBusy(true);
    try {
      const { getCollectionsService } = await import('../../services/collectionsService.js');
      const svc = getCollectionsService();
      const created = await svc.createCollection(user.uid, { name });
      if (!created?.collectionId) throw new Error('Collection could not be created');
      await svc.addToCollection(user.uid, created.collectionId, {
        id: canonicalId,
        title: video.title || video.caption || '',
        videoUrl: video.videoUrl || video.url || '',
        thumbnail: video.thumbnailUrl || video.thumbnail || '',
        type: 'video',
      });
      toast.success(`Added to “${name}”`);
      setNewCollectionName('');
      setShowCollectionPicker(false);
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Could not create collection');
    } finally {
      setCollectionBusy(false);
    }
  };

  const submitReport = async () => {
    if (!video?.id) return;
    if (!reportReason) {
      toast.error('Please select a reason');
      return;
    }
    if (reporting) return;
    setReporting(true);
    try {
      const { getVideoService } = await import('../../services/videoService.js');
      await getVideoService().reportVideo(video.id, reportReason);
      toast.success('Report submitted. Our moderation team will review it.');
      setShowReportModal(false);
      setReportReason('');
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Report failed to submit. Please try again.');
    } finally {
      setReporting(false);
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={motionEnabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        exit={motionEnabled ? { opacity: 0 } : undefined}
        className={`fixed inset-0 z-[120] bg-black/65 flex items-end justify-center ${blurEnabled ? 'backdrop-blur-sm' : ''}`}
        onClick={onClose}
      >
        <motion.div
          initial={motionEnabled ? { y: '100%' } : false}
          animate={{ y: 0 }}
          exit={motionEnabled ? { y: '100%' } : undefined}
          transition={motionEnabled ? SPRING_ANIMATION.bottomSheet : { duration: 0 }}
          onClick={(e) => e.stopPropagation()}
          className={`relative w-full max-w-xl rounded-t-3xl p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] border-t shadow-2xl max-h-[85vh] overflow-y-auto ${
            blurEnabled ? 'backdrop-blur' : ''
          } ${
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/12' : 'bg-white/95 border-arv-line'
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between mb-5">
            <h2 className={`font-bold text-lg ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>Share Spark</h2>
            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.9 } : undefined}
              onClick={onClose}
              aria-label="Close options"
              className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full ${isDark ? 'bg-white/10 hover:bg-white/15' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)]'}`}
            >
              <X className={`w-5 h-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`} />
            </motion.button>
          </div>

          {/* Share Options */}
          <div className="grid grid-cols-4 gap-3 mb-5">
            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={handleCopyLink}
              className={`flex flex-col items-center gap-2 p-3.5 rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <div className={`w-12 h-12 rounded-full ${isDark ? 'bg-white/10' : 'bg-arv-surface-inset'} flex items-center justify-center`}>
                {copied ? (
                  <Check className="w-5 h-5 text-[var(--arv-success)]" />
                ) : (
                  <LinkIcon className={`w-5 h-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`} />
                )}
              </div>
              <span className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink'} text-xs font-medium`}>
                {copied ? 'Copied!' : 'Copy Link'}
              </span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={() => handleExternalShare('twitter')}
              className={`flex flex-col items-center gap-2 p-3.5 rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <div className="w-12 h-12 rounded-full bg-[#1DA1F2]/20 flex items-center justify-center">
                <Twitter className="w-5 h-5 text-[#1DA1F2]" />
              </div>
              <span className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink'} text-xs font-medium`}>X / Twitter</span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={() => handleExternalShare('facebook')}
              className={`flex flex-col items-center gap-2 p-3.5 rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <div className="w-12 h-12 rounded-full bg-[#4267B2]/20 flex items-center justify-center">
                <Facebook className="w-5 h-5 text-[#4267B2]" />
              </div>
              <span className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink'} text-xs font-medium`}>Facebook</span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={() => handleExternalShare('whatsapp')}
              className={`flex flex-col items-center gap-2 p-3.5 rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <div className="w-12 h-12 rounded-full bg-[#25D366]/20 flex items-center justify-center">
                <MessageCircle className="w-5 h-5 text-[#25D366]" />
              </div>
              <span className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink'} text-xs font-medium`}>WhatsApp</span>
            </motion.button>
          </div>

          {/* More Options */}
          <div className="space-y-2">
            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.98 } : undefined}
              onClick={handleShare}
              className="w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl text-onmedia font-semibold shadow-lg"
              style={{ background: BRAND_GRADIENT }}
            >
              <Share2 className="w-5 h-5" />
              <span>Share to...</span>
            </motion.button>

            {canonicalId && (
              <motion.button
                type="button"
                whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                onClick={() => {
                  onClose();
                  navigate(`/sparks/${canonicalId}`);
                }}
                className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors ${surfaceBtnClass}`}
              >
                <ExternalLink className="w-5 h-5 text-[var(--arv-info)]" />
                <span className="font-medium">Open Full Spark View</span>
              </motion.button>
            )}

            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.98 } : undefined}
              onClick={() => {
                const targetUrl = generateShareUrl(canonicalId || video?.id || '');
                onClose();
                navigate(`/messages/new?shareUrl=${encodeURIComponent(targetUrl)}`);
              }}
              className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <Send className="w-5 h-5 text-sky-400" />
              <span className="font-medium">Send in Chat</span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.98 } : undefined}
              onClick={handleSave}
              disabled={saving}
              className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <Clock className="w-5 h-5 text-[var(--arv-warning)]" />
              <span className="font-medium">{saving ? 'Updating...' : 'Save to Watch Later'}</span>
              <Plus className="w-5 h-5 ml-auto opacity-70" />
            </motion.button>

            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.98 } : undefined}
              onClick={openCollectionPicker}
              className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors ${surfaceBtnClass}`}
            >
              <Bookmark className="w-5 h-5 text-[var(--arv-brand-violet)]" />
              <span className="font-medium">Add to Collection</span>
              <Plus className="w-5 h-5 ml-auto opacity-70" />
            </motion.button>

            <motion.button
              type="button"
              whileTap={downloadsDisabled || !motionEnabled ? undefined : { scale: 0.98 }}
              onClick={handleDownload}
              disabled={downloading || downloadsDisabled}
              className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors disabled:opacity-50 ${surfaceBtnClass}`}
            >
              <Download className="w-5 h-5 text-[var(--arv-success)]" />
              <span className="font-medium">
                {downloadsDisabled
                  ? 'Downloads off by creator'
                  : downloading
                    ? 'Preparing download...'
                    : 'Download Spark'}
              </span>
            </motion.button>

            {isOwner && (
              <motion.button
                type="button"
                whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                onClick={() => {
                  onClose();
                  navigate('/video-analytics');
                }}
                className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors ${surfaceBtnClass}`}
              >
                <BarChart3 className="w-5 h-5 text-arvdoul-purple" />
                <span className="font-medium">Spark Creator Analytics</span>
              </motion.button>
            )}

            {!isOwner && (
              <motion.button
                type="button"
                whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                onClick={handleNotInterested}
                className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors ${surfaceBtnClass}`}
              >
                <EyeOff className="w-5 h-5 text-arv-ink-muted" />
                <span className="font-medium">Not Interested</span>
              </motion.button>
            )}

            {isOwner ? (
              <motion.button
                type="button"
                whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                onClick={handleDeleteSpark}
                disabled={deleting}
                className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors text-[var(--arv-error)] ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] border border-[var(--arv-error)]'
                }`}
              >
                <Trash2 className="w-5 h-5" />
                <span className="font-semibold">{deleting ? 'Deleting Spark...' : 'Delete Spark'}</span>
              </motion.button>
            ) : (
              <motion.button
                type="button"
                whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                onClick={() => setShowReportModal(true)}
                className={`w-full flex items-center gap-4 p-4 min-h-[48px] rounded-2xl transition-colors text-[var(--arv-error)] ${surfaceBtnClass}`}
              >
                <Flag className="w-5 h-5" />
                <span className="font-medium">Report Spark</span>
              </motion.button>
            )}
          </div>

          {/* Report Modal */}
          <AnimatePresence>
            {showReportModal && (
              <motion.div
                initial={motionEnabled ? { opacity: 0 } : false}
                animate={{ opacity: 1 }}
                exit={motionEnabled ? { opacity: 0 } : undefined}
                className={`absolute inset-0 rounded-t-3xl p-6 flex flex-col ${
                  blurEnabled ? 'backdrop-blur' : ''
                } ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)]' : 'bg-white/95'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between mb-5">
                  <h2 className={`${isDark ? 'text-onmedia' : 'text-arv-ink'} font-bold text-lg flex items-center gap-2`}>
                    <AlertTriangle className="w-5 h-5 text-[var(--arv-warning)]" />
                    Report Spark
                  </h2>
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.9 } : undefined}
                    onClick={() => setShowReportModal(false)}
                    aria-label="Back to options"
                    className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full ${isDark ? 'bg-white/10' : 'bg-arv-surface-inset'}`}
                  >
                    <X className={`w-5 h-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`} />
                  </motion.button>
                </div>

                <p className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]' : 'text-arv-ink-secondary'} text-sm mb-4`}>
                  Help us understand what is wrong with this Spark
                </p>

                <div className="flex-1 overflow-y-auto space-y-2 mb-6">
                  {REPORT_REASONS.map((reason) => (
                    <motion.button
                      key={reason.value}
                      type="button"
                      whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                      onClick={() => setReportReason(reason.value)}
                      className={`w-full flex items-center gap-3 p-4 rounded-xl transition-colors ${
                        reportReason === reason.value
                          ? isDark
                            ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] text-onmedia'
                            : 'bg-[var(--arv-surface-selected)] border border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]'
                          : isDark
                            ? 'bg-white/5 hover:bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)]'
                            : 'bg-black/[0.04] hover:bg-black/[0.08] text-arv-ink'
                      }`}
                    >
                      <div
                        className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                          reportReason === reason.value
                            ? 'border-[var(--arv-brand-violet)] bg-[var(--arv-brand-violet)]'
                            : isDark ? 'border-white/30' : 'border-arv-line'
                        }`}
                      >
                        {reportReason === reason.value && (
                          <Check className="w-3 h-3 text-onmedia" />
                        )}
                      </div>
                      <span className="text-sm font-medium">{reason.label}</span>
                    </motion.button>
                  ))}
                </div>

                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                  onClick={submitReport}
                  disabled={!reportReason || reporting}
                  className="w-full p-4 min-h-[48px] rounded-2xl bg-gradient-to-r from-[var(--arv-error)] to-[var(--arv-error)] text-onmedia font-semibold disabled:opacity-50"
                >
                  {reporting ? 'Submitting...' : 'Submit Report'}
                </motion.button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Collection Picker Modal */}
          <AnimatePresence>
            {showCollectionPicker && (
              <motion.div
                initial={motionEnabled ? { opacity: 0 } : false}
                animate={{ opacity: 1 }}
                exit={motionEnabled ? { opacity: 0 } : undefined}
                className={`absolute inset-0 rounded-t-3xl p-6 flex flex-col ${
                  blurEnabled ? 'backdrop-blur' : ''
                } ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)]' : 'bg-white/95'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between mb-4">
                  <h2 className={`${isDark ? 'text-onmedia' : 'text-arv-ink'} font-bold text-lg flex items-center gap-2`}>
                    <Bookmark className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                    Add to Collection
                  </h2>
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.9 } : undefined}
                    onClick={() => setShowCollectionPicker(false)}
                    aria-label="Back to options"
                    className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full ${isDark ? 'bg-white/10' : 'bg-arv-surface-inset'}`}
                  >
                    <X className={`w-5 h-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`} />
                  </motion.button>
                </div>

                <div className="flex items-center gap-2 mb-4">
                  <input
                    aria-label="New collection name"
                    type="text"
                    value={newCollectionName}
                    onChange={(e) => setNewCollectionName(e.target.value)}
                    placeholder="New collection name"
                    maxLength={60}
                    className={`flex-1 px-4 py-2.5 rounded-xl text-sm outline-none ${
                      isDark ? 'bg-white/10 text-onmedia placeholder-white/40' : 'bg-black/5 text-arv-ink placeholder:text-arv-ink-muted'
                    }`}
                  />
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.95 } : undefined}
                    onClick={createCollectionAndAdd}
                    disabled={!newCollectionName.trim() || collectionBusy}
                    className="px-4 py-2.5 min-h-[44px] rounded-xl text-onmedia text-sm font-semibold disabled:opacity-50"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    Create
                  </motion.button>
                </div>

                <div className="flex-1 overflow-y-auto space-y-2">
                  {collectionsLoading ? (
                    <p className={`text-sm text-center py-6 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>Loading collections...</p>
                  ) : collections.length === 0 ? (
                    <p className={`text-sm text-center py-6 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>
                      No collections yet. Create one above.
                    </p>
                  ) : (
                    collections.map((col) => (
                      <motion.button
                        key={col.id}
                        type="button"
                        whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                        onClick={() => addToCollection(col.id)}
                        disabled={collectionBusy}
                        className={`w-full min-h-[44px] flex items-center justify-between p-4 rounded-xl transition-colors disabled:opacity-50 ${
                          isDark ? 'bg-white/5 hover:bg-white/10 text-onmedia' : 'bg-black/[0.04] hover:bg-black/10 text-arv-ink'
                        }`}
                      >
                        <span className="font-medium text-sm truncate">{col.name}</span>
                        <span className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>
                          {unknownNumber(col.itemCount) ?? '—'}
                        </span>
                      </motion.button>
                    ))
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
});

VideoBottomSheet.displayName = 'VideoBottomSheet';

VideoBottomSheet.propTypes = {
  isOpen: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  video: PropTypes.object,
  initialView: PropTypes.oneOf(['share', 'report']),
  onDeleted: PropTypes.func,
  onNotInterested: PropTypes.func,
  onShared: PropTypes.func,
  onSaveStateChange: PropTypes.func,
};

export default VideoBottomSheet;
