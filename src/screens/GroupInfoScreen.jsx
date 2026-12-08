// src/screens/GroupInfoScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { useState, useEffect, useCallback } from "react";
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { getMessagingService } from '../services/messagesService';
import userService from '../services/userService';
import { getSocialGraphService } from '../services/socialGraphService';
import logger from '../utils/Logger.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { resolveActorName } from '../services/profileReadModel.js';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { toast } from 'sonner';
import { ArrowLeft, Plus, UserMinus, UserPlus, Shield, Edit2, Trash2, Link as LinkIcon, Loader2, CheckCircle2, Search, X, VolumeX, Volume2, Crown, SlidersHorizontal } from "lucide-react";
import { LazyImage } from '../components/Shared/LazyImage';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';

export default function GroupInfoScreen() {
  const confirm = useConfirm();
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();

  const [conversation, setConversation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [description, setDescription] = useState('');
  const [participants, setParticipants] = useState([]);
  const [participantDetails, setParticipantDetails] = useState({});
  const [isAdmin, setIsAdmin] = useState(false);
  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [memberQuery, setMemberQuery] = useState('');
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearchError, setMemberSearchError] = useState(null);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [addingMemberId, setAddingMemberId] = useState(null);
  const [canReviewJoins, setCanReviewJoins] = useState(false);
  const [joinRequests, setJoinRequests] = useState([]);
  const [respondingJoinId, setRespondingJoinId] = useState(null);
  const [activeInvites, setActiveInvites] = useState([]);
  const [revokingInviteId, setRevokingInviteId] = useState(null);
  const [actingMemberId, setActingMemberId] = useState(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [canInviteMembers, setCanInviteMembers] = useState(false);

  // Load conversation details directly from service
  const loadGroupDetails = useCallback(async () => {
    if (!conversationId || !user?.uid) return;
    try {
      setLoading(true);
      const svc = getMessagingService();
      const res = await svc.getConversation(conversationId, { cacheFirst: false, refreshParticipants: true });
      if (res?.success && res.conversation) {
        const conv = res.conversation;
        setConversation(conv);
        setGroupName(conv.name || conv.title || 'Group');
        setDescription(conv.description || '');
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
        const userCanInvite = Boolean(
          isUserAdmin ||
          (invitePolicy === 'everyone' && pList.includes(user.uid)) ||
          (invitePolicy === 'moderators' && isUserMod)
        );
        setIsAdmin(isUserAdmin);
        setCanReviewJoins(isUserMod);
        setCanInviteMembers(userCanInvite);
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
        if (isUserMod && typeof svc.listInviteLinks === 'function') {
          svc.listInviteLinks(conversationId, user.uid)
            .then((invRes) => {
              const items = (invRes?.invites || []).filter((inv) => inv && !inv.revoked);
              setActiveInvites(items);
            })
            .catch((err) => __log.warn('[GroupInfo] invite links load failed:', err?.message));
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
  }, [conversationId, user?.uid, navigate]);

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

  // Handle saving group info changes (admin only)
  const handleUpdateGroupInfo = async () => {
    if (!isAdmin) {
      toast.error('Only group admins can update information');
      return;
    }
    if (!groupName.trim()) {
      toast.error('Group name cannot be empty');
      return;
    }
    try {
      setSaving(true);
      const svc = getMessagingService();
      await svc.updateGroupInfo(
        conversationId,
        { name: groupName.trim(), description: description.trim() },
        user.uid
      );
      toast.success('Group information updated');
      setIsEditingInfo(false);
      setConversation((prev) => ({
        ...prev,
        name: groupName.trim(),
        description: description.trim(),
      }));
    } catch (error) {
      toast.error(error?.message || 'Failed to update group information');
    } finally {
      setSaving(false);
    }
  };

  // Generate an invite link
  const handleCreateInviteLink = async () => {
    if (!canInviteMembers) {
      toast.error('You do not have permission to create invite links');
      return;
    }
    setCreatingInvite(true);
    try {
      const svc = getMessagingService();
      const res = await svc.createInviteLink(conversationId, user.uid);
      if (res?.link) {
        setInviteLink(res.link);
        if (typeof svc.listInviteLinks === 'function') {
          svc.listInviteLinks(conversationId, user.uid)
            .then((invRes) => setActiveInvites((invRes?.invites || []).filter((inv) => inv && !inv.revoked)))
            .catch((err) => __log.warn('[GroupInfo] invite links refresh failed:', err?.message));
        }
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(res.link);
          toast.success('Invite link copied to clipboard!');
        } else {
          toast.success('Invite link created');
        }
      }
    } catch (error) {
      toast.error(error?.message || 'Failed to create invite link');
    } finally {
      setCreatingInvite(false);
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
    const memberName = participantDetails[participantId]?.displayName || 'this member';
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

  // Search users to add
  const handleSearchUsers = async (q) => {
    setMemberQuery(q);
    const query = q.trim();
    if (query.length < 2) {
      setMemberResults([]);
      setMemberSearchError(null);
      return;
    }
    setSearchingMembers(true);
    setMemberSearchError(null);
    try {
      const res = await userService.searchUsers(query, { limit: 10 });
      const users = res?.users || [];
      // Filter out existing participants
      setMemberResults(users.filter((u) => {
        const uid = u.uid || u.id;
        return uid && !participants.includes(uid);
      }));
    } catch (err) {
      // A failed search must not silently look like "no matches".
      setMemberSearchError(err?.message || 'Search failed. Try again.');
      setMemberResults([]);
    } finally {
      setSearchingMembers(false);
    }
  };

  // Add selected user
  const handleAddMember = async (targetUser) => {
    const targetUid = targetUser.uid || targetUser.id;
    if (!targetUid || !user?.uid) return;
    setAddingMemberId(targetUid);
    try {
      const svc = getMessagingService();
      await svc.addParticipants(conversationId, [targetUid], user.uid);
      toast.success(`${resolveActorName([targetUser.displayName, targetUser.username], targetUser.id || targetUser.uid)} added to group!`);
      setParticipants((prev) => [...prev, targetUid]);
      setParticipantDetails((prev) => ({ ...prev, [targetUid]: targetUser }));
      setMemberResults((prev) => prev.filter((u) => (u.uid || u.id) !== targetUid));
    } catch (err) {
      toast.error(err?.message || 'Could not add member');
    } finally {
      setAddingMemberId(null);
    }
  };

  if (loading) {
    return (
      <div className={cn(
        'flex-1 min-h-0 h-full flex items-center justify-center p-4',
        isDark ? 'bg-[#03071B] text-white' : 'bg-[#F8FAFC] text-slate-900'
      )}>
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 text-purple-500 animate-spin" aria-hidden="true" />
          <p className="text-xs font-semibold opacity-60">Loading group details...</p>
        </div>
      </div>
    );
  }

  return (
    <div className={cn(
      'flex-1 min-h-0 h-full overflow-y-auto flex flex-col font-sans transition-colors duration-200 pb-12',
      isDark ? 'bg-[#03071B] text-white' : 'bg-[#F8FAFC] text-slate-900'
    )}>
      {!hasTopAppBar && (
        <header className={cn(
          'sticky top-0 z-30 flex items-center justify-between px-4 py-3 border-b backdrop-blur-md transition-colors',
          isDark ? 'bg-[#050B24]/90 border-white/[0.08]' : 'bg-white/90 border-slate-200'
        )}>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate(`/messages/${conversationId}`)}
              aria-label="Back to chat"
              className={cn(
                'p-2 rounded-xl transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'hover:bg-white/10 text-slate-300' : 'hover:bg-slate-100 text-slate-700'
              )}
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </button>
            <div>
              <h1 className="font-bold text-base truncate max-w-[200px] sm:max-w-xs">
                Group Info
              </h1>
              <p className={cn(
                'text-xs font-medium tabular-nums',
                isDark ? 'text-slate-400' : 'text-slate-500'
              )}>
                {participants.length} member{participants.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          {isAdmin && !isEditingInfo && (
            <button
              type="button"
              onClick={() => setIsEditingInfo(true)}
              className="min-h-[44px] flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold bg-purple-500/10 text-purple-400 hover:bg-purple-500/20 border border-purple-500/30 transition-colors"
            >
              <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Edit</span>
            </button>
          )}
        </header>
      )}

      <main className="max-w-2xl w-full mx-auto px-4 py-6 space-y-6">
        {/* Group Hero Card */}
        <div className={cn(
          'p-6 rounded-2xl border text-center transition-all shadow-sm',
          isDark ? 'bg-[#090F2D] border-white/[0.08]' : 'bg-white border-slate-200'
        )}>
          {/* Group Avatar */}
          <div className="relative inline-block mb-4">
            <div className="w-24 h-24 rounded-full p-[2px]" style={{ background: BRAND_GRADIENT }}>
              {conversation?.photoURL ? (
                <LazyImage
                  src={conversation.photoURL}
                  alt={groupName}
                  className={cn(
                    'w-full h-full rounded-full object-cover border-2',
                    isDark ? 'border-[#090F2D]' : 'border-white'
                  )}
                />
              ) : (
                <div className={cn(
                  'w-full h-full rounded-full flex items-center justify-center text-3xl font-black text-white bg-arvdoul-gradient border-2',
                  isDark ? 'border-[#090F2D]' : 'border-white'
                )}>
                  {(groupName?.[0] || 'G').toUpperCase()}
                </div>
              )}
            </div>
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
                      ? 'bg-white/5 border-white/10 text-white focus:border-purple-500'
                      : 'bg-slate-100 border-slate-200 text-slate-900 focus:border-purple-500'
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
                      ? 'bg-white/5 border-white/10 text-white focus:border-purple-500'
                      : 'bg-slate-100 border-slate-200 text-slate-900 focus:border-purple-500'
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
                    isDark ? 'bg-white/10 hover:bg-white/15 text-slate-300' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                  )}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleUpdateGroupInfo}
                  disabled={saving}
                  className="flex-1 py-2.5 rounded-xl text-xs font-semibold bg-arvdoul-gradient text-white hover:brightness-105 shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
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
                  isDark ? 'text-gray-400' : 'text-slate-600'
                )}>
                  {description}
                </p>
              ) : (
                <p className="text-xs opacity-50 italic">No description set.</p>
              )}
              {hasTopAppBar && isAdmin && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setIsEditingInfo(true)}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl text-xs font-semibold bg-purple-500/10 text-purple-400 hover:bg-purple-500/20 border border-purple-500/30 transition-colors"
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
            isDark ? 'bg-[#090F2D] border-white/[0.08]' : 'bg-white border-slate-200'
          )}>
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-purple-500" aria-hidden="true" />
              <span className="text-xs font-bold uppercase tracking-wider">
                Join requests ({joinRequests.length})
              </span>
            </div>
            <ul className="space-y-2">
              {joinRequests.map((req) => (
                <li key={req.userId} className="flex items-center justify-between gap-2">
                  <span className={cn('text-sm truncate', isDark ? 'text-gray-200' : 'text-slate-700')}>
                    {req.displayName || 'Member request'}
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleRespondJoinRequest(req.userId, 'approve')}
                      disabled={respondingJoinId === req.userId}
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-emerald-500 hover:bg-emerald-500/10 disabled:opacity-50"
                    >
                      {respondingJoinId === req.userId ? 'Working…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRespondJoinRequest(req.userId, 'reject')}
                      disabled={respondingJoinId === req.userId}
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-rose-500 hover:bg-rose-500/10 disabled:opacity-50"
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
            isDark ? 'bg-[#090F2D] border-white/[0.08]' : 'bg-white border-slate-200'
          )}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-purple-500" aria-hidden="true" />
                <span className="text-xs font-bold uppercase tracking-wider">Group Invite Link</span>
              </div>
              <button
                type="button"
                onClick={handleCreateInviteLink}
                disabled={creatingInvite}
                className="min-h-[44px] px-2 text-xs font-semibold text-purple-500 hover:underline flex items-center gap-1"
              >
                {creatingInvite ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : null}
                <span>{inviteLink ? 'Regenerate link' : 'Generate link'}</span>
              </button>
            </div>

            {inviteLink && (
              <div className={cn(
                'flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs',
                isDark ? 'bg-purple-950/20 border-purple-500/30' : 'bg-purple-50 border-purple-200'
              )}>
                <span className="font-mono text-[11px] truncate flex-1 opacity-90">{inviteLink}</span>
                <button
                  type="button"
                  onClick={async () => {
                    if (navigator?.clipboard?.writeText) {
                      await navigator.clipboard.writeText(inviteLink);
                      toast.success('Invite link copied!');
                    }
                  }}
                  className="min-h-[44px] px-3.5 rounded-lg bg-purple-600 text-white font-bold text-xs hover:bg-purple-500 transition-colors shrink-0"
                >
                  Copy
                </button>
              </div>
            )}

            {activeInvites.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="text-[11px] font-semibold opacity-70">Active invite links ({activeInvites.length})</p>
                {activeInvites.map((inv) => (
                  <div
                    key={inv.id}
                    className={cn(
                      'flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs',
                      isDark ? 'bg-white/5 border-white/10' : 'bg-slate-50 border-slate-200'
                    )}
                  >
                    <span className="font-mono text-[11px] truncate opacity-80">
                      …/join-group?invite={inv.id}
                    </span>
                    <button
                      type="button"
                      disabled={revokingInviteId === inv.id}
                      onClick={() => handleRevokeInvite(inv.id)}
                      className="min-h-[36px] px-2.5 rounded-lg text-rose-500 hover:bg-rose-500/10 font-semibold text-xs shrink-0 disabled:opacity-50"
                    >
                      {revokingInviteId === inv.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Group Permissions */}
        {isAdmin && (
          <div className={cn(
            'p-4 rounded-2xl border space-y-3',
            isDark ? 'bg-[#090F2D] border-white/[0.08]' : 'bg-white border-slate-200'
          )}>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-purple-500" aria-hidden="true" />
              <span className="text-xs font-bold uppercase tracking-wider">Group Permissions</span>
            </div>
            <div className="space-y-3">
              {[
                { key: 'whoCanSend', label: 'Who can send messages', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'everyone' },
                { key: 'whoCanInvite', label: 'Who can invite members', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'moderators' },
                { key: 'whoCanPin', label: 'Who can pin messages', options: [{ v: 'everyone', l: 'All members' }, { v: 'moderators', l: 'Admins & Mods' }, { v: 'admins', l: 'Admins only' }], fallback: 'moderators' },
              ].map((perm) => {
                const rawVal = conversation?.settings?.[perm.key] || perm.fallback;
                const currentVal = rawVal === 'all' ? 'everyone' : rawVal;
                return (
                  <div key={perm.key} className="space-y-1.5">
                    <p className="text-xs font-semibold opacity-80">{perm.label}</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {perm.options.map((opt) => (
                        <button
                          key={opt.v}
                          type="button"
                          disabled={savingSettings}
                          onClick={() => handleUpdateGroupPermission({ [perm.key]: opt.v })}
                          className={cn(
                            'min-h-[38px] rounded-xl text-[11px] font-semibold transition-colors px-2',
                            currentVal === opt.v
                              ? 'bg-purple-600 text-white'
                              : isDark
                                ? 'bg-white/5 hover:bg-white/10 text-slate-300'
                                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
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
                  className="w-4 h-4 accent-purple-600"
                />
              </label>
            </div>
          </div>
        )}

        {/* Group Members Section */}
        <div className={cn(
          'p-5 rounded-2xl border space-y-4',
          isDark ? 'bg-[#090F2D] border-white/[0.08]' : 'bg-white border-slate-200'
        )}>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold text-sm tracking-tight">
                Members
              </h3>
              <p className={cn(
                'text-xs tabular-nums',
                isDark ? 'text-slate-400' : 'text-slate-500'
              )}>
                {participants.length} member{participants.length === 1 ? '' : 's'} in this conversation
              </p>
            </div>

            {canInviteMembers && (
              <button
                type="button"
                onClick={() => setShowAddMembers((v) => !v)}
                className="min-h-[44px] flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold bg-arvdoul-gradient text-white hover:brightness-105 shadow-sm transition-all"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add Member</span>
              </button>
            )}
          </div>

          {/* Add member search drawer */}
          {showAddMembers && (
            <div className={cn(
              'p-3.5 rounded-2xl border space-y-3',
              isDark ? 'bg-white/5 border-purple-500/30' : 'bg-purple-50/50 border-purple-200'
            )}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-purple-400">Search users to add</span>
                <button
                  type="button"
                  aria-label="Close add member panel"
                  onClick={() => {
                    setShowAddMembers(false);
                    setMemberQuery('');
                    setMemberResults([]);
                  }}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-black/10 transition-colors"
                >
                  <X className="w-4 h-4 opacity-70" aria-hidden="true" />
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 opacity-40" aria-hidden="true" />
                <input aria-label="Type name or username..."
                  type="text"
                  value={memberQuery}
                  onChange={(e) => handleSearchUsers(e.target.value)}
                  placeholder="Type name or username..."
                  className={cn(
                    'w-full pl-9 pr-3 py-2 rounded-xl text-xs outline-none border transition-colors',
                    isDark ? 'bg-white/5 border-white/10 text-white focus:border-purple-500' : 'bg-white border-slate-200 text-slate-900 focus:border-purple-500'
                  )}
                />
              </div>

              {searchingMembers && (
                <div className="flex items-center gap-2 py-2 text-xs text-purple-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Searching...</span>
                </div>
              )}

              {!searchingMembers && memberSearchError && (
                <div className="py-2 text-xs text-red-500">{memberSearchError}</div>
              )}

              {memberResults.length > 0 && (
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {memberResults.map((u) => {
                    const uid = u.uid || u.id;
                    const isAdding = addingMemberId === uid;
                    return (
                      <div
                        key={uid}
                        className={cn(
                          'flex items-center justify-between p-2 rounded-xl border',
                          isDark ? 'bg-white/5 border-white/5' : 'bg-white border-slate-100 shadow-sm'
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <LazyImage
                            src={getSafeAvatarUrl(u.photoURL, u.displayName, uid)}
                            alt=""
                            className="w-8 h-8 rounded-full object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold truncate">{u.displayName || u.username}</p>
                            <p className="text-[10px] opacity-60 truncate">@{u.username || uid.slice(0, 8)}</p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleAddMember(u)}
                          disabled={isAdding}
                          className="min-h-[44px] px-3.5 rounded-lg bg-purple-600 text-white text-xs font-bold hover:bg-purple-500 disabled:opacity-50 transition-colors shrink-0"
                        >
                          {isAdding ? 'Adding...' : 'Add'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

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
              const name = info.displayName || info.name || (isCurrentUser ? (user?.displayName || 'You') : 'Participant');
              const avatar = getSafeAvatarUrl(info.photoURL || info.avatar, name, pid);

              return (
                <div
                  key={pid}
                  className={cn(
                    'flex items-center justify-between gap-2 p-3 rounded-xl border transition-colors',
                    isDark ? 'bg-white/5 border-white/5 hover:bg-white/[0.08]' : 'bg-slate-50 border-slate-200/60 hover:bg-slate-100/70'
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
                        <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-purple-600 text-white flex items-center justify-center shadow-sm" aria-label="Group admin">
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
                          <CheckCircle2 className="w-3 h-3 text-blue-500 shrink-0" />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-gray-400">
                        {isParticipantAdmin ? (
                          <span className="text-purple-400 font-semibold flex items-center gap-1">
                            <Shield className="w-3 h-3" /> Admin
                          </span>
                        ) : isParticipantMod ? (
                          <span className="text-sky-400 font-semibold">Moderator</span>
                        ) : (
                          <span>Member</span>
                        )}
                        {isSilenced && (
                          <>
                            <span>·</span>
                            <span className="text-amber-400">Muted</span>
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
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-sky-400 hover:bg-sky-500/10 transition-colors"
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
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-amber-400 hover:bg-amber-500/10 transition-colors"
                        >
                          <Crown className="w-4 h-4" />
                        </button>
                      )}
                      {!isParticipantAdmin && (
                        <button
                          type="button"
                          disabled={actingMemberId === pid}
                          onClick={() => handleToggleMuteMember(pid, isSilenced)}
                          aria-label={isSilenced ? `Unmute ${name}` : `Mute ${name}`}
                          title={isSilenced ? 'Unmute in group' : 'Mute in group'}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 transition-colors"
                        >
                          {isSilenced ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4" />}
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => handleRemoveParticipant(pid)}
                          disabled={saving}
                          aria-label={`Remove ${name}`}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-red-400 hover:bg-red-500/10 hover:text-red-500 transition-colors"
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
              'w-full p-4 rounded-2xl border text-center font-bold text-xs text-red-500 hover:bg-red-500/10 transition-colors flex items-center justify-center gap-2',
              isDark ? 'border-red-500/20 bg-red-950/10' : 'border-red-200 bg-red-50/50'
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