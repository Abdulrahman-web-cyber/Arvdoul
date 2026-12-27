// src/screens/Collaboration/ProjectDetailScreen.jsx
//
// Per Constitution v5.0 - Team, content versions, review workflow

import { logger as __log } from '../../utils/Logger.js';
import { useState, useMemo, useEffect } from "react";
import { brandCanvasBackground } from '../../design-system/tokens.js';
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { useTheme } from '@context/ThemeContext';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { useAuth } from '@context/AuthContext';
import { cn } from '../../lib/utils';
import collaborationService, { COLLABORATION_CONFIG } from '../../services/collaborationService';
import { copyToClipboard } from '../../utils/shareUtils';
import { Dialog } from '../../components/UI/Dialog';
import { ArrowLeft, Users, Clock, FileText, CheckCircle, XCircle, Share2, MoreVertical, Plus, Eye, Loader2 } from "lucide-react";
import { LazyImage } from '../../components/Shared/LazyImage';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const formatRelativeTime = (value) => {
  // No timestamp means the age is unknown; return null so the caller omits it
  // rather than claiming the item was created "just now"/"recently".
  if (!value) return null;
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  const diffMs = Date.now() - date.getTime();
  if (!Number.isFinite(diffMs)) return null;
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
};

const STATUS_CONFIG = {
  draft: { bg: 'bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)]', text: 'text-arv-ink-muted', icon: FileText },
  pending_review: { bg: 'bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]', text: 'text-[var(--arv-warning)]', icon: Clock },
  changes_requested: { bg: 'bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]', text: 'text-[var(--arv-error)]', icon: XCircle },
  approved: { bg: 'bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]', text: 'text-[var(--arv-success)]', icon: CheckCircle },
  published: { bg: 'bg-[color-mix(in_srgb,var(--arv-info)_20%,transparent)]', text: 'text-[var(--arv-info)]', icon: Eye },
};

export default function ProjectDetailScreen() {
  const navigate = useNavigate();
  const { projectId } = useParams();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { hasTopAppBar } = useLayoutChrome();
  const { user } = useAuth();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const backgroundStyle = useMemo(() => ({
    background: brandCanvasBackground(isDark),
  }), [isDark]);

  const [activeTab, setActiveTab] = useState('content');
  const [project, setProject] = useState(null);
  const [team, setTeam] = useState([]);
  const [content, setContent] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showOptions, setShowOptions] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [myRole, setMyRole] = useState(null);
  const [busyVersionId, setBusyVersionId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'editor' });
  const [teamBusyId, setTeamBusyId] = useState(null);

  const loadProject = async () => {
    if (!projectId) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const projectData = await raceWithTimeout(
        collaborationService.getProject(projectId),
        10000,
        { timeoutError: 'Loading project timed out.' }
      );
      const [teamData, contentData] = await raceWithTimeout(
        Promise.all([
          collaborationService.getTeam(projectId, { viewerId: user?.uid }),
          collaborationService.getContentVersions(projectId),
        ]),
        10000,
        { timeoutError: 'Loading project details timed out.' }
      );

      setProject(projectData);
      setTeam(teamData || []);
      setContent(contentData || []);

      // Resolve the viewer's real role from the team roster; only the owner may
      // delete the project (mirrors collaborationService.deleteProject).
      const role = projectData?.ownerId === user?.uid
        ? 'owner'
        : (teamData || []).find(m => m.userId === user?.uid)?.role || null;
      setMyRole(role);
      setIsOwner(role === 'owner');
    } catch (err) {
      __log.error('Failed to load project:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProject();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, user?.uid]);

  const handleShareProject = async () => {
    const url = `${window.location.origin}/collaboration/${projectId}`;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: project?.name || 'Arvdoul project', url });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    try {
      await copyToClipboard(url);
      toast.success('Project link copied');
    } catch {
      toast.error('Could not copy link');
    }
  };

  const handleDeleteProject = async () => {
    if (!isOwner || deleting) return;
    setDeleting(true);
    try {
      await collaborationService.deleteProject(projectId, user.uid, 'owner');
      toast.success('Project deleted');
      navigate('/collaboration');
    } catch (err) {
      toast.error(err.message || 'Failed to delete project');
    } finally {
      setDeleting(false);
    }
  };

  // Submits a specific draft version into the review workflow.
  const handleSubmitVersion = async (versionId) => {
    setBusyVersionId(versionId);
    try {
      await collaborationService.submitForReview(projectId, versionId, user.uid, myRole);
      toast.success('Version submitted for review');
      await loadProject();
    } catch (err) {
      toast.error(err.message || 'Could not submit for review');
    } finally {
      setBusyVersionId(null);
    }
  };

  // Creates a real draft version so "Add Content" writes to Firestore.
  const handleAddContent = async () => {
    const title = draftTitle.trim();
    if (creating || !title) return;
    setCreating(true);
    try {
      await collaborationService.createContentVersion(
        projectId,
        { title, type: 'article', state: COLLABORATION_CONFIG.REVIEW_STATES.DRAFT },
        user.uid,
        myRole,
      );
      toast.success('Draft version created');
      setDraftTitle('');
      setComposerOpen(false);
      await loadProject();
    } catch (err) {
      toast.error(err.message || 'Could not create content');
    } finally {
      setCreating(false);
    }
  };

  const handleReview = async (versionId, decision) => {
    setBusyVersionId(versionId);
    try {
      await collaborationService.reviewContent(projectId, versionId, decision, '', user.uid, myRole);
      toast.success(decision === 'approve' ? 'Version approved' : 'Changes requested');
      await loadProject();
    } catch (err) {
      toast.error(err.message || 'Could not record review');
    } finally {
      setBusyVersionId(null);
    }
  };

  const handlePublish = async (versionId) => {
    setBusyVersionId(versionId);
    try {
      await collaborationService.publishContent(projectId, versionId, user.uid, myRole);
      toast.success('Version published');
      await loadProject();
    } catch (err) {
      toast.error(err.message || 'Could not publish version');
    } finally {
      setBusyVersionId(null);
    }
  };

  const handleInviteMember = async () => {
    const email = inviteForm.email.trim();
    if (!email || inviting) return;
    setInviting(true);
    try {
      await collaborationService.createInvite(projectId, email, inviteForm.role, user.uid);
      toast.success(`Invite sent to ${email}`);
      setInviteOpen(false);
      setInviteForm({ email: '', role: 'editor' });
    } catch (err) {
      toast.error(err.message || 'Could not send the invite');
    } finally {
      setInviting(false);
    }
  };

  const handleChangeRole = async (member, newRole) => {
    if (!newRole || newRole === member.role) return;
    setTeamBusyId(member.userId || member.id);
    try {
      await collaborationService.updateMemberRole(projectId, member.userId || member.id, newRole, user.uid, myRole);
      toast.success('Role updated');
      await loadProject();
    } catch (err) {
      toast.error(err.message || 'Could not update the role');
    } finally {
      setTeamBusyId(null);
    }
  };

  const handleRemoveMember = async (member) => {
    setTeamBusyId(member.userId || member.id);
    try {
      await collaborationService.removeTeamMember(projectId, member.userId || member.id, user.uid, myRole);
      toast.success('Member removed');
      await loadProject();
    } catch (err) {
      toast.error(err.message || 'Could not remove the member');
    } finally {
      setTeamBusyId(null);
    }
  };

  // Loading state
  if (loading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center" style={backgroundStyle}>
        <Loader2 className="w-8 h-8 animate-spin text-arvdoul-purple" />
      </div>
    );
  }

  // Error state
  if (error || !project) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center" style={backgroundStyle}>
        <p className="text-[var(--arv-error)] mb-4">{error || 'Project not found'}</p>
        <button type="button"
          onClick={() => navigate('/collaboration')}
          className="px-4 py-2 rounded-lg bg-arvdoul-purple text-onmedia"
        >
          Back to Projects
        </button>
      </div>
    );
  }

  const reviewStates = COLLABORATION_CONFIG.REVIEW_STATES;
  const pendingReviews = content.filter(v => v.state === reviewStates.PENDING_REVIEW);
  const decidedReviews = content.filter(v =>
    v.state === reviewStates.APPROVED ||
    v.state === reviewStates.CHANGES_REQUESTED ||
    v.state === reviewStates.PUBLISHED
  );
  const canReview = collaborationService.canReviewContent(myRole);
  const canEdit = collaborationService.canEditContent(myRole);
  const canPublish = collaborationService.canPublishContent(myRole);
  const canManageTeam = collaborationService.canManageTeam(myRole);

  const tabs = [
    { id: 'content', label: 'Content', count: content.length },
    { id: 'team', label: 'Team', count: team.length },
    { id: 'reviews', label: 'Reviews', count: pendingReviews.length + decidedReviews.length },
  ];

  return (
    <div className="min-h-[100dvh] pb-20" style={backgroundStyle}>
      {/* Header */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="relative"
      >
        {/* Cover Image */}
        <div className="h-48 relative">
          {project.thumbnail ? (
            <LazyImage
              src={project.thumbnail}
              alt={project.name}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_70%,transparent)]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent" />

          {/* Back Button */}
          {!hasTopAppBar && (
            <button
              type="button"
              aria-label="Go back"
              onClick={() => navigate(-1)}
              className="absolute top-4 left-4 p-2 rounded-full bg-black/30 backdrop-blur-sm text-onmedia hover:bg-black/50 transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}

          {/* More Options */}
          <div className="absolute top-4 right-4">
            <button
              type="button"
              onClick={() => setShowOptions(v => !v)}
              aria-label="Project options"
              aria-expanded={showOptions}
              className="p-2 rounded-full bg-black/30 backdrop-blur-sm text-onmedia hover:bg-black/50 transition-colors"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {showOptions && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowOptions(false)} />
                <div className="absolute right-0 mt-2 z-50 w-52 rounded-xl bg-[var(--arv-bg-dark)] border border-white/15 shadow-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => { setShowOptions(false); navigate('/collaboration?tab=partnerships'); }}
                    className="w-full flex items-center gap-2 text-left px-4 py-2.5 text-sm text-onmedia hover:bg-white/10 transition-colors"
                  >
                    <Users className="w-4 h-4 text-[var(--arv-brand-violet)]" /> Brand Partnerships
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowOptions(false); handleShareProject(); }}
                    className="w-full flex items-center gap-2 text-left px-4 py-2.5 text-sm text-onmedia hover:bg-white/10 transition-colors"
                  >
                    <Share2 className="w-4 h-4" /> Share project
                  </button>
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => { setShowOptions(false); handleDeleteProject(); }}
                      disabled={deleting}
                      className="w-full flex items-center gap-2 text-left px-4 py-2.5 text-sm text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] disabled:opacity-50 transition-colors"
                    >
                      <XCircle className="w-4 h-4" /> {deleting ? 'Deleting…' : 'Delete project'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Project Info */}
        <div className="px-4 -mt-12 relative z-10">
          <div className="flex items-end justify-between mb-4">
            <div>
              <h1 className="text-2xl font-display font-bold text-onmedia mb-1">
                {project.name}
              </h1>
              <p className="text-sm text-arv-ink-muted">{project.description}</p>
            </div>
            <div className={cn(
              "px-3 py-1 rounded-full text-sm font-medium",
              STATUS_CONFIG[project.status]?.bg || 'bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)]',
              STATUS_CONFIG[project.status]?.text || 'text-arv-ink-muted'
            )}>
              {project.status.replace('_', ' ').toUpperCase()}
            </div>
          </div>

          {/* Meta */}
          <div className="flex items-center gap-4 text-sm text-arv-ink-muted mb-4">
            <div className="flex items-center gap-1">
              <Clock className="w-4 h-4" />
              Updated {project.updatedAt}
            </div>
            <div className="flex items-center gap-1">
              <Users className="w-4 h-4" />
              {team.length} members
            </div>
          </div>
        </div>
      </motion.div>

      {/* Tabs */}
      <div className="px-4 mb-4">
        <div className={cn(
          "flex gap-1 p-1 rounded-arvdoul-lg",
          isDark ? "bg-white/5" : "bg-arv-surface-inset"
        )}>
          {tabs.map((tab) => (
            <motion.button
              key={tab.id}
              whileTap={{ scale: 0.95 }}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "flex-1 py-2 px-3 rounded-arvdoul-md text-sm font-medium transition-all",
                activeTab === tab.id
                  ? "bg-arvdoul-gradient text-onmedia"
                  : isDark ? "text-arv-ink-muted hover:text-onmedia" : "text-arv-ink-secondary hover:text-arv-ink"
              )}
            >
              {tab.label} ({tab.count})
            </motion.button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      <div className="px-4">
        {activeTab === 'content' && (
          <div className="space-y-3">
            {content.length === 0 && (
              <div className="py-12 text-center arv-text-secondary">
                <FileText className="w-8 h-8 mx-auto mb-3 opacity-60" />
                <p className="text-sm">No content versions yet. Add the first one below.</p>
              </div>
            )}

            {content.map((item, index) => {
              const status = STATUS_CONFIG[item.state] || STATUS_CONFIG.draft;
              const StatusIcon = status.icon;
              const meta = item.content || {};

              return (
                <motion.div
                  key={item.id}
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: index * 0.05 }}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-arvdoul-lg",
                    "bg-arvdoul-surface border border-arvdoul-border"
                  )}
                >
                  {meta.thumbnail ? (
                    <LazyImage src={meta.thumbnail} alt={meta.title || 'Version'} className="w-16 h-16 rounded-lg object-cover" />
                  ) : (
                    <div className="w-16 h-16 rounded-lg bg-white/5 flex items-center justify-center">
                      <FileText className="w-6 h-6 text-arv-ink-secondary" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <h4 className="font-medium text-onmedia truncate">{meta.title || `Version ${index + 1}`}</h4>
                    <p className="text-xs text-arv-ink-muted capitalize">
                      {(meta.type || 'video')}{formatRelativeTime(item.createdAt) ? ` • ${formatRelativeTime(item.createdAt)}` : ''}
                    </p>
                  </div>
                  <div className={cn("flex items-center gap-2", status.text)}>
                    <span className="text-xs font-medium capitalize">{item.state?.replace(/_/g, ' ')}</span>
                    <StatusIcon className="w-4 h-4" />
                  </div>
                  {item.state === reviewStates.DRAFT && canEdit && (
                    <button type="button"
                      onClick={() => handleSubmitVersion(item.id)}
                      disabled={busyVersionId === item.id}
                      className="px-3 py-1.5 rounded-lg bg-arvdoul-purple/20 text-arvdoul-purple text-xs font-semibold hover:bg-arvdoul-purple/30 disabled:opacity-50 transition-colors"
                    >
                      {busyVersionId === item.id ? 'Submitting…' : 'Submit for review'}
                    </button>
                  )}
                  {item.state === reviewStates.APPROVED && canPublish && (
                    <button type="button"
                      onClick={() => handlePublish(item.id)}
                      disabled={busyVersionId === item.id}
                      className="px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] text-xs font-semibold hover:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] disabled:opacity-50 transition-colors"
                    >
                      {busyVersionId === item.id ? 'Publishing…' : 'Publish'}
                    </button>
                  )}
                </motion.div>
              );
            })}

            {canEdit && (composerOpen ? (
              <div className="p-3 rounded-arvdoul-lg bg-arvdoul-surface border border-arvdoul-border space-y-3">
                <input aria-label="Name this content version"
                  autoFocus
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleAddContent(); }}
                  placeholder="Name this content version"
                  className="w-full px-3 py-2 rounded-lg bg-black/20 border border-arvdoul-border text-onmedia text-sm outline-none focus:border-arvdoul-purple"
                />
                <div className="flex items-center gap-2 justify-end">
                  <button type="button"
                    onClick={() => { setComposerOpen(false); setDraftTitle(''); }}
                    className="px-3 py-1.5 rounded-lg arv-text-secondary text-sm hover:text-onmedia transition-colors"
                  >
                    Cancel
                  </button>
                  <button type="button"
                    onClick={handleAddContent}
                    disabled={creating || !draftTitle.trim()}
                    className="px-4 py-1.5 rounded-lg bg-arvdoul-purple text-onmedia text-sm font-semibold disabled:opacity-50 transition-opacity"
                  >
                    {creating ? 'Creating…' : 'Create draft'}
                  </button>
                </div>
              </div>
            ) : (
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={() => setComposerOpen(true)}
                className={cn(
                  "w-full py-3 rounded-arvdoul-lg border border-dashed border-arvdoul-border",
                  "arv-text-secondary hover:text-onmedia hover:border-arvdoul-purple/50",
                  "flex items-center justify-center gap-2 transition-all"
                )}
              >
                <Plus className="w-5 h-5" />
                Add Content
              </motion.button>
            ))}
          </div>
        )}

        {activeTab === 'team' && (
          <div className="space-y-3">
            {canManageTeam && (
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={() => setInviteOpen(true)}
                className="flex w-full items-center justify-center gap-2 py-2.5 rounded-arvdoul-lg text-sm font-medium bg-arvdoul-gradient text-onmedia"
              >
                <Plus className="w-4 h-4" />
                Invite member
              </motion.button>
            )}

            {team.length === 0 && (
              <p className="py-12 text-center text-sm arv-text-secondary">No team members yet.</p>
            )}
            {team.map((member, index) => {
              const memberId = member.userId || member.id;
              const isMemberOwner = member.role === 'owner';
              const busy = teamBusyId === memberId;
              return (
                <motion.div
                  key={member.id}
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: index * 0.05 }}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-arvdoul-lg",
                    "bg-arvdoul-surface border border-arvdoul-border"
                  )}
                >
                  {member.avatar ? (
                    <LazyImage src={member.avatar} alt={member.name || memberId} className="w-12 h-12 rounded-full object-cover" />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-arvdoul-purple/20 flex items-center justify-center text-arvdoul-purple font-semibold">
                      {(member.name || memberId || '?').slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <h4 className="font-medium text-onmedia truncate">{member.name || memberId}</h4>
                    {member.email && <p className="text-sm text-arv-ink-muted truncate">{member.email}</p>}
                  </div>

                  {canManageTeam && !isMemberOwner && memberId !== user?.uid ? (
                    <div className="flex items-center gap-2">
                      <select
                        aria-label={`Role for ${member.name || memberId}`}
                        value={member.role}
                        disabled={busy}
                        onChange={(e) => handleChangeRole(member, e.target.value)}
                        className="px-2 py-1.5 rounded-arvdoul-md text-xs bg-arvdoul-surface border border-arvdoul-border text-onmedia capitalize outline-none disabled:opacity-50"
                      >
                        <option value="admin">Admin</option>
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleRemoveMember(member)}
                        aria-label={`Remove ${member.name || memberId}`}
                        className="p-1.5 rounded-full text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}
                      </button>
                    </div>
                  ) : (
                    <span className={cn(
                      "px-2 py-1 rounded-full text-xs capitalize",
                      isMemberOwner ? "bg-arvdoul-purple/20 text-arvdoul-purple" : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)] text-arv-ink-muted"
                    )}>
                      {member.role}
                    </span>
                  )}
                </motion.div>
              );
            })}
          </div>
        )}

        {activeTab === 'reviews' && (
          <div className="space-y-3">
            {pendingReviews.length === 0 && decidedReviews.length === 0 && (
              <p className="py-12 text-center text-sm arv-text-secondary">No versions in the review workflow.</p>
            )}

            {pendingReviews.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider arv-text-secondary">Awaiting review</h3>
                {pendingReviews.map((version) => (
                  <div key={version.id} className={cn("p-4 rounded-arvdoul-lg bg-arvdoul-surface border border-arvdoul-border")}>
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h4 className="font-medium text-onmedia truncate">{version.content?.title || 'Untitled version'}</h4>
                        {formatRelativeTime(version.submittedAt) && (<p className="text-xs text-arv-ink-muted">Submitted {formatRelativeTime(version.submittedAt)}</p>)}
                      </div>
                      {canReview && (
                        <div className="flex items-center gap-2">
                          <button type="button"
                            onClick={() => handleReview(version.id, 'approve')}
                            disabled={busyVersionId === version.id}
                            className="px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] text-xs font-semibold hover:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] disabled:opacity-50 transition-colors"
                          >
                            Approve
                          </button>
                          <button type="button"
                            onClick={() => handleReview(version.id, 'request_changes')}
                            disabled={busyVersionId === version.id}
                            className="px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] text-xs font-semibold hover:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] disabled:opacity-50 transition-colors"
                          >
                            Request changes
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {decidedReviews.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider arv-text-secondary">Decided</h3>
                {decidedReviews.map((version) => {
                  const status = STATUS_CONFIG[version.state] || STATUS_CONFIG.draft;
                  const StatusIcon = status.icon;
                  return (
                    <div key={version.id} className={cn("p-4 rounded-arvdoul-lg bg-arvdoul-surface border border-arvdoul-border")}>
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <h4 className="font-medium text-onmedia truncate">{version.content?.title || 'Untitled version'}</h4>
                        <div className={cn("flex items-center gap-1.5 text-xs font-medium", status.text)}>
                          <StatusIcon className="w-4 h-4" />
                          <span className="capitalize">{version.state?.replace(/_/g, ' ')}</span>
                        </div>
                      </div>
                      {version.reviewFeedback && (
                        <p className="text-sm text-arv-ink-muted">{version.reviewFeedback}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <Dialog
        isOpen={inviteOpen}
        onClose={() => { if (!inviting) setInviteOpen(false); }}
        title="Invite a team member"
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="invite-email" className="block text-sm font-medium mb-1.5">
              Email address
            </label>
            <input
              id="invite-email"
              type="email"
              value={inviteForm.email}
              onChange={(e) => setInviteForm(f => ({ ...f, email: e.target.value }))}
              placeholder="teammate@example.com"
              className={cn(
                "w-full px-4 py-2.5 rounded-arvdoul-md outline-none border",
                "bg-arvdoul-surface border-arvdoul-border focus:border-arvdoul-purple text-onmedia placeholder:text-[color:var(--arv-text-secondary)]"
              )}
            />
            <p className="mt-1.5 text-xs arv-text-secondary">
              They join the project when they accept the invite with this email.
            </p>
          </div>

          <div>
            <span className="block text-sm font-medium mb-1.5">Role</span>
            <div className="flex flex-wrap gap-2">
              {['admin', 'editor', 'viewer'].map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => setInviteForm(f => ({ ...f, role }))}
                  className={cn(
                    "px-3.5 py-2 rounded-arvdoul-md text-sm capitalize border transition-colors",
                    inviteForm.role === role
                      ? "bg-arvdoul-purple text-onmedia border-arvdoul-purple"
                      : "bg-arvdoul-surface border-arvdoul-border arv-text-secondary hover:text-onmedia"
                  )}
                >
                  {role}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-1">
            <button
              type="button"
              disabled={inviting}
              onClick={() => setInviteOpen(false)}
              className={cn(
                "px-4 py-2.5 rounded-arvdoul-md border text-sm font-medium",
                "bg-arvdoul-surface border-arvdoul-border arv-text-secondary",
                inviting && "opacity-50"
              )}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={inviting || !inviteForm.email.trim()}
              onClick={handleInviteMember}
              className={cn(
                "flex items-center gap-2 px-4 py-2.5 rounded-arvdoul-md text-sm font-medium text-onmedia",
                "bg-arvdoul-gradient",
                (inviting || !inviteForm.email.trim()) && "opacity-50 cursor-not-allowed"
              )}
            >
              {inviting && <Loader2 className="w-4 h-4 animate-spin" />}
              {inviting ? 'Sending…' : 'Send invite'}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
