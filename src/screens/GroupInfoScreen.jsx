// src/screens/GroupInfoScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { useState, useEffect, useCallback, useRef } from "react";
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { getMessagingService } from '../services/messagesService';
import storageService from '../services/storageService';
import { getSocialGraphService } from '../services/socialGraphService';
import logger from '../utils/Logger.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { resolveActorName } from '../services/profileReadModel.js';
import { copyToClipboard } from '../utils/shareUtils.js';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { formatCountUnknown } from '../lib/displayValue.js';
import { toast } from 'sonner';
import {
  Plus,
  UserMinus,
  UserPlus,
  Shield,
  Edit2,
  Trash2,
  Link as LinkIcon,
  Loader2,
  CheckCircle2,
  VolumeX,
  Volume2,
  Crown,
  SlidersHorizontal,
  Camera,
  Share2,
  Megaphone,
  Copy,
} from "lucide-react";
import { LazyImage } from '../components/Shared/LazyImage';
import ScreenHeader from '../components/Shared/ScreenHeader.jsx';
import AddGroupMembersModal from '../components/messaging/AddGroupMembersModal.jsx';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import {
  isSupportedImageFile,
  normalizeImageFile,
  getFileExtensionForMime,
  extractUploadedUrl,
} from '../utils/imageUploadUtils.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

export default function GroupInfoScreen() {
  const confirm = useConfirm();
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { tier } = useAdaptiveMaterial();

  const [conversation, setConversation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [description, setDescription] = useState('');
  const [groupPhotoURL, setGroupPhotoURL] = useState(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [participants, setParticipants] = useState([]);
  const [participantDetails, setParticipantDetails] = useState({});
  const [isAdmin, setIsAdmin] = useState(false);
  const [canEditInfo, setCanEditInfo] = useState(false);
  const [canModerateMembers, setCanModerateMembers] = useState(false);
  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [inviteExpiryHours, setInviteExpiryHours] = useState(168);
  const [inviteMaxUses, setInviteMaxUses] = useState(50);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [showAddMembersModal, setShowAddMembersModal] = useState(false);
  const [canReviewJoins, setCanReviewJoins] = useState(false);
  const [joinRequests, setJoinRequests] = useState([]);
  const [respondingJoinId, setRespondingJoinId] = useState(null);
  const [activeInvites, setActiveInvites] = useState([]);
  const [revokingInviteId, setRevokingInviteId] = useState(null);
  const [actingMemberId, setActingMemberId] = useState(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [canInviteMembers, setCanInviteMembers] = useState(false);
  const photoInputRef = useRef(null);

  // Load conversation details directly from service
  const loadGroupDetails = useCallback(async () => {
    if (!conversationId) {
      setLoading(false);
      navigate('/messages', { replace: true });
      return;
    }
    if (!authInitialized) return;
    if (!user?.uid) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const svc = getMessagingService();
      const res = await raceWithTimeout(
        svc.getConversation(conversationId, { cacheFirst: false, refreshParticipants: true }),
        10000,
        { timeoutError: 'Loading group details timed out.' }
      );
      if (res?.success && res.conversation) {
        const conv = res.conversation;
        setConversation(conv);
        setGroupName(conv.name || conv.title || 'Group');
        setDescription(conv.description || '');
        setGroupPhotoURL(conv.photoURL || null);
        const pList = Array.isArray(conv.participants) ? conv.participants : [];
        setParticipants(pList);

        const userRole = conv.roles?.[user.uid] || null;
        const isUserAdmin = Boolean(
          conv.admins?.includes(user.uid) ||
          conv.ownerId === user.uid ||
          conv.createdBy === user.uid ||
          conv.owner === user.uid ||
          userRole === 'owner' ||
          userRole === 'admin'
        );
        const isUserMod = Boolean(
          isUserAdmin ||
          conv.moderators?.includes(user.uid) ||
          userRole === 'moderator'
        );
        const invitePolicy = conv.settings?.whoCanInvite === 'all' ? 'everyone' : (conv.settings?.whoCanInvite || 'moderators');
        const editInfoPolicy = conv.settings?.whoCanEditInfo === 'all' ? 'everyone' : (conv.settings?.whoCanEditInfo || 'admins');
        const modPolicy = conv.settings?.whoCanModerate || 'moderators';

        const userCanInvite = Boolean(
          isUserAdmin ||
          (invitePolicy === 'everyone' && pList.includes(user.uid)) ||
          (invitePolicy === 'moderators' && isUserMod)
        );
        const userCanEditInfo = Boolean(
          isUserAdmin ||
          (editInfoPolicy === 'everyone' && pList.includes(user.uid)) ||
          (editInfoPolicy === 'moderators' && isUserMod)
        );
        const userCanModerate = Boolean(
          isUserAdmin || (modPolicy === 'moderators' && isUserMod)
        );

        setIsAdmin(isUserAdmin);
        setCanReviewJoins(isUserMod);
        setCanInviteMembers(userCanInvite);
        setCanEditInfo(userCanEditInfo);
        setCanModerateMembers(userCanModerate);
        const pending = conv.joinRequests && typeof conv.joinRequests === 'object'
          ? Object.values(conv.joinRequests).filter((r) => r && (r.status || 'pending') === 'pending')
          : [];
        // Resolve requester names in one batched read; a requester is not a
        // participant, so their profile is not in `participantDetails`.
        if (pending.length > 0) {
          try {
            const profiles = await getSocialGraphService().hydrateProfiles(pending.map((r) => r.userId));
            const byId = new Map((profiles || []).map((p) => [p.id || p.uid, p]));
            pending.forEach((r) => {
              const p = byId.get(r.userId);
              r.displayName = p?.displayName || p?.username || null;
            });
          } catch (err) {
            logger.warn('GroupInfoScreen: join request profile hydration failed', { error: err?.message });
          }
        }
        setJoinRequests(pending);

        // Build details map from participantDetails (array or object map) or fetch
        const detailsMap = {};
        if (Array.isArray(conv.participantDetails)) {
          conv.participantDetails.forEach((p) => {
            if (p) {
              const pid = p.id || p.uid;
              if (pid) detailsMap[pid] = p;
            }
          });
        } else if (conv.participantDetails && typeof conv.participantDetails === 'object') {
          Object.entries(conv.participantDetails).forEach(([pid, p]) => {
            if (p && typeof p === 'object') {
              detailsMap[pid] = { id: pid, ...p };
            }
          });
        }

        // Batch-hydrate any missing participant profiles via socialGraphService
        const missingIds = pList.filter((id) => !detailsMap[id]);
        if (missingIds.length > 0) {
          const profiles = await getSocialGraphService().hydrateProfiles(missingIds).catch(() => []);
          (Array.isArray(profiles) ? profiles : []).forEach((prof) => {
            const pid = prof?.id || prof?.uid;
            if (pid) detailsMap[pid] = prof;
          });
        }
        setParticipantDetails(detailsMap);
        // Firestore rules gate `group_invites` list reads to group admins only.
        if (isUserAdmin && typeof svc.listInviteLinks === 'function') {
          svc.listInviteLinks(conversationId, user.uid)
            .then((invRes) => {
              const items = (invRes?.invites || []).filter((inv) => inv && !inv.revoked);
              setActiveInvites(items);
            })
            .catch((err) => __log.warn('[GroupInfo] invite links load failed:', err?.message));
        } else {
          setActiveInvites([]);
        }
      } else {
        toast.error('Group conversation not found');
        navigate('/messages');
      }
    } catch (err) {
      __log.error('Failed to load group details:', err);
      toast.error(err?.message || 'Failed to load group details');
    } finally {
      setLoading(false);
    }
  }, [conversationId, user?.uid, authInitialized, navigate]);

  const handleRespondJoinRequest = useCallback(async (requesterId, decision) => {
    if (!conversationId || !requesterId) return;
    setRespondingJoinId(requesterId);
    try {
      const svc = getMessagingService();
      await svc.respondGroupJoinRequest(conversationId, requesterId, decision);
      setJoinRequests((prev) => prev.filter((r) => r.userId !== requesterId));
      toast.success(decision === 'approve' ? 'Request approved' : 'Request declined');
    } catch (err) {
      toast.error(err?.message || 'Could not review the request');
    } finally {
      setRespondingJoinId(null);
    }
  }, [conversationId]);

  useEffect(() => {
    loadGroupDetails();
  }, [loadGroupDetails]);

  // Handle group photo upload (respecting whoCanEditInfo)
  const handleGroupPhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!canEditInfo) {
      toast.error('You do not have permission to change the group photo');
      return;
    }
    if (!isSupportedImageFile(file)) {
      toast.error('Please choose a supported image file');
      return;
    }
    const normalized = normalizeImageFile(file);
    const ext = getFileExtensionForMime(normalized.type, 'jpg');
    setUploadingPhoto(true);
    try {
      if (!user?.uid) throw new Error('You must be signed in to upload');
      const result = await storageService.uploadFile(
        normalized,
        `group-photos/${user.uid}/photo_${Date.now()}.${ext}`,
        { userId: user.uid, allowedTypes: 'IMAGES', maxSize: 10 * 1024 * 1024 }
      );
      const url = extractUploadedUrl(result);
      if (!url) throw new Error('Upload did not return a URL');
      setGroupPhotoURL(url);
      await getMessagingService().updateGroupInfo(conversationId, { photoURL: url }, user.uid);
      setConversation((prev) => (prev ? { ...prev, photoURL: url } : prev));
      toast.success('Group photo updated');
    } catch (err) {
      toast.error(err?.message || 'Could not update group photo');
    } finally {
      setUploadingPhoto(false);
    }
  };

  // Handle saving group info changes (respects whoCanEditInfo)
  const handleUpdateGroupInfo = async () => {
    if (!canEditInfo) {
      toast.error('You do not have permission to update group information');
      return;
    }
    if (!groupName.trim()) {
      toast.error('Group name cannot be empty');
      return;
    }
    try {
      setSaving(true);
      const svc = getMessagingService();
      const payload = {
        name: groupName.trim(),
        description: description.trim(),
      };
      if (typeof groupPhotoURL === 'string') {
        payload.photoURL = groupPhotoURL;
      }
      await svc.updateGroupInfo(conversationId, payload, user.uid);
      toast.success('Group information updated');
      setIsEditingInfo(false);
      setConversation((prev) => ({
        ...prev,
        name: payload.name,
        description: payload.description,
        photoURL: payload.photoURL ?? prev?.photoURL ?? null,
      }));
    } catch (error) {
      toast.error(error?.message || 'Failed to update group information');
    } finally {
      setSaving(false);
    }
  };

  // Generate an invite link with configured expiry and usage cap
  const handleCreateInviteLink = async () => {
    if (!canInviteMembers) {
      toast.error('You do not have permission to create invite links');
      return;
    }
    setCreatingInvite(true);
    try {
      const svc = getMessagingService();
      const res = await svc.createInviteLink(conversationId, user.uid, {
        expiresInHours: inviteExpiryHours,
        maxUses: inviteMaxUses,
      });
      if (res?.link) {
        setInviteLink(res.link);
        if (isAdmin && typeof svc.listInviteLinks === 'function') {
          svc.listInviteLinks(conversationId, user.uid)
            .then((invRes) => setActiveInvites((invRes?.invites || []).filter((inv) => inv && !inv.revoked)))
            .catch((err) => __log.warn('[GroupInfo] invite links refresh failed:', err?.message));
        }
        try {
          await copyToClipboard(res.link);
          toast.success('Invite link copied to clipboard!');
        } catch (copyError) {
          __log.warn('[GroupInfo] invite link copy failed:', copyError?.message);
          toast.info('Invite link created — copy it below.');
        }
      }
    } catch (error) {
      toast.error(error?.message || 'Failed to create invite link');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleShareInviteLink = async (linkToShare) => {
    const target = linkToShare || inviteLink;
    if (!target) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Join ${groupName || 'our Arvdoul group'}`,
          text: `You're invited to join "${groupName || 'Group'}" on Arvdoul.`,
          url: target,
        });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    try {
      await copyToClipboard(target);
      toast.success('Invite link copied to clipboard');
    } catch (copyError) {
      __log.warn('[GroupInfo] invite link copy failed:', copyError?.message);
      toast.error('Could not copy the invite link.');
    }
  };

  const handleRevokeInvite = async (inviteId) => {
    if (!isAdmin || !inviteId) return;
    setRevokingInviteId(inviteId);
    try {
      await getMessagingService().revokeInviteLink(inviteId, user.uid);
      setActiveInvites((prev) => prev.filter((inv) => inv.id !== inviteId));
      toast.success('Invite link revoked');
    } catch (error) {
      toast.error(error?.message || 'Could not revoke invite link');
    } finally {
      setRevokingInviteId(null);
    }
  };

  const handleSetRole = async (pid, role) => {
    if (!isAdmin || !pid) return;
    setActingMemberId(pid);
    try {
      await getMessagingService().setUserRole(conversationId, pid, role, user.uid);
      toast.success(`Role updated to ${role}`);
      await loadGroupDetails();
    } catch (error) {
      toast.error(error?.message || 'Failed to update member role');
    } finally {
      setActingMemberId(null);
    }
  };

  const handleToggleMuteMember = async (pid, currentlyMuted) => {
    if (!canReviewJoins || !pid) return;
    setActingMemberId(pid);
    try {
      const svc = getMessagingService();
      if (currentlyMuted) await svc.unmuteMember(conversationId, pid, user.uid);
      else await svc.muteMember(conversationId, pid, user.uid);
      toast.success(currentlyMuted ? 'Member unmuted' : 'Member muted in group');
      await loadGroupDetails();
    } catch (error) {
      toast.error(error?.message || 'Failed to update mute status');
    } finally {
      setActingMemberId(null);
    }
  };

  const handleTransferOwnership = async (pid, memberName) => {
    if (!isAdmin || !pid) return;
    const ok = await confirm({
      title: 'Transfer group admin?',
      description: `${memberName} will become group admin and your role will change to member.`,
      confirmText: 'Transfer',
      tone: 'danger',
    });
    if (!ok) return;
    setActingMemberId(pid);
    try {
      await getMessagingService().transferAdmin(conversationId, pid, user.uid);
      toast.success('Admin role transferred');
      await loadGroupDetails();
    } catch (error) {
      toast.error(error?.message || 'Could not transfer admin role');
    } finally {
      setActingMemberId(null);
    }
  };

  const handleUpdateGroupPermission = async (patch) => {
    if (!isAdmin || savingSettings) return;
    setSavingSettings(true);
    try {
      const normalizedPatch = { ...patch };
      for (const key of ['whoCanSend', 'whoCanInvite', 'whoCanEditInfo', 'whoCanPin']) {
        if (normalizedPatch[key] === 'all') normalizedPatch[key] = 'everyone';
      }
      await getMessagingService().updateGroupSettings(conversationId, { settings: normalizedPatch });
      setConversation((prev) => ({
        ...prev,
        settings: { ...(prev?.settings || {}), ...normalizedPatch },
      }));
      if (normalizedPatch.whoCanInvite) {
        const nextPolicy = normalizedPatch.whoCanInvite;
        setCanInviteMembers(Boolean(
          isAdmin ||
          nextPolicy === 'everyone' ||
          (nextPolicy === 'moderators' && canReviewJoins)
        ));
      }
      if (normalizedPatch.whoCanEditInfo) {
        const nextEdit = normalizedPatch.whoCanEditInfo;
        setCanEditInfo(Boolean(
          isAdmin ||
          nextEdit === 'everyone' ||
          (nextEdit === 'moderators' && canReviewJoins)
        ));
      }
      if (normalizedPatch.whoCanModerate) {
        setCanModerateMembers(Boolean(
          isAdmin || (normalizedPatch.whoCanModerate === 'moderators' && canReviewJoins)
        ));
      }
      toast.success('Group permission updated');
    } catch (error) {
      toast.error(error?.message || 'Could not update group permission');
    } finally {
      setSavingSettings(false);
    }
  };

  // Remove participant from group
  const handleRemoveParticipant = async (participantId) => {
    if (!isAdmin) {
      toast.error('Only admins can remove members');
      return;
    }
    if (participantId === user.uid) {
      handleLeaveGroup();
      return;
    }
    const memberName = resolveActorName([participantDetails[participantId]?.displayName], participantId);
    const ok = await confirm({ title: 'Remove member?', description: `${memberName} will be removed from this group.`, confirmText: 'Remove', tone: 'danger' });
    if (!ok) return;

    try {
      setSaving(true);
      const svc = getMessagingService();
      await svc.removeParticipants(conversationId, [participantId], user.uid);
      toast.success('Member removed');
      setParticipants((prev) => prev.filter((id) => id !== participantId));
    } catch (error) {
      toast.error(error?.message || 'Failed to remove member');
    } finally {
      setSaving(false);
    }
  };

  // Leave group
  const handleLeaveGroup = async () => {
    const ok = await confirm({ title: 'Leave group?', description: 'You will no longer receive its messages.', confirmText: 'Leave', tone: 'danger' });
    if (!ok) return;
    try {
      setSaving(true);
      const svc = getMessagingService();
      await svc.leaveGroup(conversationId, user.uid);
      toast.success('You have left the group');
      navigate('/messages');
    } catch (error) {
      toast.error(error?.message || 'Failed to leave group');
      setSaving(false);
    }
  };

  const handleMembersAdded = useCallback((addedUsers) => {
    if (!Array.isArray(addedUsers) || addedUsers.length === 0) return;
    setParticipants((prev) => {
      const next = new Set(prev);
      addedUsers.forEach((u) => {
        const pid = u.uid || u.id;
        if (pid) next.add(pid);
      });
      return Array.from(next);
    });
    setParticipantDetails((prev) => {
      const next = { ...prev };
      addedUsers.forEach((u) => {
        const pid = u.uid || u.id;
        if (pid) next[pid] = u;
      });
      return next;
    });
  }, []);

  if (loading) {
    return (
      <div className={cn(
        'flex-1 min-h-0 h-full flex items-center justify-center p-4',
        'bg-arv-canvas text-arv-ink'
      )}>
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 text-[var(--arv-brand-violet)] animate-spin" aria-hidden="true" />
          <p className="text-xs font-semibold opacity-60">Loading group details...</p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-material-tier={tier}
      className={cn(
        'flex-1 min-h-0 h-full overflow-y-auto flex flex-col font-sans transition-colors duration-200 pb-12',
        'bg-arv-canvas text-arv-ink'
      )}
    >
      {!hasTopAppBar && (
        <ScreenHeader
          title="Group Info"
          subtitle={`${participants.length} member${participants.length === 1 ? '' : 's'}`}
          onBack={() => navigate(`/messages/${conversationId}`)}
          backLabel="Back to chat"
          actions={
            canEditInfo && !isEditingInfo ? (
              <button
                type="button"
                onClick={() => setIsEditingInfo(true)}
                className="min-h-[44px] flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] transition-colors"
              >
                <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Edit</span>
              </button>
            ) : null
          }
        />
      )}

      <main className="max-w-2xl w-full mx-auto px-4 py-6 space-y-6">
        {/* Group Hero Card */}
        <div className={cn(
          'p-6 rounded-2xl border text-center transition-all shadow-sm',
          isDark ? 'bg-arv-surface-inset border-white/[0.08]' : 'bg-white border-arv-line'
        )}>
          {/* Group Avatar + Photo Upload */}
          <div className="relative inline-block mb-4">
            <div className="w-24 h-24 rounded-full p-[2px]" style={{ background: BRAND_GRADIENT }}>
              {groupPhotoURL || conversation?.photoURL ? (
                <LazyImage
                  src={groupPhotoURL || conversation.photoURL}
                  alt={groupName}
                  priority
                  className={cn(
                    'w-full h-full rounded-full object-cover border-2',
                    isDark ? 'border-[var(--arv-surface-inset)]' : 'border-white'
                  )}
                />
              ) : (
                <div className={cn(
                  'w-full h-full rounded-full flex items-center justify-center text-3xl font-black text-onmedia bg-arvdoul-gradient border-2',
                  isDark ? 'border-[var(--arv-surface-inset)]' : 'border-white'
                )}>
                  {(groupName?.[0] || 'G').toUpperCase()}
                </div>
              )}
            </div>

            {canEditInfo && (
              <>
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleGroupPhotoSelect}
                  aria-label="Upload group photo"
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() => photoInputRef.current?.click()}
                  aria-label="Change group photo"
                  title="Change group photo"
                  style={{ background: BRAND_GRADIENT }}
                  className="absolute -bottom-1 -right-1 w-9 h-9 rounded-full text-onmedia flex items-center justify-center shadow-md ring-2 ring-white dark:ring-[var(--arv-surface-inset)] hover:brightness-110 transition-all disabled:opacity-60"
                >
                  {uploadingPhoto ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Camera className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </>
            )}
          </div>

          {/* Edit form vs View info */}
          {isEditingInfo ? (
            <div className="space-y-4 max-w-md mx-auto text-left">
              <div>
                <label className="text-xs font-semibold opacity-70 mb-1.5 block">Group Name</label>
                <input aria-label="Group Name"
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="Enter group name"
                  maxLength={60}
                  className={cn(
                    'w-full px-4 py-2.5 rounded-xl text-sm font-semibold outline-none border transition-colors',
                    isDark
                      ? 'bg-white/5 border-white/10 text-onmedia focus:border-[var(--arv-brand-violet)]'
                      : 'bg-arv-surface-inset border-arv-line text-arv-ink focus:border-[var(--arv-brand-violet)]'
                  )}
                />
              </div>

              <div>
                <label className="text-xs font-semibold opacity-70 mb-1.5 block">Description</label>
                <textarea aria-label="Description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What is this group about?"
                  rows={3}
                  maxLength={250}
                  className={cn(
                    'w-full px-4 py-2.5 rounded-xl text-sm outline-none border transition-colors resize-none',
                    isDark
                      ? 'bg-white/5 border-white/10 text-onmedia focus:border-[var(--arv-brand-violet)]'
                      : 'bg-arv-surface-inset border-arv-line text-arv-ink focus:border-[var(--arv-brand-violet)]'
                  )}
                />
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsEditingInfo(false)}
                  disabled={saving}
                  className={cn(
                    'flex-1 py-2.5 rounded-xl text-xs font-semibold transition-colors',
                    isDark ? 'bg-white/10 hover:bg-white/15 text-arv-ink-muted' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                  )}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleUpdateGroupInfo}
                  disabled={saving}
                  className="flex-1 py-2.5 rounded-xl text-xs font-semibold bg-arvdoul-gradient text-onmedia hover:brightness-105 shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span>Save Changes</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <h2 className="text-xl font-bold tracking-tight">
                {groupName}
              </h2>
              {description ? (
                <p className={cn(
                  'text-xs max-w-md mx-auto leading-relaxed',
                  isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
                )}>
                  {description}
                </p>
              ) : (
                <p className="text-xs opacity-50 italic">No description set.</p>
              )}
              {hasTopAppBar && canEditInfo && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setIsEditingInfo(true)}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl text-xs font-semibold bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] transition-colors"
                  >
                    <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Edit Group Info</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Join requests (moderators and admins review pending members) */}
        {canReviewJoins && joinRequests.length > 0 && (
          <div className={cn(
            'p-4 rounded-2xl border space-y-3',
            isDark ? 'bg-arv-surface-inset border-white/[0.08]' : 'bg-white border-arv-line'
          )}>
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <span className="text-xs font-bold uppercase tracking-wider">
                Join requests ({joinRequests.length})
              </span>
            </div>
            <ul className="space-y-2">
              {joinRequests.map((req) => (
                <li key={req.userId} className="flex items-center justify-between gap-2">
                  <span className={cn('text-sm truncate', isDark ? 'text-arv-ink-muted' : 'text-arv-ink')}>
                    {resolveActorName([req.displayName, req.username], req.userId)}
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleRespondJoinRequest(req.userId, 'approve')}
                      disabled={respondingJoinId === req.userId}
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-[var(--arv-success)] hover:bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] disabled:opacity-50"
                    >
                      {respondingJoinId === req.userId ? 'Working…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRespondJoinRequest(req.userId, 'reject')}
                      disabled={respondingJoinId === req.userId}
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] disabled:opacity-50"
                    >
                      Decline
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Quick Actions (Invite link & Share) */}
        {canInviteMembers && (
          <div className={cn(
            'p-4 rounded-2xl border space-y-3',
            isDark ? 'bg-arv-surface-inset border-white/[0.08]' : 'bg-white border-arv-line'
          )}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                <span className="text-xs font-bold uppercase tracking-wider">Group Invite Link</span>
              </div>
              <button
                type="button"
                onClick={handleCreateInviteLink}
                disabled={creatingInvite}
                className="min-h-[40px] px-3 rounded-xl text-xs font-semibold bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] flex items-center gap-1.5 transition-colors"
              >
                {creatingInvite ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : null}
                <span>{inviteLink ? 'Regenerate link' : 'Generate link'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-semibold opacity-70 block mb-1">Link expires in</label>
                <select
                  aria-label="Invite link expiration"
                  value={inviteExpiryHours}
                  onChange={(e) => setInviteExpiryHours(Number(e.target.value))}
                  className={cn(
                    'w-full px-3 py-2 rounded-xl text-xs font-semibold border outline-none',
                    isDark ? 'bg-white/5 border-white/10 text-onmedia' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink'
                  )}
                >
                  <option value={24}>24 hours</option>
                  <option value={168}>7 days</option>
                  <option value={720}>30 days</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold opacity-70 block mb-1">Maximum uses</label>
                <select
                  aria-label="Invite link maximum uses"
                  value={inviteMaxUses === null ? 'unlimited' : String(inviteMaxUses)}
                  onChange={(e) => setInviteMaxUses(e.target.value === 'unlimited' ? null : Number(e.target.value))}
                  className={cn(
                    'w-full px-3 py-2 rounded-xl text-xs font-semibold border outline-none',
                    isDark ? 'bg-white/5 border-white/10 text-onmedia' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink'
                  )}
                >
                  <option value="10">10 joins</option>
                  <option value="50">50 joins</option>
                  <option value="250">250 joins</option>
                  <option value="unlimited">Unlimited</option>
                </select>
              </div>
            </div>

            {inviteLink && (
              <div className={cn(
                'flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs',
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)]'
              )}>
                <span className="font-mono text-[11px] truncate flex-1 opacity-90">{inviteLink}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await copyToClipboard(inviteLink);
                        toast.success('Invite link copied!');
                      } catch (copyError) {
                        __log.warn('[GroupInfo] invite link copy failed:', copyError?.message);
                        toast.error('Could not copy the invite link.');
                      }
                    }}
                    className="min-h-[38px] px-3 rounded-lg bg-[var(--arv-brand-violet)] text-onmedia font-bold text-xs hover:bg-[var(--arv-surface-selected)] transition-colors inline-flex items-center gap-1"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShareInviteLink(inviteLink)}
                    aria-label="Share invite link"
                    className={cn(
                      'min-h-[38px] px-3 rounded-lg font-bold text-xs transition-colors inline-flex items-center gap-1',
                      isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-white border border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                    )}
                  >
                    <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Share</span>
                  </button>
                </div>
              </div>
            )}

            {activeInvites.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="text-[11px] font-semibold opacity-70">Active invite links ({activeInvites.length})</p>
                {activeInvites.map((inv) => {
                  const fullInviteUrl = `${window.location.origin}/join-group?invite=${inv.id}`;
                  return (
                    <div
                      key={inv.id}
                      className={cn(
                        'flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs',
                        isDark ? 'bg-white/5 border-white/10' : 'bg-arv-canvas-elevated border-arv-line'
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-[11px] truncate opacity-85">…/join-group?invite={inv.id}</p>
                        <p className="text-[10px] opacity-60 tabular-nums">
                          Uses: {formatCountUnknown(inv.uses)}{inv.maxUses ? ` / ${inv.maxUses}` : ' (unlimited)'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleShareInviteLink(fullInviteUrl)}
                        className="min-h-[36px] px-2.5 rounded-lg text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] font-semibold text-xs shrink-0"
                      >
                        Share
                      </button>
                      <button
                        type="button"
                        disabled={revokingInviteId === inv.id}
                        onClick={() => handleRevokeInvite(inv.id)}
                        className="min-h-[36px] px-2.5 rounded-lg text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] font-semibold text-xs shrink-0 disabled:opacity-50"
                      >
                        {revokingInviteId === inv.id ? 'Revoking…' : 'Revoke'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Group Permissions */}
        {isAdmin && (
          <div className={cn(
            'p-4 rounded-2xl border space-y-3',
            isDark ? 'bg-arv-surface-inset border-white/[0.08]' : 'bg-white border-arv-line'
          )}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                <span className="text-xs font-bold uppercase tracking-wider">Group Permissions</span>
              </div>
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => {
                  const isAnnouncement = (conversation?.settings?.whoCanSend || 'everyone') === 'admins';
                  handleUpdateGroupPermission({ whoCanSend: isAnnouncement ? 'everyone' : 'admins' });
                }}
                className={cn(
                  'min-h-[34px] px-3 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1.5 border transition-colors',
                  (conversation?.settings?.whoCanSend || 'everyone') === 'admins'
                    ? 'bg-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] text-[var(--arv-brand-violet)]'
                    : isDark
                      ? 'bg-white/5 border-white/10 text-arv-ink-muted hover:bg-white/10'
                      : 'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-pressed)]'
                )}
              >
                <Megaphone className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{(conversation?.settings?.whoCanSend || 'everyone') === 'admins' ? 'Broadcast On' : 'Broadcast Mode'}</span>
              </button>
            </div>
            <div className="space-y-3">
              {[
                { key: 'whoCanSend', label: 'Who can send messages', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'everyone' },
                { key: 'whoCanInvite', label: 'Who can invite members', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'moderators' },
                { key: 'whoCanEditInfo', label: 'Who can edit group name, photo & info', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'admins' },
                { key: 'whoCanPin', label: 'Who can pin messages', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'moderators' },
                { key: 'whoCanModerate', label: 'Who can mute or approve members', options: [{ v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'moderators' },
              ].map((perm) => {
                const rawVal = conversation?.settings?.[perm.key] || perm.fallback;
                const currentVal = rawVal === 'all' ? 'everyone' : rawVal;
                return (
                  <div key={perm.key} className="space-y-1.5">
                    <p className="text-xs font-semibold opacity-80">{perm.label}</p>
                    <div className={cn('grid gap-1.5', perm.options.length === 2 ? 'grid-cols-2' : 'grid-cols-3')}>
                      {perm.options.map((opt) => (
                        <button
                          key={opt.v}
                          type="button"
                          disabled={savingSettings}
                          onClick={() => handleUpdateGroupPermission({ [perm.key]: opt.v })}
                          className={cn(
                            'min-h-[38px] rounded-xl text-[11px] font-semibold transition-colors px-2',
                            currentVal === opt.v
                              ? 'bg-[var(--arv-brand-violet)] text-onmedia'
                              : isDark
                                ? 'bg-white/5 hover:bg-white/10 text-arv-ink-muted'
                                : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                          )}
                        >
                          {opt.l}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}

              <label className="flex items-center justify-between pt-1 cursor-pointer">
                <div>
                  <p className="text-xs font-semibold">Require admin approval to join</p>
                  <p className="text-[11px] opacity-60">New join requests wait for an admin or moderator</p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(conversation?.settings?.approvalRequired)}
                  disabled={savingSettings}
                  onChange={(e) => handleUpdateGroupPermission({ approvalRequired: e.target.checked })}
                  className="w-4 h-4 accent-[var(--arv-brand-violet)]"
                />
              </label>
            </div>
          </div>
        )}

        {/* Group Members Section */}
        <div className={cn(
          'p-5 rounded-2xl border space-y-4',
          isDark ? 'bg-arv-surface-inset border-white/[0.08]' : 'bg-white border-arv-line'
        )}>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold text-sm tracking-tight">
                Members
              </h3>
              <p className={cn(
                'text-xs tabular-nums',
                isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
              )}>
                {participants.length} member{participants.length === 1 ? '' : 's'} in this conversation
              </p>
            </div>

            {canInviteMembers && (
              <button
                type="button"
                onClick={() => setShowAddMembersModal(true)}
                className="min-h-[44px] flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold bg-arvdoul-gradient text-onmedia hover:brightness-105 shadow-sm transition-all"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add Members</span>
              </button>
            )}
          </div>

          <AddGroupMembersModal
            isOpen={showAddMembersModal}
            onClose={() => setShowAddMembersModal(false)}
            conversationId={conversationId}
            currentUserId={user?.uid}
            existingMemberIds={participants}
            onMembersAdded={handleMembersAdded}
          />

          {/* Members list */}
          <div className="space-y-2">
            {participants.map((pid) => {
              const info = participantDetails[pid] || {};
              const memberRole = conversation?.roles?.[pid] || null;
              const isParticipantAdmin = Boolean(
                conversation?.admins?.includes(pid) ||
                conversation?.ownerId === pid ||
                conversation?.createdBy === pid ||
                conversation?.owner === pid ||
                memberRole === 'owner' ||
                memberRole === 'admin'
              );
              const isParticipantMod = Boolean(
                !isParticipantAdmin && (conversation?.moderators?.includes(pid) || memberRole === 'moderator')
              );
              const isSilenced = Boolean(
                conversation?.mutedMembers?.includes(pid) ||
                conversation?.silencedBy?.includes(pid)
              );
              const isCurrentUser = pid === user?.uid;
              const name = resolveActorName(
                [info.displayName, info.name, isCurrentUser ? user?.displayName : null],
                pid
              );
              const avatar = getSafeAvatarUrl(info.photoURL || info.avatar, name, pid);

              return (
                <div
                  key={pid}
                  className={cn(
                    'flex items-center justify-between gap-2 p-3 rounded-xl border transition-colors',
                    isDark ? 'bg-white/5 border-white/5 hover:bg-white/[0.08]' : 'bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_70%,transparent)]'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative shrink-0">
                      <LazyImage
                        src={avatar}
                        alt={name}
                        className="w-10 h-10 rounded-full object-cover border border-white/10"
                      />
                      {isParticipantAdmin && (
                        <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-[var(--arv-brand-violet)] text-onmedia flex items-center justify-center shadow-sm" aria-label="Group admin">
                          <Shield className="w-2.5 h-2.5" aria-hidden="true" />
                        </span>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold truncate">
                          {name}
                        </span>
                        {isCurrentUser && (
                          <span className="text-[10px] opacity-60 font-medium">(You)</span>
                        )}
                        {info.isVerified && (
                          <CheckCircle2 className="w-3 h-3 text-[var(--arv-info)] shrink-0" />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-arv-ink-muted">
                        {isParticipantAdmin ? (
                          <span className="text-[var(--arv-brand-violet)] font-semibold flex items-center gap-1">
                            <Shield className="w-3 h-3" /> Admin
                          </span>
                        ) : isParticipantMod ? (
                          <span className="text-[var(--arv-info)] font-semibold">Moderator</span>
                        ) : (
                          <span>Member</span>
                        )}
                        {isSilenced && (
                          <>
                            <span>·</span>
                            <span className="text-[var(--arv-warning)]">Muted</span>
                          </>
                        )}
                        {info.username && (
                          <>
                            <span>·</span>
                            <span className="truncate">@{info.username}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Admin/Mod actions on member */}
                  {canReviewJoins && !isCurrentUser && (
                    <div className="flex items-center gap-1 shrink-0">
                      {isAdmin && !isParticipantAdmin && (
                        <button
                          type="button"
                          disabled={actingMemberId === pid}
                          onClick={() => handleSetRole(pid, isParticipantMod ? 'member' : 'moderator')}
                          aria-label={isParticipantMod ? `Demote ${name}` : `Make ${name} moderator`}
                          title={isParticipantMod ? 'Demote to member' : 'Make moderator'}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-[var(--arv-info)] hover:bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] transition-colors"
                        >
                          <Shield className="w-4 h-4" />
                        </button>
                      )}
                      {isAdmin && !isParticipantAdmin && (
                        <button
                          type="button"
                          disabled={actingMemberId === pid}
                          onClick={() => handleTransferOwnership(pid, name)}
                          aria-label={`Make ${name} admin`}
                          title="Transfer admin role"
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-[var(--arv-warning)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] transition-colors"
                        >
                          <Crown className="w-4 h-4" />
                        </button>
                      )}
                      {canModerateMembers && !isParticipantAdmin && (
                        <button
                          type="button"
                          disabled={actingMemberId === pid}
                          onClick={() => handleToggleMuteMember(pid, isSilenced)}
                          aria-label={isSilenced ? `Unmute ${name}` : `Mute ${name}`}
                          title={isSilenced ? 'Unmute in group' : 'Mute in group'}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:bg-white/10 transition-colors"
                        >
                          {isSilenced ? <Volume2 className="w-4 h-4 text-[var(--arv-success)]" /> : <VolumeX className="w-4 h-4" />}
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => handleRemoveParticipant(pid)}
                          disabled={saving}
                          aria-label={`Remove ${name}`}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] hover:text-[var(--arv-error)] transition-colors"
                          title="Remove member"
                        >
                          <UserMinus className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Danger zone: Leave group */}
        <div className="pt-2">
          <button
            type="button"
            onClick={handleLeaveGroup}
            disabled={saving}
            className={cn(
              'w-full p-4 rounded-2xl border text-center font-bold text-xs text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors flex items-center justify-center gap-2',
              isDark ? 'border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]' : 'border-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]/50'
            )}
          >
            <Trash2 className="w-4 h-4" />
            <span>Leave Group</span>
          </button>
        </div>
      </main>
    </div>
  );
}