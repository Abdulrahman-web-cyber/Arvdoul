// src/components/profile/ProfileOptionsMenu.jsx
//
// Refined iOS-grade Grouped Action Sheet for Arvdoul Profiles.
// Features mobile top drag indicator, inset hairline-divided sections,
// crisp 18px monochrome/accent icons, zero decorative pill clutter,
// Lite Mode backdrop gating, and accessible keyboard focus controls.

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../../context/AuthContext';
import { cn } from '../../lib/utils';
import {
  Share2, Link2, ShieldAlert, Loader2, X, UserX, BadgeCheck, Flag, VolumeX, Volume2, ShieldMinus,
  Eye, QrCode, Crown, Settings, Award, MapPin, MessageCircle, Phone, Gift, UserPlus, UserCheck,
  Coins, BarChart2, ChevronRight, Info, Video,
} from 'lucide-react';
import { toast as sonnerToast } from 'sonner';
import { shareProfile, getProfileUrl, copyToClipboard, shareUrl } from '../../utils/shareUtils.js';
import { buildReferralLink, ensureReferralCode } from '../../services/referralService.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
import { getAdaptiveTuning } from '../../utils/deviceCapabilities.js';
import { pickHandle } from '../../services/profileReadModel.js';

const REPORT_PRESETS = [
  'Harassment or bullying',
  'Spam or scam',
  'Impersonation',
  'Inappropriate content',
];

const ActionRow = ({
  icon: Icon,
  label,
  subtitle = null,
  onClick,
  disabled = false,
  busy = false,
  tone = 'default',
  isDark = false,
  trailing = true,
}) => {
  const toneIcon =
    tone === 'danger'
      ? (isDark ? 'text-[var(--arv-error)]' : 'text-[var(--arv-error)]')
      : tone === 'success'
        ? (isDark ? 'text-[var(--arv-success)]' : 'text-[var(--arv-success)]')
        : tone === 'amber'
          ? (isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]')
          : isDark
            ? 'text-arv-ink-muted'
            : 'text-arv-ink-secondary';

  const toneText =
    tone === 'danger'
      ? (isDark ? 'text-[var(--arv-error)] font-semibold' : 'text-[var(--arv-error)] font-semibold')
      : isDark
        ? 'text-arv-ink-muted'
        : 'text-arv-ink';

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy || undefined}
      className={cn(
        'w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer',
        'disabled:opacity-50 disabled:cursor-not-allowed',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple',
        isDark
          ? 'hover:bg-white/[0.06] active:bg-white/[0.10]'
          : 'hover:bg-[var(--arv-surface-hover)] active:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)]'
      )}
    >
      <span className="flex items-center gap-3 min-w-0">
        {busy ? (
          <Loader2 className={cn('w-[18px] h-[18px] shrink-0 animate-spin', toneIcon)} aria-hidden="true" />
        ) : (
          <Icon className={cn('w-[18px] h-[18px] shrink-0', toneIcon)} aria-hidden="true" />
        )}
        <span className="min-w-0">
          <span className={cn('block text-[14px] font-medium leading-tight truncate', toneText)}>
            {label}
          </span>
          {subtitle && (
            <span className={cn('block text-[11.5px] leading-snug truncate mt-0.5', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
              {subtitle}
            </span>
          )}
        </span>
      </span>

      {trailing && (
        <ChevronRight
          className={cn('w-4 h-4 shrink-0', isDark ? 'text-arv-ink-secondary' : 'text-arv-ink-muted')}
          aria-hidden="true"
        />
      )}
    </button>
  );
};

const ActionGroup = ({ title, children, isDark }) => (
  <div className="space-y-1.5">
    {title && (
      <p className={cn(
        'px-1.5 text-[11px] font-semibold uppercase tracking-[0.07em]',
        isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
      )}>
        {title}
      </p>
    )}
    <div
      className={cn(
        'rounded-2xl border overflow-hidden divide-y',
        isDark
          ? 'bg-white/[0.035] border-white/[0.08] divide-white/[0.06]'
          : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] divide-[var(--arv-border-subtle)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]'
      )}
    >
      {children}
    </div>
  </div>
);

const ProfileOptionsMenu = ({
  profile,
  isOwner = false,
  onClose,
  theme = 'light',
  capabilities,
  onRelationshipChange,
  friendshipStatus = 'none',
  friendRequestLoading = false,
  onFriendRequestToggle,
  onCancelFriendRequest,
  onDeclineFriendRequest,
  onRemoveFriend,
  onOpenTipModal,
  onOpenLocationSetup,
}) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const callsEnabled = useFeatureFlag('messaging.calls');
  const [busy, setBusy] = useState(null);
  const [blocked, setBlocked] = useState(Boolean(capabilities?.isBlocking || profile?.isBlocked || profile?.isBlockedByViewer));
  const [muted, setMuted] = useState(Boolean(capabilities?.isMuted || profile?.isMuted));
  const [restricted, setRestricted] = useState(Boolean(capabilities?.isRestricted || profile?.isRestricted));
  const [showReportDialog, setShowReportDialog] = useState(false);
  const [reportReason, setReportReason] = useState('');

  const isLiteMode = getAdaptiveTuning().isLiteMode;
  const userId = profile?.uid || profile?.id;

  useEffect(() => {
    let active = true;
    if (user?.uid && userId && !isOwner) {
      import('../../services/userService.js').then(({ getUserService }) => {
        const svc = getUserService();
        Promise.all([
          svc.isBlocked(user.uid, userId).catch(() => null),
          svc.isMuted(user.uid, userId).catch(() => null),
          svc.isRestricted(user.uid, userId).catch(() => null),
        ]).then(([bRes, mRes, rRes]) => {
          if (!active) return;
          if (bRes?.blocked !== undefined) setBlocked(Boolean(bRes.blocked));
          if (mRes?.muted !== undefined) setMuted(Boolean(mRes.muted));
          if (rRes?.restricted !== undefined) setRestricted(Boolean(rRes.restricted));
        });
      });
    }
    return () => { active = false; };
  }, [user?.uid, userId, isOwner]);

  const profileUrl = getProfileUrl(profile || { uid: userId });
  const isDark = theme === 'dark' || theme === 'midnight';

  const menuA11y = useDialogA11y({ open: true, onClose });
  const reportA11y = useDialogA11y({
    open: showReportDialog,
    onClose: () => setShowReportDialog(false),
  });

  const handleShare = useCallback(async () => {
    try {
      const res = await shareProfile(profile || { uid: userId });
      if (res?.copied) {
        toast.success('Profile link copied to clipboard!');
      }
      onClose?.();
    } catch (error) { logIgnored('src/components/profile/ProfileOptionsMenu.jsx:200')(error);
      // user canceled
    }
  }, [profile, userId, onClose]);

  const handleCopy = useCallback(async () => {
    try {
      const copied = await copyToClipboard(profileUrl);
      if (copied) {
        toast.success('Profile link copied to clipboard!');
      } else {
        toast.error('Could not copy link.');
      }
      onClose?.();
    } catch {
      toast.error('Could not copy link.');
    }
  }, [profileUrl, onClose]);

  const handleInvite = useCallback(async () => {
    try {
      const target = profile?.uid ? profile : { uid: userId };
      const code = await ensureReferralCode(userId || target.uid);
      const res = await shareUrl(buildReferralLink(target, { code }), {
        title: 'Join me on Arvdoul',
        text: 'Create your Arvdoul account with my invite link.',
      });
      if (res?.copied) toast.success('Invite link copied to clipboard!');
      onClose?.();
    } catch (error) {
      logIgnored('src/components/profile/ProfileOptionsMenu.jsx:invite')(error);
      toast.error('Could not share invite link.');
    }
  }, [profile, userId, onClose]);

  const handleBlock = useCallback(async () => {
    if (!user?.uid || busy) return;
    setBusy('block');
    try {
      const { getUserService } = await import('../../services/userService.js');
      const svc = getUserService();
      if (blocked) {
        await svc.unblockUser(user.uid, userId);
        setBlocked(false);
        onRelationshipChange?.({ type: 'block', value: false });
        toast.success('User unblocked.');
      } else {
        await svc.blockUser(user.uid, userId);
        setBlocked(true);
        onRelationshipChange?.({ type: 'block', value: true });
        toast.success('User blocked.');
      }
      onClose?.();
    } catch {
      toast.error('Action failed.');
    } finally {
      setBusy(null);
    }
  }, [user?.uid, userId, blocked, busy, onClose, onRelationshipChange]);

  const handleMute = useCallback(async () => {
    if (!user?.uid || busy) return;
    setBusy('mute');
    try {
      const { getUserService } = await import('../../services/userService.js');
      const svc = getUserService();
      if (muted) {
        await svc.unmuteUser(user.uid, userId);
        setMuted(false);
        onRelationshipChange?.({ type: 'mute', value: false });
        toast.success('User unmuted.');
      } else {
        await svc.muteUser(user.uid, userId);
        setMuted(true);
        onRelationshipChange?.({ type: 'mute', value: true });
        toast.success('User muted.');
      }
      onClose?.();
    } catch {
      toast.error('Action failed.');
    } finally {
      setBusy(null);
    }
  }, [user?.uid, userId, muted, busy, onClose, onRelationshipChange]);

  const handleRestrict = useCallback(async () => {
    if (!user?.uid || busy) return;
    setBusy('restrict');
    try {
      const { getUserService } = await import('../../services/userService.js');
      const svc = getUserService();
      if (restricted) {
        await svc.unrestrictUser(user.uid, userId);
        setRestricted(false);
        onRelationshipChange?.({ type: 'restrict', value: false });
        toast.success('Restriction removed.');
      } else {
        await svc.restrictUser(user.uid, userId);
        setRestricted(true);
        onRelationshipChange?.({ type: 'restrict', value: true });
        toast.success('User restricted.');
      }
      onClose?.();
    } catch {
      toast.error('Action failed.');
    } finally {
      setBusy(null);
    }
  }, [user?.uid, userId, restricted, busy, onClose, onRelationshipChange]);

  const handleSubmitReport = useCallback(async (e) => {
    e?.preventDefault();
    if (!user?.uid || busy) return;
    const reason = reportReason.trim();
    if (!reason) {
      toast.error('Please enter a reason for reporting');
      return;
    }
    setBusy('report');
    try {
      const { getUserService } = await import('../../services/userService.js');
      await getUserService().reportUser(user.uid, userId, reason, 'profile');
      toast.success('Report submitted. Our team will review it.');
      setShowReportDialog(false);
      setReportReason('');
      onClose?.();
    } catch {
      toast.error('Could not submit report.');
    } finally {
      setBusy(null);
    }
  }, [user?.uid, userId, reportReason, busy, onClose]);

  const friendLabel = friendshipStatus === 'friends'
    ? 'Friends'
    : friendshipStatus === 'received'
      ? 'Accept Friend Request'
      : friendshipStatus === 'pending'
        ? (onCancelFriendRequest ? 'Cancel Friend Request' : 'Friend Request Sent')
        : 'Add Friend';

  const menuNode = (
    <div
      className={cn(
        'fixed inset-0 z-[9999] flex items-end sm:items-center justify-center p-0 pt-20 sm:p-4 arv-media-overlay animate-in fade-in duration-150',
        !isLiteMode && 'backdrop-blur'
      )}
      onClick={onClose}
    >
      <div
        ref={menuA11y.dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Profile options"
        tabIndex={-1}
        onKeyDown={menuA11y.handleKeyDown}
        className="arv-glass-f w-full max-w-[400px] max-sm:rounded-b-none max-sm:rounded-t-[28px] sm:rounded-[26px] overflow-hidden relative z-[10000] text-arv-ink"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top optical hairline */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
          style={{ background: BRAND_GRADIENT }}
        />

        {/* Mobile sheet drag handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <span
            aria-hidden="true"
            className={cn('w-9 h-1 rounded-full', isDark ? 'bg-white/25' : 'bg-arv-surface-secondary')}
          />
        </div>

        {/* Sheet Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)]">
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold tracking-tight leading-tight">
              Profile Options
            </h2>
            {pickHandle([profile?.username]) && (
              <p className={cn('text-xs font-medium truncate mt-0.5', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                @{pickHandle([profile?.username])}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className={cn(
              'min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              isDark ? 'hover:bg-white/10 text-arv-ink-muted hover:text-onmedia' : 'hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary hover:text-arv-ink'
            )}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Grouped Action Sections */}
        <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto overscroll-contain">
          {/* Group 1: Identity & Sharing */}
          <ActionGroup title="Identity & Sharing" isDark={isDark}>
            <ActionRow
              icon={Share2}
              label="Share Profile"
              onClick={handleShare}
              isDark={isDark}
            />
            <ActionRow
              icon={Link2}
              label="Copy Profile Link"
              onClick={handleCopy}
              isDark={isDark}
              trailing={false}
            />
            {isOwner && (
              <>
                <ActionRow
                  icon={UserPlus}
                  label="Invite Friends"
                  subtitle="Share your referral link and grow your circle"
                  onClick={handleInvite}
                  isDark={isDark}
                />
                <ActionRow
                  icon={QrCode}
                  label="Identity QR Code"
                  onClick={() => {
                    onClose?.();
                    window.dispatchEvent(new CustomEvent('arvdoul:open_qr_code'));
                  }}
                  isDark={isDark}
                />
                <ActionRow
                  icon={Crown}
                  label="Digital Passport"
                  onClick={() => {
                    onClose?.();
                    navigate('/passport');
                  }}
                  isDark={isDark}
                />
                <ActionRow
                  icon={Info}
                  label="About Profile"
                  onClick={() => {
                    onClose?.();
                    navigate('/profile/about');
                  }}
                  isDark={isDark}
                />
                <ActionRow
                  icon={Award}
                  label="Civic Titles & Provenance"
                  onClick={() => {
                    onClose?.();
                    navigate('/titles');
                  }}
                  isDark={isDark}
                />
                <ActionRow
                  icon={MapPin}
                  label="Civic Location"
                  onClick={() => {
                    onClose?.();
                    if (onOpenLocationSetup) onOpenLocationSetup();
                    else window.dispatchEvent(new CustomEvent('arvdoul:open_location_setup'));
                  }}
                  isDark={isDark}
                />
              </>
            )}
            {!isOwner && (
              <>
                <ActionRow
                  icon={Crown}
                  label="Inspect Passport"
                  onClick={() => {
                    onClose?.();
                    navigate(`/passport/${userId}`);
                  }}
                  isDark={isDark}
                />
                {userId && (
                  <ActionRow
                    icon={Info}
                    label="About Profile"
                    onClick={() => {
                      onClose?.();
                      navigate(`/profile/${userId}/about`);
                    }}
                    isDark={isDark}
                  />
                )}
              </>
            )}
          </ActionGroup>

          {/* Group 2 (Owner): Perspectives & Studio */}
          {isOwner && (
            <ActionGroup title="Perspectives & Studio" isDark={isDark}>
              <ActionRow
                icon={Eye}
                label="View Profile As..."
                subtitle="Preview how visitors, followers, or connections see you"
                onClick={() => {
                  onClose?.();
                  window.dispatchEvent(new CustomEvent('arvdoul:open_perspective_modal'));
                }}
                isDark={isDark}
              />
              <ActionRow
                icon={BarChart2}
                label="Profile Insights & Views"
                onClick={() => {
                  onClose?.();
                  navigate('/profile/analytics');
                }}
                isDark={isDark}
              />
              <ActionRow
                icon={Coins}
                label="Coins Treasury"
                tone="amber"
                onClick={() => {
                  onClose?.();
                  navigate('/coins');
                }}
                isDark={isDark}
              />
              <ActionRow
                icon={Settings}
                label="Account Settings"
                onClick={() => {
                  onClose?.();
                  navigate('/settings');
                }}
                isDark={isDark}
              />
            </ActionGroup>
          )}

          {/* Group 2 (Visitor): Connect & Patronage */}
          {!isOwner && (onFriendRequestToggle || callsEnabled || onOpenTipModal || userId) && (
            <ActionGroup title="Connect & Patronage" isDark={isDark}>
              {onFriendRequestToggle && (
                <ActionRow
                  icon={friendshipStatus === 'friends' ? UserCheck : UserPlus}
                  label={friendLabel}
                  busy={friendRequestLoading}
                  disabled={friendRequestLoading || friendshipStatus === 'friends'}
                  tone={friendshipStatus === 'friends' ? 'success' : 'default'}
                  onClick={() => {
                    const action = friendshipStatus === 'pending' && onCancelFriendRequest
                      ? onCancelFriendRequest
                      : onFriendRequestToggle;
                    onClose?.();
                    action?.();
                  }}
                  isDark={isDark}
                />
              )}
              {friendshipStatus === 'received' && onDeclineFriendRequest && (
                <ActionRow
                  icon={X}
                  label="Decline Friend Request"
                  busy={friendRequestLoading}
                  disabled={friendRequestLoading}
                  tone="danger"
                  onClick={() => {
                    onClose?.();
                    onDeclineFriendRequest();
                  }}
                  isDark={isDark}
                  trailing={false}
                />
              )}
              {friendshipStatus === 'friends' && onRemoveFriend && (
                <ActionRow
                  icon={UserX}
                  label="Remove Friend"
                  busy={friendRequestLoading}
                  disabled={friendRequestLoading}
                  tone="danger"
                  onClick={() => {
                    onClose?.();
                    onRemoveFriend();
                  }}
                  isDark={isDark}
                  trailing={false}
                />
              )}
              {callsEnabled && (
                <>
                  <ActionRow
                    icon={Phone}
                    label="Audio Call"
                    busy={busy === 'call'}
                    disabled={busy === 'call'}
                    onClick={async () => {
                      if (!userId || !user?.uid || busy) return;
                      setBusy('call');
                      try {
                        const { getMessagingService } = await import('../../services/messagesService.js');
                        const result = await getMessagingService().startDirectConversation(userId, user.uid);
                        if (result?.status === 'conversation' && result.conversationId) {
                          onClose?.();
                          navigate(`/call/${result.conversationId}?type=audio`);
                        } else if (result?.status === 'request') {
                          onClose?.();
                          sonnerToast.info('Message request sent — call is available once accepted.');
                        } else if (result?.status === 'blocked') {
                          sonnerToast.error('Cannot call a blocked account.');
                        } else {
                          sonnerToast.error('Could not start audio call.');
                        }
                      } catch {
                        sonnerToast.error('Could not start audio call.');
                      } finally {
                        setBusy(null);
                      }
                    }}
                    isDark={isDark}
                  />
                  <ActionRow
                    icon={Video}
                    label="Video Call"
                    busy={busy === 'video-call'}
                    disabled={busy === 'video-call'}
                    onClick={async () => {
                      if (!userId || !user?.uid || busy) return;
                      setBusy('video-call');
                      try {
                        const { getMessagingService } = await import('../../services/messagesService.js');
                        const result = await getMessagingService().startDirectConversation(userId, user.uid);
                        if (result?.status === 'conversation' && result.conversationId) {
                          onClose?.();
                          navigate(`/call/${result.conversationId}?type=video`);
                        } else if (result?.status === 'request') {
                          onClose?.();
                          sonnerToast.info('Message request sent — call is available once accepted.');
                        } else if (result?.status === 'blocked') {
                          sonnerToast.error('Cannot call a blocked account.');
                        } else {
                          sonnerToast.error('Could not start video call.');
                        }
                      } catch {
                        sonnerToast.error('Could not start video call.');
                      } finally {
                        setBusy(null);
                      }
                    }}
                    isDark={isDark}
                  />
                </>
              )}
              {onOpenTipModal && (
                <ActionRow
                  icon={Gift}
                  label="Send Coins / Gift"
                  tone="amber"
                  onClick={() => {
                    onClose?.();
                    onOpenTipModal();
                  }}
                  isDark={isDark}
                />
              )}
              <ActionRow
                icon={MessageCircle}
                label="Send via Direct Message"
                onClick={() => {
                  onClose?.();
                  navigate(`/messages/new?shareProfile=${userId}`);
                }}
                isDark={isDark}
              />
            </ActionGroup>
          )}

          {/* Group 3 (Visitor): Safety & Moderation */}
          {!isOwner && (
            <ActionGroup title="Safety & Moderation" isDark={isDark}>
              <ActionRow
                icon={muted ? Volume2 : VolumeX}
                label={muted ? 'Unmute Profile' : 'Mute Profile'}
                busy={busy === 'mute'}
                tone={muted ? 'success' : 'default'}
                onClick={handleMute}
                isDark={isDark}
                trailing={false}
              />
              <ActionRow
                icon={restricted ? BadgeCheck : ShieldMinus}
                label={restricted ? 'Unrestrict Profile' : 'Restrict Profile'}
                busy={busy === 'restrict'}
                tone={restricted ? 'success' : 'default'}
                onClick={handleRestrict}
                isDark={isDark}
                trailing={false}
              />
              <ActionRow
                icon={blocked ? BadgeCheck : UserX}
                label={blocked ? 'Unblock User' : 'Block User'}
                busy={busy === 'block'}
                tone={blocked ? 'success' : 'danger'}
                onClick={handleBlock}
                isDark={isDark}
                trailing={false}
              />
              <ActionRow
                icon={ShieldAlert}
                label="Report Profile"
                tone="danger"
                onClick={() => setShowReportDialog(true)}
                isDark={isDark}
              />
            </ActionGroup>
          )}
        </div>
      </div>

      {/* Report Profile Sub-Modal */}
      {showReportDialog && (
        <div
          className={cn(
            'fixed inset-0 z-[10005] flex items-center justify-center p-4 pt-20 pb-24 sm:p-4 arv-media-overlay',
            !isLiteMode && 'backdrop-blur'
          )}
          onClick={(e) => { e.stopPropagation(); setShowReportDialog(false); }}
        >
          <div
            ref={reportA11y.dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Report Profile"
            tabIndex={-1}
            onKeyDown={reportA11y.handleKeyDown}
            className="arv-glass-f w-full max-w-sm rounded-[26px] p-6 relative text-arv-ink"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Flag className="w-5 h-5 text-[var(--arv-warning)]" />
                <h3 className="font-bold text-base">Report Profile</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowReportDialog(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-arv-ink-secondary hover:text-arv-ink dark:text-arv-ink-secondary dark:hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                aria-label="Close report dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-3">
              Why are you reporting @{profile?.username || profile?.displayName || 'this user'}?
            </p>
            <div className="flex flex-wrap gap-1.5 mb-3">
              {REPORT_PRESETS.map((preset) => {
                const selected = reportReason === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setReportReason(preset)}
                    className={cn(
                      'px-2.5 py-1.5 min-h-[36px] rounded-xl text-[11px] font-semibold border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      selected
                        ? 'border-[var(--arv-warning)] bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]'
                        : isDark
                          ? 'border-white/10 bg-white/5 text-arv-ink-muted hover:bg-white/10'
                          : 'border-arv-line bg-arv-canvas-elevated text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                    )}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <form onSubmit={handleSubmitReport} className="space-y-3">
              <textarea
                aria-label="Report reason"
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                placeholder="Spam, harassment, inappropriate content, impersonation..."
                rows={3}
                maxLength={300}
                className={cn(
                  'w-full p-3 text-sm rounded-2xl border resize-none focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'bg-black/20 border-white/10 text-onmedia placeholder:text-arv-ink-muted' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink placeholder:text-arv-ink-muted'
                )}
              />
              <div className="flex items-center gap-2 justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowReportDialog(false)}
                  className={cn(
                    'px-4 py-2 min-h-[44px] rounded-2xl text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'bg-white/10 text-arv-ink-muted hover:bg-white/15' : 'bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]'
                  )}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy === 'report' || !reportReason.trim()}
                  className="px-4 py-2 min-h-[44px] rounded-2xl text-xs font-bold bg-[var(--arv-warning)] hover:bg-[var(--arv-warning)] text-onaccent flex items-center gap-1.5 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  {busy === 'report' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Submit Report
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(menuNode, document.body) : menuNode;
};

export default ProfileOptionsMenu;
