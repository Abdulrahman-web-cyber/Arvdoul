// src/screens/ConversationSettingsScreen.jsx
//
// Full conversation management: Group Info, Add Members, Full-Bleed Theme &
// Custom Device Wallpaper Upload, Dim/Blur Controls, Pin/Mute/Archive,
// Disappearing Messages, Read Receipts, Export Transcript, Clear/Delete Chat,
// Leave Group, and Block Peer.

import { logIgnored } from '../utils/logIgnored.js';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { cn } from '../lib/utils';
import { resolveActorName } from '../services/profileReadModel.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import storageService from '../services/storageService.js';
import {
  isSupportedImageFile,
  normalizeImageFile,
  getFileExtensionForMime,
  extractUploadedUrl,
} from '../utils/imageUploadUtils.js';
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
  Download,
  Clock,
  Trash2,
  Ban,
  Check,
  ImagePlus,
  Sparkles,
  SunMedium,
  X,
} from 'lucide-react';
import ErrorState from '../design-system/ErrorState.jsx';
import ScreenHeader from '../components/Shared/ScreenHeader.jsx';
import { LazyImage } from '../components/Shared/LazyImage.jsx';
import AddGroupMembersModal from '../components/messaging/AddGroupMembersModal.jsx';
import {
  CHAT_THEMES,
  CHAT_THEME_EVENT,
  getChatThemePreset,
  getConversationThemeConfig,
  setConversationThemeId,
  setConversationCustomWallpaper,
  updateConversationWallpaperOptions,
  clearConversationCustomWallpaper,
  syncConversationThemeFromCloud,
} from '../utils/chatThemes.js';
import { asArray } from '../utils/collectionShape.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import {
  readWarmThread,
  readWarmConversations,
  patchWarmConversationMeta,
  removeWarmThread,
} from '../utils/localContentCache.js';

async function compressWallpaperFile(file) {
  if (!file || typeof document === 'undefined' || String(file.type || '').includes('gif')) {
    return file;
  }
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 1920;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const targetW = Math.max(1, Math.round((img.width || 1) * scale));
        const targetH = Math.max(1, Math.round((img.height || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const targetMime = file.type === 'image/png' && scale === 1 && file.size < 1.5 * 1024 * 1024
          ? 'image/png'
          : 'image/jpeg';
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size >= file.size * 0.98 && scale === 1) {
              resolve(file);
              return;
            }
            const ext = targetMime === 'image/png' ? 'png' : 'jpg';
            resolve(new File([blob], `wallpaper.${ext}`, { type: targetMime, lastModified: Date.now() }));
          },
          targetMime,
          0.86
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

export default function ConversationSettingsScreen() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const { user, loading: authLoading } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const { tier } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();

  const wallpaperInputRef = useRef(null);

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
  const [uploadingWallpaper, setUploadingWallpaper] = useState(false);

  const [themeConfig, setThemeConfig] = useState(() => (
    user?.uid && conversationId
      ? getConversationThemeConfig(user.uid, conversationId)
      : getConversationThemeConfig(null, conversationId)
  ));
  const [showAddMembers, setShowAddMembers] = useState(false);

  const colors = {
    bg: 'arv-page',
    card: isDark ? 'bg-arv-surface-inset border border-white/[0.08]' : 'bg-white border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-xs',
    text: isDark ? 'text-onmedia' : 'text-arv-ink',
    secondary: isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary',
    sectionLabel: isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary',
  };

  useEffect(() => {
    if (!conversationId) return undefined;
    const refresh = () => {
      setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
    };
    refresh();
    if (user?.uid) {
      void syncConversationThemeFromCloud(user.uid, conversationId);
    }
    const handleThemeEvent = (ev) => {
      if (ev?.detail?.conversationId === conversationId) {
        refresh();
      }
    };
    window.addEventListener(CHAT_THEME_EVENT, handleThemeEvent);
    return () => window.removeEventListener(CHAT_THEME_EVENT, handleThemeEvent);
  }, [user?.uid, conversationId]);

  useEffect(() => {
    if (!warmSeed) return;
    setConv((prev) => prev || warmSeed);
    setMuted(Boolean(warmSeed.muted ?? warmSeed.mutedBy?.includes(user?.uid)));
    setPinned(Boolean(warmSeed.pinned ?? warmSeed.pinnedBy?.includes(user?.uid)));
    setArchived(Boolean(warmSeed.isArchived ?? warmSeed.archivedBy?.includes(user?.uid) ?? warmSeed.category === 'archived'));
    setDisappearAfter(warmSeed.ephemeral ? Number(warmSeed.disappearAfter || 0) : 0);
    setDisableReceipts(Boolean(warmSeed.disableReadReceipts));
    setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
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
        setThemeConfig(getConversationThemeConfig(user.uid, conversationId));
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
      toast.success(pinned ? 'Conversation unpinned.' : 'Conversation pinned.');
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
    setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
    window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId, themeId: applied } }));
    const label = CHAT_THEMES.find((t) => t.id === applied)?.name || 'Adaptive Default';
    toast.success(`Chat theme set to ${label}.`);
  };

  const handleWallpaperSelect = async (e) => {
    const rawFile = e.target.files?.[0];
    e.target.value = '';
    if (!rawFile || uploadingWallpaper) return;
    if (!user?.uid) {
      toast.error('Please sign in to upload a custom wallpaper.');
      return;
    }
    if (!isSupportedImageFile(rawFile)) {
      toast.error('Please choose a JPEG, PNG, WebP, or GIF image.');
      return;
    }
    if (rawFile.size > 20 * 1024 * 1024) {
      toast.error('Image must be under 20 MB.');
      return;
    }

    setUploadingWallpaper(true);
    const previousStoragePath = themeConfig.customWallpaper?.storagePath || null;
    try {
      const normalized = normalizeImageFile(rawFile);
      const optimized = await compressWallpaperFile(normalized);
      const ext = getFileExtensionForMime(optimized.type, 'jpg');
      const safePath = `users/${user.uid}/chat_wallpapers/${conversationId}/wallpaper_${Date.now()}.${ext}`;
      const uploaded = await storageService.uploadFile(optimized, safePath, {
        userId: user.uid,
        allowedTypes: 'IMAGES',
        maxSize: 15 * 1024 * 1024,
      });
      const imageUrl = extractUploadedUrl(uploaded);
      if (!imageUrl) {
        throw new Error('Could not obtain uploaded wallpaper URL.');
      }

      setConversationCustomWallpaper(user.uid, conversationId, {
        imageUrl,
        storagePath: safePath,
        dimOpacity: themeConfig.customWallpaper?.dimOpacity ?? (isDark ? 0.38 : 0.25),
        blurPx: themeConfig.customWallpaper?.blurPx ?? 0,
        name: rawFile.name || 'Custom Wallpaper',
      });
      setThemeConfig(getConversationThemeConfig(user.uid, conversationId));
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));

      if (previousStoragePath && previousStoragePath !== safePath && previousStoragePath.startsWith(`users/${user.uid}/`)) {
        storageService.deleteFile(previousStoragePath).catch(logIgnored('src/screens/ConversationSettingsScreen.jsx:434'));
      }
      toast.success('Custom wallpaper applied.');
    } catch (err) {
      toast.error(err?.message || 'Could not upload wallpaper image.');
    } finally {
      setUploadingWallpaper(false);
    }
  };

  const handleActivateUploadedWallpaper = () => {
    if (!themeConfig.customWallpaper?.imageUrl) return;
    updateConversationWallpaperOptions(user?.uid, conversationId, { active: true });
    setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
    toast.success('Custom wallpaper activated.');
  };

  const handleDimChange = (value) => {
    const dimOpacity = Math.min(0.75, Math.max(0, Number(value) || 0));
    updateConversationWallpaperOptions(user?.uid, conversationId, { dimOpacity, active: true });
    setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
  };

  const handleBlurChange = (blurPx) => {
    updateConversationWallpaperOptions(user?.uid, conversationId, { blurPx, active: true });
    setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
  };

  const handleRemoveWallpaper = async () => {
    const oldPath = clearConversationCustomWallpaper(user?.uid, conversationId);
    setThemeConfig(getConversationThemeConfig(user?.uid, conversationId));
    window.dispatchEvent(new CustomEvent('arvdoul:conversation-updated', { detail: { conversationId } }));
    if (oldPath && user?.uid && oldPath.startsWith(`users/${user.uid}/`)) {
      storageService.deleteFile(oldPath).catch(logIgnored('src/screens/ConversationSettingsScreen.jsx:467'));
    }
    toast.success('Custom wallpaper removed.');
  };

  const handleExportChat = async () => {
    if (!user?.uid || exporting) return;
    setExporting(true);
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      const res = await getMessagingService().exportConversationText(conversationId, user.uid);
      toast.success(`Exported ${res.messageCount} messages (${res.filename}).`);
    } catch (err) {
      toast.error(err?.message || 'Could not export conversation transcript.');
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
      toast.success('Chat history cleared.');
    } catch (err) {
      toast.error(err?.message || 'Could not clear chat history.');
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
      toast.success('Conversation deleted.');
      navigate('/messages');
    } catch (err) {
      toast.error(err?.message || 'Could not delete conversation.');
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
      toast.success(`${peerLabel} blocked.`);
      navigate('/messages');
    } catch (err) {
      toast.error(err?.message || 'Could not block user.');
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
    (conv?.type === 'group' || conv?.type === 'channel') && (
      isAdmin ||
      (invitePolicy === 'everyone' && conv?.participants?.includes(user?.uid)) ||
      (invitePolicy === 'moderators' && isMod)
    )
  );
  const canManageGroupPrefs = Boolean((conv?.type !== 'group' && conv?.type !== 'channel') || isAdmin);

  const heroTitle = conv?.title || conv?.name || directPeerProfile?.displayName || directPeerProfile?.name || 'Conversation';
  const heroAvatar = conv?.photoURL || directPeerProfile?.photoURL || directPeerProfile?.avatar || null;

  const activePreset = getChatThemePreset(themeConfig.themeId);
  const previewBackdropStyle = useMemo(() => {
    if (themeConfig.hasCustomWallpaper && themeConfig.customWallpaper?.imageUrl) {
      return {
        backgroundImage: `url("${themeConfig.customWallpaper.imageUrl}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      };
    }
    const surface = isDark ? activePreset.darkSurface : activePreset.lightSurface;
    if (surface) {
      return { backgroundImage: surface };
    }
    return { backgroundColor: isDark ? 'var(--arv-canvas)' : 'var(--arv-canvas)' };
  }, [themeConfig.hasCustomWallpaper, themeConfig.customWallpaper?.imageUrl, isDark, activePreset]);

  return (
    <div data-material-tier={tier} className={cn('flex-1 min-h-0 h-full overflow-y-auto', colors.bg)}>
      {!hasTopAppBar && (
        <ScreenHeader title="Conversation Settings" onBack={() => navigate(-1)} />
      )}

      <main className="max-w-xl mx-auto px-4 py-6 space-y-5 pb-14">
        {loading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="w-6 h-6 text-arvdoul-purple animate-spin" aria-hidden="true" />
          </div>
        ) : loadError ? (
          <ErrorState title="Unable to load conversation" message={loadError} onRetry={load} />
        ) : (
          <>
            {/* Conversation Summary Hero Card */}
            <section className={cn('rounded-2xl p-5 flex flex-col items-center text-center', colors.card)}>
              {heroAvatar ? (
                <div className="w-16 h-16 mb-3 rounded-2xl p-[2px]" style={{ background: BRAND_GRADIENT }}>
                  <LazyImage
                    src={getSafeAvatarUrl(heroAvatar, heroTitle, directPeerId || conversationId)}
                    alt={heroTitle}
                    className="w-full h-full rounded-[14px] object-cover"
                  />
                </div>
              ) : (
                <div className="w-16 h-16 mb-3 rounded-2xl bg-arvdoul-purple/15 flex items-center justify-center">
                  <Users className="w-8 h-8 text-arvdoul-purple" aria-hidden="true" />
                </div>
              )}
              <h2 className={cn('font-bold text-lg leading-tight', colors.text)}>{heroTitle}</h2>
              <p className={cn('text-sm mt-1 tabular-nums', colors.secondary)}>
                {memberCount === null ? 'Member count unavailable' : `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`}
                {memberNames ? ` · ${memberNames}` : ''}
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                {directPeerId && (
                  <button
                    type="button"
                    onClick={() => navigate(`/profile/${directPeerId}`)}
                    className={cn(
                      'min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      isDark ? 'bg-white/[0.06] hover:bg-white/[0.12] text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                    )}
                  >
                    View Profile
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigate(`/messages/${conversationId}`)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-onmedia shadow-sm hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Open Conversation
                </button>
              </div>
            </section>

            {/* Group Quick Management */}
            {(conv?.type === 'group' || conv?.type === 'channel') && (
              <section className="space-y-2.5">
                <h3 className={cn('text-[11px] font-semibold uppercase tracking-wider px-1', colors.sectionLabel)}>
                  {conv?.type === 'channel' ? 'Channel Administration' : 'Group Administration'}
                </h3>
                {canInviteMembers && (
                  <button
                    type="button"
                    onClick={() => setShowAddMembers(true)}
                    className="w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-95 text-onmedia shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
                      <UserPlus className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="flex-1 text-left">
                      <p className="font-semibold text-sm">Add Members</p>
                      <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Invite friends or search anyone on Arvdoul</p>
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => navigate(`/messages/${conversationId}/info`)}
                  className={cn(
                    'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    colors.card
                  )}
                >
                  <div className="w-10 h-10 rounded-xl bg-arvdoul-purple/15 text-arvdoul-purple flex items-center justify-center shrink-0">
                    <Info className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="flex-1 text-left">
                    <p className={cn('font-medium text-sm', colors.text)}>Group Information & Permissions</p>
                    <p className={cn('text-xs', colors.secondary)}>Edit photo, roles, invite links, and moderation controls</p>
                  </div>
                </button>
              </section>
            )}

            {/* Appearance & Full-Bleed Wallpaper */}
            <section className="space-y-2.5">
              <h3 className={cn('text-[11px] font-semibold uppercase tracking-wider px-1', colors.sectionLabel)}>
                Appearance & Full-Bleed Wallpaper
              </h3>
              <div className={cn('p-4 rounded-2xl space-y-4', colors.card)}>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center shrink-0">
                      <Palette className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className={cn('font-semibold text-sm truncate', colors.text)}>Chat Theme & Custom Background</p>
                      <p className={cn('text-xs truncate', colors.secondary)}>
                        {themeConfig.hasCustomWallpaper
                          ? `Using custom photo: ${themeConfig.customWallpaper?.name || 'Uploaded image'}`
                          : `Active preset: ${activePreset.name}`}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Live Dual-Bubble Backdrop Preview */}
                <div
                  className={cn(
                    'relative h-36 w-full rounded-2xl overflow-hidden border',
                    isDark ? 'border-white/10' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)]'
                  )}
                >
                  <div
                    className="absolute inset-0 transition-all duration-300"
                    style={{
                      ...previewBackdropStyle,
                      filter: themeConfig.hasCustomWallpaper && themeConfig.blurPx > 0
                        ? `blur(${themeConfig.blurPx}px)`
                        : undefined,
                      transform: themeConfig.hasCustomWallpaper && themeConfig.blurPx > 0 ? 'scale(1.06)' : undefined,
                    }}
                  />
                  {themeConfig.hasCustomWallpaper && (
                    <div
                      className="absolute inset-0 transition-opacity duration-200"
                      style={{
                        backgroundColor: isDark
                          ? `rgba(3, 7, 27, ${themeConfig.dimOpacity})`
                          : `rgba(246, 248, 252, ${themeConfig.dimOpacity})`,
                      }}
                    />
                  )}
                  <div className="relative z-10 h-full px-3.5 py-3 flex flex-col justify-between">
                    <div className="flex items-center justify-between text-[10px] font-semibold">
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded-lg backdrop-blur',
                          isDark ? 'bg-black/35 text-arv-ink-muted' : 'bg-white/75 text-arv-ink'
                        )}
                      >
                        Full-Screen Backdrop Preview
                      </span>
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded-lg backdrop-blur',
                          isDark ? 'bg-black/35 text-arv-ink-muted' : 'bg-white/75 text-arv-ink'
                        )}
                      >
                        {isDark ? 'Dark' : 'Light'}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex justify-start">
                        <div
                          className={cn(
                            'px-3 py-1.5 rounded-2xl rounded-bl-md text-xs max-w-[75%] backdrop-blur border',
                            isDark
                              ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] text-arv-ink-muted border-white/12'
                              : 'bg-white/92 text-arv-ink border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-xs'
                          )}
                        >
                          Looks crisp across the entire chat!
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <div
                          className="px-3 py-1.5 rounded-2xl rounded-br-md text-xs text-onmedia max-w-[75%] shadow-sm"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          Matches Light & Dark modes smoothly
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Device Image Upload Controls */}
                <input
                  ref={wallpaperInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                  onChange={handleWallpaperSelect}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => wallpaperInputRef.current?.click()}
                    disabled={uploadingWallpaper}
                    className={cn(
                      'flex-1 min-w-[180px] min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple disabled:opacity-60',
                      isDark
                        ? 'bg-white/[0.06] hover:bg-white/[0.11] border-white/12 text-onmedia'
                        : 'bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink'
                    )}
                  >
                    {uploadingWallpaper ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-arvdoul-purple" aria-hidden="true" />
                        <span>Uploading Wallpaper...</span>
                      </>
                    ) : (
                      <>
                        <ImagePlus className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
                        <span>{themeConfig.customWallpaper?.imageUrl ? 'Replace Photo from Device' : 'Upload Photo from Device'}</span>
                      </>
                    )}
                  </button>

                  {themeConfig.customWallpaper?.imageUrl && !themeConfig.hasCustomWallpaper && (
                    <button
                      type="button"
                      onClick={handleActivateUploadedWallpaper}
                      className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia shadow-xs hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      Use Uploaded Photo
                    </button>
                  )}

                  {themeConfig.customWallpaper?.imageUrl && (
                    <button
                      type="button"
                      onClick={handleRemoveWallpaper}
                      className={cn(
                        'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--arv-error)]',
                        isDark
                          ? 'border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]'
                          : 'border-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)]'
                      )}
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>

                {/* Custom Wallpaper Contrast & Blur Tuning */}
                {themeConfig.hasCustomWallpaper && (
                  <div
                    className={cn(
                      'rounded-xl p-3 space-y-3 border',
                      isDark ? 'bg-white/[0.03] border-white/[0.08]' : 'bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
                    )}
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className={cn('font-medium flex items-center gap-1.5', colors.text)}>
                          <SunMedium className="w-3.5 h-3.5 text-arvdoul-purple" aria-hidden="true" />
                          Contrast Dim Overlay
                        </span>
                        <span className={cn('tabular-nums font-semibold', colors.secondary)}>
                          {Math.round((themeConfig.dimOpacity || 0) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={0.75}
                        step={0.05}
                        value={themeConfig.dimOpacity}
                        onChange={(e) => handleDimChange(e.target.value)}
                        aria-label="Wallpaper contrast dim overlay"
                        className="w-full accent-[var(--arv-brand-violet)] cursor-pointer"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn('text-xs font-medium flex items-center gap-1.5', colors.text)}>
                        <Sparkles className="w-3.5 h-3.5 text-arvdoul-purple" aria-hidden="true" />
                        Soft Focus Blur
                      </span>
                      <div className="flex items-center gap-1.5">
                        {[
                          { label: 'Sharp', val: 0 },
                          { label: 'Subtle', val: 4 },
                          { label: 'Frosted', val: 10 },
                        ].map((opt) => (
                          <button
                            key={opt.val}
                            type="button"
                            onClick={() => handleBlurChange(opt.val)}
                            className={cn(
                              'min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                              themeConfig.blurPx === opt.val
                                ? 'bg-arvdoul-purple text-onmedia'
                                : isDark
                                  ? 'bg-white/[0.07] text-arv-ink-muted hover:bg-white/[0.12]'
                                  : 'bg-white text-arv-ink border border-arv-line hover:bg-[var(--arv-surface-hover)]'
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Curated Preset Swatches */}
                <div className="space-y-2">
                  <p className={cn('text-xs font-medium', colors.secondary)}>Curated Full-Bleed Themes</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {CHAT_THEMES.map((preset) => {
                      const active = !themeConfig.hasCustomWallpaper && themeConfig.themeId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleSelectTheme(preset.id)}
                          className={cn(
                            'p-2.5 rounded-xl border text-left transition-all flex flex-col gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                            active
                              ? 'border-arvdoul-purple ring-2 ring-arvdoul-purple/25'
                              : isDark
                                ? 'border-white/10 hover:bg-white/5'
                                : 'border-arv-line hover:bg-[var(--arv-surface-hover)]'
                          )}
                        >
                          <div
                            className="h-9 w-full rounded-lg flex items-center justify-center relative overflow-hidden"
                            style={{ background: preset.previewGradient }}
                          >
                            {active && <Check className="w-4 h-4 text-onmedia drop-shadow" aria-hidden="true" />}
                          </div>
                          <span className={cn('text-[11px] font-semibold truncate block', colors.text)}>
                            {preset.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* Notifications & Inbox */}
            <section className="space-y-2.5">
              <h3 className={cn('text-[11px] font-semibold uppercase tracking-wider px-1', colors.sectionLabel)}>
                Notifications & Inbox
              </h3>
              <button
                type="button"
                onClick={togglePin}
                disabled={acting}
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-[var(--arv-info)] flex items-center justify-center shrink-0">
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
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-arvdoul-purple/15 text-arvdoul-purple flex items-center justify-center shrink-0">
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
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] flex items-center justify-center shrink-0">
                  {archived ? <ArchiveRestore className="w-5 h-5" aria-hidden="true" /> : <Archive className="w-5 h-5" aria-hidden="true" />}
                </div>
                <div className="flex-1 text-left">
                  <p className={cn('font-medium text-sm', colors.text)}>{archived ? 'Unarchive Conversation' : 'Archive Conversation'}</p>
                  <p className={cn('text-xs', colors.secondary)}>{archived ? 'Move back to your main inbox' : 'Move to the Archived folder'}</p>
                </div>
                {acting && <Loader2 className="w-4 h-4 animate-spin text-[var(--arv-warning)]" aria-hidden="true" />}
              </button>
            </section>

            {/* Privacy & Retention */}
            <section className="space-y-2.5">
              <h3 className={cn('text-[11px] font-semibold uppercase tracking-wider px-1', colors.sectionLabel)}>
                Privacy & Retention
              </h3>
              <div className={cn('p-4 rounded-2xl space-y-2.5', colors.card)}>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-[var(--arv-info)] flex items-center justify-center shrink-0">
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
                        'min-h-[44px] rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        disappearAfter === opt.value
                          ? 'bg-arvdoul-purple text-onmedia'
                          : isDark
                            ? 'bg-white/5 hover:bg-white/10 text-arv-ink-muted'
                            : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={toggleReadReceipts}
                disabled={acting || !canManageGroupPrefs}
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] flex items-center justify-center shrink-0">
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
            </section>

            {/* Data & Actions */}
            <section className="space-y-2.5">
              <h3 className={cn('text-[11px] font-semibold uppercase tracking-wider px-1', colors.sectionLabel)}>
                Data & Safety
              </h3>
              <button
                type="button"
                onClick={handleExportChat}
                disabled={exporting}
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-[var(--arv-info)] flex items-center justify-center shrink-0">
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

              <button
                type="button"
                onClick={handleClearChat}
                disabled={acting}
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_15%,transparent)] text-arv-ink-muted flex items-center justify-center shrink-0">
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
                className={cn(
                  'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--arv-error)]',
                  colors.card
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="flex-1 text-left">
                  <p className="text-sm font-medium text-[var(--arv-error)]">Delete Conversation</p>
                  <p className={cn('text-xs', colors.secondary)}>Remove this chat from your inbox</p>
                </div>
              </button>

              {(conv?.type === 'group' || conv?.type === 'channel') && (
                <button
                  type="button"
                  onClick={handleLeave}
                  disabled={acting}
                  className={cn(
                    'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--arv-error)]',
                    colors.card
                  )}
                >
                  <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] flex items-center justify-center shrink-0">
                    <LogOut className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="flex-1 text-left">
                    <p className="text-sm font-medium text-[var(--arv-error)]">Leave {conv?.type === 'channel' ? 'Channel' : 'Group'}</p>
                    <p className={cn('text-xs', colors.secondary)}>You will no longer see messages</p>
                  </div>
                </button>
              )}

              {directPeerId && (
                <button
                  type="button"
                  onClick={handleBlockPeer}
                  disabled={acting}
                  className={cn(
                    'w-full min-h-[56px] flex items-center gap-3 p-4 rounded-2xl transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--arv-error)]',
                    colors.card
                  )}
                >
                  <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] flex items-center justify-center shrink-0">
                    <Ban className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="flex-1 text-left">
                    <p className="text-sm font-medium text-[var(--arv-error)]">
                      Block {resolveActorName([directPeerProfile?.displayName, directPeerProfile?.username], directPeerProfile?.uid || directPeerProfile?.id)}
                    </p>
                    <p className={cn('text-xs', colors.secondary)}>Prevent calls, messages, and profile access</p>
                  </div>
                </button>
              )}
            </section>

            <div className="flex items-center justify-center gap-2 pt-2">
              <Settings className="w-4 h-4 text-arv-ink-muted" aria-hidden="true" />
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
    </div>
  );
}
