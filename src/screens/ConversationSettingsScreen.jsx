// src/screens/ConversationSettingsScreen.jsx
//
// Full conversation management: Group Info, Add Members, Wallpaper Theme,
// Safety Code Verification, Export Transcript, Pin/Mute/Archive, Disappearing
// Messages, Read Receipts, Clear/Delete Chat, Leave Group, and Block Peer.

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { cn } from '../lib/utils';
import { unknownNumber } from '../lib/unknownNumber.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import {
  Settings,
  Bell,
  BellOff,
  Users,
  LogOut,
  Loader2,
  Pin,
  Info,
  Archive,
  ArchiveRestore,
  Timer,
  EyeOff,
  Eye,
  UserPlus,
  Palette,
  ShieldCheck,
  Download,
  Clock,
  Trash2,
  Ban,
  Check,
} from 'lucide-react';
import ErrorState from '../design-system/ErrorState.jsx';
import ScreenHeader from '../components/Shared/ScreenHeader.jsx';
import { LazyImage } from '../components/Shared/LazyImage.jsx';
import AddGroupMembersModal from '../components/messaging/AddGroupMembersModal.jsx';
import SafetyNumberModal from '../components/messaging/SafetyNumberModal.jsx';
import {
  CHAT_THEMES,
  getConversationThemeId,
  setConversationThemeId,
  getSafetyVerifiedFingerprint,
} from '../utils/chatThemes.js';
import { asArray } from '../utils/collectionShape.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import {
  readWarmThread,
  readWarmConversations,
  patchWarmConversationMeta,
  removeWarmThread,
} from '../utils/localContentCache.js';

export default function ConversationSettingsScreen() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const { user, loading: authLoading } = useAuth();
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const { tier } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();

  const warmSeed = useMemo(() => {
    if (!user?.uid || !conversationId) return null;
    const threadConv = readWarmThread(user.uid, conversationId)?.conversation;
    if (threadConv) return threadConv;
    const inboxMatch = readWarmConversations(user.uid)?.conversations?.find((c) => c?.id === conversationId);
    return inboxMatch || null;
  }, [user?.uid, conversationId]);

  const [conv, setConv] = useState(warmSeed);
  const [loading, setLoading] = useState(!warmSeed);
  const [loadError, setLoadError] = useState(null);
  const [muted, setMuted] = useState(() => Boolean(warmSeed?.muted ?? warmSeed?.mutedBy?.includes(user?.uid)));
  const [pinned, setPinned] = useState(() => Boolean(warmSeed?.pinned ?? warmSeed?.pinnedBy?.includes(user?.uid)));
  const [archived, setArchived] = useState(() => Boolean(warmSeed?.isArchived ?? warmSeed?.archivedBy?.includes(user?.uid) ?? warmSeed?.category === 'archived'));
  const [disappearAfter, setDisappearAfter] = useState(() => (warmSeed?.ephemeral ? Number(warmSeed?.disappearAfter || 0) : 0));
  const [disableReceipts, setDisableReceipts] = useState(() => Boolean(warmSeed?.disableReadReceipts));
  const [acting, setActing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [selectedTheme, setSelectedTheme] = useState(() => (
    user?.uid && conversationId ? getConversationThemeId(user.uid, conversationId) : 'default'
  ));
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [safetyVerified, setSafetyVerified] = useState(() => (
    user?.uid && conversationId ? Boolean(getSafetyVerifiedFingerprint(user.uid, conversationId)) : false
  ));

  const colors = {
    bg: isDark ? 'bg-[#03071B]' : 'bg-[#F6F8FC]',
    card: isDark ? 'bg-[#090F2D] border border-white/[0.08]' : 'bg-white border border-slate-200/90',
    text: isDark ? 'text-white' : 'text-slate-900',
    secondary: isDark ? 'text-slate-400' : 'text-slate-600',
  };

  useEffect(() => {
    if (!warmSeed) return;
    setConv((prev) => prev || warmSeed);
    setMuted(Boolean(warmSeed.muted ?? warmSeed.mutedBy?.includes(user?.uid)));
    setPinned(Boolean(warmSeed.pinned ?? warmSeed.pinnedBy?.includes(user?.uid)));
    setArchived(Boolean(warmSeed.isArchived ?? warmSeed.archivedBy?.includes(user?.uid) ?? warmSeed.category === 'archived'));
    setDisappearAfter(warmSeed.ephemeral ? Number(warmSeed.disappearAfter || 0) : 0);
    setDisableReceipts(Boolean(warmSeed.disableReadReceipts));
    setSelectedTheme(getConversationThemeId(user?.uid, conversationId));
    setSafetyVerified(Boolean(getSafetyVerifiedFingerprint(user?.uid, conversationId)));
    setLoading(false);
  }, [warmSeed, user?.uid, conversationId]);

  const load = useCallback(async () => {
    if (!conversationId) {
      setLoading(false);
      setLoadError('Conversation not specified.');
      return;
    }
    if (authLoading) {
      if (!warmSeed) setLoading(true);
      return;
    }
    if (!user?.uid) {
      setLoading(false);
      setLoadError('Please sign in to view conversation settings.');
      return;
    }
    if (!warmSeed) setLoading(true);
    setLoadError(null);
    try {
      const mod = await import('../services/messagesService.js');
      const service = mod.getMessagingService ? mod.getMessagingService() : mod.default?.getMessagingService?.() || mod.default;
      const res = await service.getConversation(conversationId, { cacheFirst: false, refreshParticipants: true });
      if (res?.success && res.conversation) {
        setConv(res.conversation);
        setMuted(res.conversation.mutedBy?.includes(user.uid) || false);
        setPinned(res.conversation.pinnedBy?.includes(user.uid) || false);
        setArchived(res.conversation.archivedBy?.includes(user.uid) || false);
        setDisappearAfter(res.conversation.ephemeral ? Number(res.conversation.disappearAfter || 0) : 0);
        setDisableReceipts(Boolean(res.conversation.disableReadReceipts));
        setSelectedTheme(getConversationThemeId(user.uid, conversationId));
        setSafetyVerified(Boolean(getSafetyVerifiedFingerprint(user.uid, conversationId)));
        patchWarmConversationMeta(user.uid, conversationId, res.conversation);
      } else {
        removeWarmThread(user.uid, conversationId);
        setConv(null);
        setLoadError(res?.error || 'Conversation not found.');
      }
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('not a participant') || msg.includes('permission') || msg.includes('unavailable')) {
        removeWarmThread(user.uid, conversationId);
        setConv(null);
        setLoadError(err?.message || 'Conversation unavailable.');
      } else if (!warmSeed) {
        setLoadError(err?.message || 'Could not load conversation settings.');
      }
    } finally {
      setLoading(false);
    }
  }, [conversationId, user?.uid, authLoading, warmSeed]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleMute = async () => {
    if (!user?.uid || acting) return;
    setActing(true);
    const nextMuted = !muted;
    try {
      const mod = await import('../services/messagesService.js');
      const service = mod.getMessagingService ? mod.getMessagingService() : mod.default?.getMessagingService?.() || mod;
      if (muted) await service.unmuteConversation(conversationId, user.uid);
      else await service.muteConversation(conversationId, user.uid);
      setMuted(nextMuted);
      const nextMutedBy = nextMuted
        ? Array.from(new Set([...(conv?.mutedBy || []), user.uid]))
        : (conv?.mutedBy || []).filter((id) => id !== user.uid);
      setConv((prev) => (prev ? { ...prev, mutedBy: nextMutedBy } : prev));
      patchWarmConversationMeta(user.uid, conversationId, { muted: nextMuted, isMuted: nextMuted, mutedBy: nextMutedBy });
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read'));
      toast.success(muted ? 'Conversation unmuted.' : 'Conversation muted.');
    } catch (err) {
      toast.error(err?.message || 'Could not update mute setting.');
    } finally {
      setActing(false);
    }
  };

  const togglePin = async () => {
    if (!user?.uid || acting) return;
    setActing(true);
    const nextPinned = !pinned;
    try {
      const mod = await import('../services/messagesService.js');
      const service = mod.getMessagingService ? mod.getMessagingService() : mod.default?.getMessagingService?.() || mod;
      if (pinned) await service.unpinConversation(conversationId, user.uid);
      else await service.pinConversation(conversationId, user.uid);
      setPinned(nextPinned);
      const nextPinnedBy = nextPinned
        ? Array.from(new Set([...(conv?.pinnedBy || []), user.uid]))
        : (conv?.pinnedBy || []).filter((id) => id !== user.uid);
      setConv((prev) => (prev ? { ...prev, pinnedBy: nextPinnedBy } : prev));
      patchWarmConversationMeta(user.uid, conversationId, { pinned: nextPinned, isPinned: nextPinned, pinnedBy: nextPinnedBy });
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read'));
      toast.success(pinned ? 'Conversation unpinned.' : 'Conversation pinned');
    } catch (err) {
      toast.error(err?.message || 'Could not update pin setting.');
    } finally {
      setActing(false);
    }
  };

  const toggleArchive = async () => {
    if (!user?.uid || acting) return;
    setActing(true);
    const nextArchived = !archived;
    try {
      const mod = await import('../services/messagesService.js');
      const service = mod.getMessagingService ? mod.getMessagingService() : mod.default?.getMessagingService?.() || mod;
      if (archived) await service.unarchiveConversation(conversationId, user.uid);
      else await service.archiveConversation(conversationId, user.uid);
      setArchived(nextArchived);
      const nextArchivedBy = nextArchived
        ? Array.from(new Set([...(conv?.archivedBy || []), user.uid]))
        : (conv?.archivedBy || []).filter((id) => id !== user.uid);
      const baseCat = conv?.type === 'group' ? 'groups' : conv?.type === 'channel' ? 'channels' : 'personal';
      setConv((prev) => (prev ? { ...prev, archivedBy: nextArchivedBy } : prev));
      patchWarmConversationMeta(user.uid, conversationId, {
        isArchived: nextArchived,
        archivedBy: nextArchivedBy,
        category: nextArchived ? 'archived' : baseCat,
      });
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read'));
      toast.success(archived ? 'Conversation unarchived.' : 'Conversation archived.');
    } catch (err) {
      toast.error(err?.message || 'Could not update archive state.');
    } finally {
      setActing(false);
    }
  };

  const handleDisappearChange = async (seconds) => {
    if (!user?.uid || acting) return;
    setActing(true);
    try {
      const mod = await import('../services/messagesService.js');
      const service = mod.getMessagingService ? mod.getMessagingService() : mod.default?.getMessagingService?.() || mod;
      await service.setConversationDisappearingTimer(conversationId, user.uid, seconds || null);
      const nextSeconds = Number(seconds) || 0;
      setDisappearAfter(nextSeconds);
      setConv((prev) => (prev ? { ...prev, ephemeral: nextSeconds > 0, disappearAfter: nextSeconds || null } : prev));
      patchWarmConversationMeta(user.uid, conversationId, {
        ephemeral: nextSeconds > 0,
        disappearAfter: nextSeconds || null,
      });
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
      toast.success(seconds ? 'Disappearing messages updated.' : 'Disappearing messages turned off.');
    } catch (err) {
      toast.error(err?.message || 'Could not update disappearing timer.');
    } finally {
      setActing(false);
    }
  };

  const toggleReadReceipts = async () => {
    if (!user?.uid || acting) return;
    setActing(true);
    const next = !disableReceipts;
    try {
      const mod = await import('../services/messagesService.js');
      const service = mod.getMessagingService ? mod.getMessagingService() : mod.default?.getMessagingService?.() || mod;
      await service.setConversationReadReceipts(conversationId, user.uid, next);
      setDisableReceipts(next);
      setConv((prev) => (prev ? { ...prev, disableReadReceipts: next } : prev));
      patchWarmConversationMeta(user.uid, conversationId, { disableReadReceipts: next });
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
      toast.success(next ? 'Read receipts turned off.' : 'Read receipts turned on.');
    } catch (err) {
      toast.error(err?.message || 'Could not update read receipts.');
    } finally {
      setActing(false);
    }
  };

  const handleSelectTheme = (themeId) => {
    const applied = setConversationThemeId(user?.uid, conversationId, themeId);
    setSelectedTheme(applied);
    window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId, themeId: applied } }));
    const label = CHAT_THEMES.find((t) => t.id === applied)?.name || 'Default';
    toast.success(`Chat theme set to ${label}`);
  };

  const handleExportChat = async () => {
    if (!user?.uid || exporting) return;
    setExporting(true);
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      const res = await getMessagingService().exportConversationText(conversationId, user.uid);
      toast.success(`Exported ${res.messageCount} messages (${res.filename})`);
    } catch (err) {
      toast.error(err?.message || 'Could not export conversation transcript');
    } finally {
      setExporting(false);
    }
  };

  const handleClearChat = async () => {
    if (!user?.uid || acting) return;
    const ok = await confirm({
      title: 'Clear chat history?',
      description: 'Messages will be cleared only on your account. Other participants still keep their copies.',
      confirmText: 'Clear history',
      tone: 'danger',
    });
    if (!ok) return;
    setActing(true);
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      await getMessagingService().clearConversationHistory(conversationId, user.uid);
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read'));
      toast.success('Chat history cleared');
    } catch (err) {
      toast.error(err?.message || 'Could not clear chat history');
    } finally {
      setActing(false);
    }
  };

  const handleDeleteChat = async () => {
    if (!user?.uid || acting) return;
    const ok = await confirm({
      title: 'Delete conversation?',
      description: 'This removes the conversation from your inbox and clears your history copy.',
      confirmText: 'Delete chat',
      tone: 'danger',
    });
    if (!ok) return;
    setActing(true);
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      await getMessagingService().deleteConversation(conversationId, user.uid);
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read'));
      toast.success('Conversation deleted');
      navigate('/messages');
    } catch (err) {
      toast.error(err?.message || 'Could not delete conversation');
      setActing(false);
    }
  };

  const handleLeave = async () => {
    if (!user?.uid || acting) return;
    const ok = await confirm({
      title: 'Leave conversation?',
      description: 'You will no longer receive messages from this conversation.',
      confirmText: 'Leave',
      tone: 'danger',
    });
    if (!ok) return;
    setActing(true);
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      await getMessagingService().leaveGroup(conversationId, user.uid);
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read'));
      toast.success('You left the conversation.');
      navigate('/messages');
    } catch {
      toast.error('Could not leave conversation.');
      setActing(false);
    }
  };

  const otherParticipantIds = useMemo(
    () => (Array.isArray(conv?.participants) ? conv.participants.filter((pid) => pid && pid !== user?.uid) : []),
    [conv?.participants, user?.uid]
  );
  const directPeerId = conv?.type === 'direct' && otherParticipantIds.length === 1 ? otherParticipantIds[0] : null;
  const detailsList = asArray(conv?.participantDetails);
  const directPeerProfile = useMemo(
    () => (directPeerId ? detailsList.find((p) => (p?.id || p?.uid) === directPeerId) : null),
    [directPeerId, detailsList]
  );

  const handleBlockPeer = async () => {
    if (!user?.uid || !directPeerId || acting) return;
    const peerLabel = directPeerProfile?.displayName || directPeerProfile?.name || 'this user';
    const ok = await confirm({
      title: `Block ${peerLabel}?`,
      description: 'They will no longer be able to message, call, or view your profile.',
      confirmText: 'Block',
      tone: 'danger',
    });
    if (!ok) return;
    setActing(true);
    try {
      const { getUserService } = await import('../services/userService.js');
      await getUserService().blockUser(user.uid, directPeerId);
      toast.success(`${peerLabel} blocked`);
      navigate('/messages');
    } catch (err) {
      toast.error(err?.message || 'Could not block user');
      setActing(false);
    }
  };

  const memberCount = unknownNumber(conv?.participants?.length);
  const memberNames = detailsList
    .filter((p) => p && typeof p === 'object')
    .map((p) => p.displayName || p.name || p.username)
    .filter(Boolean)
    .join(', ');

  const isAdmin = Boolean(
    conv?.admins?.includes(user?.uid) ||
    conv?.ownerId === user?.uid ||
    conv?.createdBy === user?.uid ||
    ['owner', 'admin'].includes(conv?.roles?.[user?.uid])
  );
  const isMod = Boolean(
    isAdmin || conv?.moderators?.includes(user?.uid) || conv?.roles?.[user?.uid] === 'moderator'
  );
  const invitePolicy = conv?.settings?.whoCanInvite === 'all' ? 'everyone' : (conv?.settings?.whoCanInvite || 'moderators');
  const canInviteMembers = Boolean(
    conv?.type === 'group' && (
      isAdmin ||
      (invitePolicy === 'everyone' && conv?.participants?.includes(user?.uid)) ||
      (invitePolicy === 'moderators' && isMod)
    )
  );
  const canManageGroupPrefs = Boolean(conv?.type !== 'group' || isAdmin);

  const heroTitle = conv?.title || conv?.name || directPeerProfile?.displayName || directPeerProfile?.name || 'Conversation';
  const heroAvatar = conv?.photoURL || directPeerProfile?.photoURL || directPeerProfile?.avatar || null;

  return (
    <div data-material-tier={tier} className={cn('flex-1 min-h-0 h-full overflow-y-auto', colors.bg)}>
      {!hasTopAppBar && (
        <ScreenHeader title="Conversation Settings" onBack={() => navigate(-1)} />
      )}

      <main className="max-w-md mx-auto px-4 py-6 space-y-4 pb-12">
        {loading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="w-6 h-6 text-arvdoul-purple animate-spin" aria-hidden="true" />
          </div>
        ) : loadError ? (
          <ErrorState title="Unable to load conversation" message={loadError} onRetry={load} />
        ) : (
          <>
            {/* Info card */}
            <div className={cn('rounded-2xl p-5 text-center', colors.card)}>
              {heroAvatar ? (
                <div className="w-16 h-16 mx-auto mb-3 rounded-2xl p-[2px]" style={{ background: BRAND_GRADIENT }}>
                  <LazyImage
                    src={getSafeAvatarUrl(heroAvatar, heroTitle, directPeerId || conversationId)}
                    alt={heroTitle}
                    className="w-full h-full rounded-[14px] object-cover"
                  />
                </div>
              ) : (
                <div className="w-16 h-16 mx-auto mb-3 rounded-2xl bg-arvdoul-purple/15 flex items-center justify-center">
                  <Users className="w-8 h-8 text-arvdoul-purple" aria-hidden="true" />
                </div>
              )}
              <h2 className={cn('font-bold text-lg', colors.text)}>{heroTitle}</h2>
              <p className={cn('text-sm mt-1 tabular-nums', colors.secondary)}>
                {memberCount === null ? 'Member count unavailable' : `${memberCount} members`}
                {memberNames ? ` · ${memberNames}` : ''}
              </p>
            </div>

            {/* Group Quick Management */}
            {conv?.type === 'group' && (
              <div className="space-y-2.5">
                {canInviteMembers && (
                  <button
                    type="button"
                    onClick={() => setShowAddMembers(true)}
                    className={cn(
                      'w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-95 text-white shadow-sm',
                    )}
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center">
                      <UserPlus className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="flex-1 text-left">
                      <p className="font-semibold text-sm">Add Group Members</p>
                      <p className="text-xs text-white/80">Invite friends or search anyone on Arvdoul</p>
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => navigate(`/messages/${conversationId}/info`)}
                  className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
                >
                  <div className="w-10 h-10 rounded-xl bg-arvdoul-purple/15 text-arvdoul-purple flex items-center justify-center">
                    <Info className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="flex-1 text-left">
                    <p className={cn('font-medium text-sm', colors.text)}>Group Information & Permissions</p>
                    <p className={cn('text-xs', colors.secondary)}>Edit photo, roles, invite links, and broadcast controls</p>
                  </div>
                </button>
              </div>
            )}

            {/* Pin / Mute / Archive */}
            <button
              type="button"
              onClick={togglePin}
              disabled={acting}
              className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
            >
              <div className="w-10 h-10 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center">
                <Pin className={cn('w-5 h-5', pinned && 'rotate-45 text-arvdoul-purple')} aria-hidden="true" />
              </div>
              <div className="flex-1 text-left">
                <p className={cn('font-medium text-sm', colors.text)}>{pinned ? 'Unpin Conversation' : 'Pin Conversation'}</p>
                <p className={cn('text-xs', colors.secondary)}>{pinned ? 'Remove from top of message list' : 'Keep at the top of your messages'}</p>
              </div>
            </button>

            <button
              type="button"
              onClick={toggleMute}
              disabled={acting}
              className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
            >
              <div className="w-10 h-10 rounded-xl bg-arvdoul-purple/15 text-arvdoul-purple flex items-center justify-center">
                {muted ? <BellOff className="w-5 h-5" aria-hidden="true" /> : <Bell className="w-5 h-5" aria-hidden="true" />}
              </div>
              <div className="flex-1 text-left">
                <p className={cn('font-medium text-sm', colors.text)}>{muted ? 'Unmute Conversation' : 'Mute Conversation'}</p>
                <p className={cn('text-xs', colors.secondary)}>{muted ? 'You will receive notifications again' : 'Stop receiving notifications'}</p>
              </div>
              {acting && <Loader2 className="w-4 h-4 animate-spin text-arvdoul-purple" aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={toggleArchive}
              disabled={acting}
              className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
            >
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
                {archived ? <ArchiveRestore className="w-5 h-5" aria-hidden="true" /> : <Archive className="w-5 h-5" aria-hidden="true" />}
              </div>
              <div className="flex-1 text-left">
                <p className={cn('font-medium text-sm', colors.text)}>{archived ? 'Unarchive Conversation' : 'Archive Conversation'}</p>
                <p className={cn('text-xs', colors.secondary)}>{archived ? 'Move back to your main inbox' : 'Move to the Archived folder'}</p>
              </div>
              {acting && <Loader2 className="w-4 h-4 animate-spin text-amber-500" aria-hidden="true" />}
            </button>

            {/* Chat Wallpaper & Theme */}
            <div className={cn('p-4 rounded-xl space-y-3', colors.card)}>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-500/15 text-purple-500 flex items-center justify-center shrink-0">
                  <Palette className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="flex-1 text-left">
                  <p className={cn('font-medium text-sm', colors.text)}>Chat Theme & Wallpaper</p>
                  <p className={cn('text-xs', colors.secondary)}>Personalize the visual backdrop of this thread</p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {CHAT_THEMES.map((preset) => {
                  const active = selectedTheme === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectTheme(preset.id)}
                      className={cn(
                        'p-2 rounded-xl border text-left transition-all flex flex-col gap-1.5',
                        active
                          ? 'border-purple-500 ring-2 ring-purple-500/30'
                          : isDark
                            ? 'border-white/10 hover:bg-white/5'
                            : 'border-slate-200 hover:bg-slate-50'
                      )}
                    >
                      <div
                        className="h-8 w-full rounded-lg flex items-center justify-center"
                        style={{ background: preset.previewGradient }}
                      >
                        {active && <Check className="w-4 h-4 text-white drop-shadow" aria-hidden="true" />}
                      </div>
                      <span className={cn('text-[11px] font-semibold truncate block', colors.text)}>
                        {preset.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Disappearing Messages */}
            <div className={cn('p-4 rounded-xl space-y-2.5', colors.card)}>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-sky-500/15 text-sky-500 flex items-center justify-center shrink-0">
                  <Timer className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="flex-1 text-left">
                  <p className={cn('font-medium text-sm', colors.text)}>Disappearing Messages</p>
                  <p className={cn('text-xs', colors.secondary)}>
                    {canManageGroupPrefs
                      ? 'New messages expire automatically after the selected window'
                      : 'Only group admins can change disappearing message timers'}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-5 gap-1.5 pt-1">
                {[
                  { label: 'Off', value: 0 },
                  { label: '1h', value: 3600 },
                  { label: '24h', value: 86400 },
                  { label: '7d', value: 604800 },
                  { label: '30d', value: 2592000 },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={acting || !canManageGroupPrefs}
                    onClick={() => handleDisappearChange(opt.value)}
                    className={cn(
                      'min-h-[38px] rounded-lg text-xs font-semibold transition-colors disabled:opacity-50',
                      disappearAfter === opt.value
                        ? 'bg-arvdoul-purple text-white'
                        : isDark
                          ? 'bg-white/5 hover:bg-white/10 text-slate-300'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Read Receipts */}
            <button
              type="button"
              onClick={toggleReadReceipts}
              disabled={acting || !canManageGroupPrefs}
              className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90 disabled:opacity-60', colors.card)}
            >
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
                {disableReceipts ? <EyeOff className="w-5 h-5" aria-hidden="true" /> : <Eye className="w-5 h-5" aria-hidden="true" />}
              </div>
              <div className="flex-1 text-left">
                <p className={cn('font-medium text-sm', colors.text)}>
                  {disableReceipts ? 'Read Receipts Off' : 'Read Receipts On'}
                </p>
                <p className={cn('text-xs', colors.secondary)}>
                  {!canManageGroupPrefs
                    ? 'Only group admins can change read receipt settings'
                    : disableReceipts
                      ? 'Others cannot see when you read their messages'
                      : 'Show read status to participants'}
                </p>
              </div>
            </button>

            {/* Safety Code Verification (1:1) */}
            {directPeerId && (
              <button
                type="button"
                onClick={() => setShowSafetyModal(true)}
                className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
              >
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="flex-1 text-left">
                  <p className={cn('font-medium text-sm', colors.text)}>
                    Verify Encryption Safety Code
                  </p>
                  <p className={cn('text-xs', colors.secondary)}>
                    {safetyVerified ? 'Verified on this device' : 'Compare security digits with this contact'}
                  </p>
                </div>
                {safetyVerified && (
                  <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-500">
                    Verified
                  </span>
                )}
              </button>
            )}

            {/* Export Chat Transcript */}
            <button
              type="button"
              onClick={handleExportChat}
              disabled={exporting}
              className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
            >
              <div className="w-10 h-10 rounded-xl bg-sky-500/15 text-sky-500 flex items-center justify-center">
                {exporting ? (
                  <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-5 h-5" aria-hidden="true" />
                )}
              </div>
              <div className="flex-1 text-left">
                <p className={cn('font-medium text-sm', colors.text)}>Export Chat Transcript</p>
                <p className={cn('text-xs', colors.secondary)}>Download recent messages as a readable .txt file</p>
              </div>
            </button>

            {/* Clear / Delete / Leave / Block */}
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={handleClearChat}
                disabled={acting}
                className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
              >
                <div className="w-10 h-10 rounded-xl bg-slate-500/15 text-slate-400 flex items-center justify-center">
                  <Clock className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="flex-1 text-left">
                  <p className={cn('font-medium text-sm', colors.text)}>Clear Chat History</p>
                  <p className={cn('text-xs', colors.secondary)}>Hide older messages from your view only</p>
                </div>
              </button>

              <button
                type="button"
                onClick={handleDeleteChat}
                disabled={acting}
                className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
              >
                <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-500 flex items-center justify-center">
                  <Trash2 className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="flex-1 text-left">
                  <p className="text-sm font-medium text-rose-500">Delete Conversation</p>
                  <p className={cn('text-xs', colors.secondary)}>Remove this chat from your inbox</p>
                </div>
              </button>

              {conv?.type === 'group' && (
                <button
                  type="button"
                  onClick={handleLeave}
                  disabled={acting}
                  className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
                >
                  <div className="w-10 h-10 rounded-xl bg-red-500/15 text-red-500 flex items-center justify-center">
                    <LogOut className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="flex-1 text-left">
                    <p className="text-sm font-medium text-red-500">Leave Group</p>
                    <p className={cn('text-xs', colors.secondary)}>You will no longer see messages</p>
                  </div>
                </button>
              )}

              {directPeerId && (
                <button
                  type="button"
                  onClick={handleBlockPeer}
                  disabled={acting}
                  className={cn('w-full flex items-center gap-3 p-4 rounded-xl transition-opacity hover:opacity-90', colors.card)}
                >
                  <div className="w-10 h-10 rounded-xl bg-red-500/15 text-red-500 flex items-center justify-center">
                    <Ban className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="flex-1 text-left">
                    <p className="text-sm font-medium text-red-500">
                      Block {directPeerProfile?.displayName || 'User'}
                    </p>
                    <p className={cn('text-xs', colors.secondary)}>Prevent calls, messages, and profile access</p>
                  </div>
                </button>
              )}
            </div>

            <div className="flex items-center justify-center gap-2 pt-2">
              <Settings className="w-4 h-4 text-gray-400" aria-hidden="true" />
              <p className={cn('text-xs', colors.secondary)}>Arvdoul messaging</p>
            </div>
          </>
        )}
      </main>

      <AddGroupMembersModal
        isOpen={showAddMembers}
        onClose={() => setShowAddMembers(false)}
        conversationId={conversationId}
        currentUserId={user?.uid}
        existingMemberIds={conv?.participants || []}
        onMembersAdded={(added) => {
          setConv((prev) => {
            if (!prev) return prev;
            const nextIds = Array.from(new Set([...(prev.participants || []), ...added.map((u) => u.uid)]));
            const nextDetails = Array.isArray(prev.participantDetails) ? [...prev.participantDetails] : [];
            added.forEach((u) => {
              if (!nextDetails.some((d) => (d?.id || d?.uid) === u.uid)) {
                nextDetails.push({ id: u.uid, displayName: u.displayName, username: u.username, photoURL: u.photoURL });
              }
            });
            const updated = {
              ...prev,
              participants: nextIds,
              participantCount: nextIds.length,
              participantDetails: nextDetails,
            };
            if (user?.uid) {
              patchWarmConversationMeta(user.uid, conversationId, {
                participants: nextIds,
                participantCount: nextIds.length,
              });
              window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
            }
            return updated;
          });
        }}
      />

      {directPeerId && (
        <SafetyNumberModal
          isOpen={showSafetyModal}
          onClose={() => setShowSafetyModal(false)}
          conversationId={conversationId}
          currentUserId={user?.uid}
          peerUserId={directPeerId}
          peerName={heroTitle}
          onVerifiedChange={setSafetyVerified}
        />
      )}
    </div>
  );
}
