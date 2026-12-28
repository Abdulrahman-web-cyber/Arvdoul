// supabase/functions/_shared/collaborationHandlers.ts
//
// Authoritative Brand Partnerships, Collaboration Projects, Team Roles,
// Invites, Versioned Review Workflows, Ad Authorizations, and Milestone Escrow.
// Executed inside `commerce-gateway` with PostgreSQL coin allocation escrow.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  parseTimestampMs,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import { creditCreatorCashEarnings } from './creatorEarnings.ts';
import {
  GatewayHttpError,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

const MAX_TEAM_SIZE = 50;
const MAX_VERSION_LOGS = 50;
const INVITE_EXPIRY_DAYS = 7;
const ROLES = new Set(['owner', 'admin', 'editor', 'viewer']);
const REVIEW_STATES = {
  DRAFT: 'draft',
  PENDING_REVIEW: 'pending_review',
  CHANGES_REQUESTED: 'changes_requested',
  APPROVED: 'approved',
  PUBLISHED: 'published',
} as const;

const ROLE_PERMISSIONS: Record<string, string[]> = {
  owner: ['*'],
  admin: [
    'content.create', 'content.edit', 'content.delete', 'content.publish', 'content.review',
    'analytics.view', 'analytics.export', 'monetization.manage', 'settings.edit',
    'team.manage', 'team.invite', 'team.remove',
  ],
  editor: ['content.create', 'content.edit', 'content.publish', 'analytics.view'],
  viewer: ['content.view', 'analytics.view'],
};

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw || '').replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

function safeKey(raw: unknown, prefix = 'collab'): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${prefix}_${crypto.randomUUID()}`;
}

function toIsoSafe(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function hasPermission(role: string, permission: string): boolean {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  return perms.includes('*') || perms.includes(permission);
}

async function isBrandCollabsEnabled(): Promise<boolean> {
  const doc = await firestoreGetDoc('feature_flags/monetization.brand_collabs', { useAdmin: true }).catch(() => null);
  if (doc && typeof doc.overridden === 'boolean' && doc.overridden && doc.value !== undefined) {
    return doc.value === true || doc.value === 'true';
  }
  if (doc && doc.enabled !== undefined) return Boolean(doc.enabled);
  return true;
}

async function loadProject(projectIdRaw: unknown): Promise<{ id: string; data: Record<string, unknown> }> {
  const projectId = typeof projectIdRaw === 'string' ? projectIdRaw.trim() : '';
  if (!projectId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A projectId is required.');
  const doc = await firestoreGetDoc(`collaboration_projects/${projectId}`, { useAdmin: true });
  if (!doc) throw new GatewayHttpError(404, 'functions/not-found', 'Project not found.');
  return { id: projectId, data: doc };
}

async function resolveRole(projectId: string, project: Record<string, unknown>, uid: string): Promise<string | null> {
  if (project.ownerId === uid) return 'owner';
  const member = await firestoreGetDoc(`collaboration_projects/${projectId}/team/${uid}`, { useAdmin: true }).catch(() => null);
  if (!member) return null;
  if (member.status && member.status !== 'active') return null;
  const role = String(member.role || '');
  return ROLES.has(role) ? role : null;
}

async function requirePermission(
  projectIdRaw: unknown,
  uid: string,
  permission: string,
): Promise<{ id: string; data: Record<string, unknown>; role: string }> {
  const { id, data } = await loadProject(projectIdRaw);
  const role = await resolveRole(id, data, uid);
  if (!role) throw new GatewayHttpError(403, 'functions/permission-denied', 'You are not a member of this project.');
  if (!hasPermission(role, permission)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', `Your role (${role}) cannot perform this action.`);
  }
  return { id, data, role };
}

async function addTeamMemberInternal(
  projectId: string,
  userId: string,
  role: string,
  addedBy: string | null,
): Promise<void> {
  const existing = await firestoreGetDoc(`collaboration_projects/${projectId}/team/${userId}`, { useAdmin: true }).catch(() => null);
  if (existing) throw new GatewayHttpError(409, 'functions/already-exists', 'That user is already a team member.');

  const teamRows = await firestoreRunQuery(`collaboration_projects/${projectId}`, {
    from: [{ collectionId: 'team' }],
    limit: MAX_TEAM_SIZE + 1,
  }, { useAdmin: true });
  if (teamRows.length >= MAX_TEAM_SIZE) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'The team has reached its maximum size.');
  }

  const now = new Date();
  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`collaboration_projects/${projectId}/team/${userId}`),
        fields: encodeFirestoreFields({
          userId,
          role,
          status: 'active',
          addedAt: now,
          addedBy: addedBy || null,
        }),
      },
      currentDocument: { exists: false },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`collaboration_projects/${projectId}`),
        fields: encodeFirestoreFields({ updatedAt: now }),
      },
      updateMask: { fieldPaths: ['updatedAt'] },
      updateTransforms: [
        { fieldPath: 'memberCount', increment: { integerValue: '1' } },
      ],
    },
  ]);
}

async function writeModerationAudit(
  actorUid: string,
  action: string,
  targetId: string,
  details: Record<string, unknown>,
  targetType: string,
): Promise<void> {
  const auditId = `aud_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await firestorePatchDoc(`moderation_logs/${auditId}`, {
    actorId: actorUid,
    actorUid,
    action,
    targetId,
    targetType,
    details,
    createdAt: new Date(),
  }, { useAdmin: true }).catch(() => null);
}

// ---------------------------------------------------------------------------
// Collaboration Projects & Teams
// ---------------------------------------------------------------------------
export async function handleCreateCollaborationProject(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createCollaborationProject:${caller.uid}`, 10, 60);

  const projectId = `proj_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const contentType = ['video', 'audio', 'article', 'thumbnail'].includes(String(body.contentType || ''))
    ? String(body.contentType)
    : 'video';
  const now = new Date();

  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`collaboration_projects/${projectId}`),
        fields: encodeFirestoreFields({
          id: projectId,
          name: cleanText(body.name, 120) || 'Untitled Project',
          description: cleanText(body.description || '', 2000),
          ownerId: caller.uid,
          contentType,
          memberCount: 1,
          createdAt: now,
          updatedAt: now,
          settings: { requireReview: true, autoPublish: false, notifyOnChanges: true },
        }),
      },
      currentDocument: { exists: false },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`collaboration_projects/${projectId}/team/${caller.uid}`),
        fields: encodeFirestoreFields({
          userId: caller.uid,
          role: 'owner',
          status: 'active',
          addedAt: now,
          addedBy: caller.uid,
        }),
      },
      currentDocument: { exists: false },
    },
  ]);

  return { id: projectId };
}

export async function handleUpdateCollaborationProject(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `updateCollaborationProject:${caller.uid}`, 30, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'settings.edit');
  const updates = body.updates && typeof body.updates === 'object' ? body.updates as Record<string, unknown> : {};
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if ('name' in updates) patch.name = cleanText(updates.name, 120);
  if ('description' in updates) patch.description = cleanText(updates.description, 2000);
  if ('contentType' in updates) patch.contentType = String(updates.contentType);
  if (updates.settings && typeof updates.settings === 'object') {
    const s = updates.settings as Record<string, unknown>;
    patch.settings = {
      requireReview: s.requireReview !== false,
      autoPublish: s.autoPublish === true,
      notifyOnChanges: s.notifyOnChanges !== false,
    };
  }
  await firestorePatchDoc(`collaboration_projects/${projectId}`, patch, {
    useAdmin: true,
    fieldPaths: Object.keys(patch),
  });
  return { success: true };
}

export async function handleDeleteCollaborationProject(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `deleteCollaborationProject:${caller.uid}`, 10, 60);

  const { id: projectId, data: project } = await loadProject(body.projectId);
  if (project.ownerId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the owner can delete this project.');
  }

  for (const sub of ['team', 'content']) {
    const rows = await firestoreRunQuery(`collaboration_projects/${projectId}`, {
      from: [{ collectionId: sub }],
      limit: 500,
    }, { useAdmin: true }).catch(() => []);
    const deletes = rows
      .filter((r) => r.__id)
      .map((r) => ({ delete: fullFirestoreDocResourceName(`collaboration_projects/${projectId}/${sub}/${String(r.__id)}`) }));
    for (let i = 0; i < deletes.length; i += 200) {
      await firestoreCommitWrites(deletes.slice(i, i + 200)).catch(() => null);
    }
  }
  await firestoreDeleteDoc(`collaboration_projects/${projectId}`);
  await writeModerationAudit(caller.uid, 'collaboration_project_deleted', projectId, { name: project.name || null }, 'collaboration');
  return { success: true };
}

export async function handleAddCollaborationTeamMember(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `addCollaborationTeamMember:${caller.uid}`, 30, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'team.invite');
  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  const role = typeof body.role === 'string' ? body.role.trim() : '';
  if (!userId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A userId is required.');
  if (!ROLES.has(role) || role === 'owner') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid non-owner role is required.');
  }
  await addTeamMemberInternal(projectId, userId, role, caller.uid);
  return { success: true };
}

export async function handleUpdateCollaborationMemberRole(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `updateCollaborationMemberRole:${caller.uid}`, 30, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'team.manage');
  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  const newRole = typeof body.newRole === 'string' ? body.newRole.trim() : '';
  if (userId === caller.uid) throw new GatewayHttpError(409, 'functions/failed-precondition', 'You cannot change your own role.');
  if (!userId || !ROLES.has(newRole) || newRole === 'owner') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid non-owner role is required.');
  }

  const member = await firestoreGetDoc(`collaboration_projects/${projectId}/team/${userId}`, { useAdmin: true });
  if (!member) throw new GatewayHttpError(404, 'functions/not-found', 'Team member not found.');
  if (member.role === 'owner') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'The owner role cannot be changed.');
  }
  await firestorePatchDoc(`collaboration_projects/${projectId}/team/${userId}`, {
    role: newRole,
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['role', 'updatedAt'] });
  return { success: true };
}

export async function handleRemoveCollaborationTeamMember(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `removeCollaborationTeamMember:${caller.uid}`, 30, 60);

  const { id: projectId, data: project } = await requirePermission(body.projectId, caller.uid, 'team.remove');
  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  if (!userId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A userId is required.');
  if (userId === caller.uid) throw new GatewayHttpError(409, 'functions/failed-precondition', 'You cannot remove yourself.');
  if (userId === project.ownerId) throw new GatewayHttpError(409, 'functions/failed-precondition', 'The owner cannot be removed.');

  const member = await firestoreGetDoc(`collaboration_projects/${projectId}/team/${userId}`, { useAdmin: true });
  if (!member) throw new GatewayHttpError(404, 'functions/not-found', 'Team member not found.');
  if (member.role === 'owner') throw new GatewayHttpError(409, 'functions/failed-precondition', 'The owner cannot be removed.');

  await firestoreCommitWrites([
    { delete: fullFirestoreDocResourceName(`collaboration_projects/${projectId}/team/${userId}`) },
    {
      update: {
        name: fullFirestoreDocResourceName(`collaboration_projects/${projectId}`),
        fields: encodeFirestoreFields({ updatedAt: new Date() }),
      },
      updateMask: { fieldPaths: ['updatedAt'] },
      updateTransforms: [{ fieldPath: 'memberCount', increment: { integerValue: '-1' } }],
    },
  ]);
  await writeModerationAudit(caller.uid, 'collaboration_member_removed', projectId, { targetUserId: userId }, 'collaboration');
  return { success: true };
}

export async function handleCreateCollaborationInvite(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createCollaborationInvite:${caller.uid}`, 20, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'team.invite');
  const cleanEmail = cleanText(body.email, 254).toLowerCase();
  const role = typeof body.role === 'string' ? body.role.trim() : '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid email is required.');
  }
  if (!ROLES.has(role) || role === 'owner') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid non-owner role is required.');
  }

  const inviteId = `inv_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_EXPIRY_DAYS * 86_400_000);
  await firestorePatchDoc(`collaboration_invites/${inviteId}`, {
    id: inviteId,
    projectId,
    email: cleanEmail,
    role,
    invitedBy: caller.uid,
    status: 'pending',
    createdAt: now,
    expiresAt,
  }, { useAdmin: true });
  return { inviteId };
}

export async function handleAcceptCollaborationInvite(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `acceptCollaborationInvite:${caller.uid}`, 20, 60);

  const inviteId = typeof body.inviteId === 'string' ? body.inviteId.trim() : '';
  if (!inviteId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'inviteId is required.');

  const invite = await firestoreGetDoc(`collaboration_invites/${inviteId}`, { useAdmin: true });
  if (!invite) throw new GatewayHttpError(404, 'functions/not-found', 'Invite not found.');
  if (invite.status !== 'pending') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This invite is no longer valid.');
  }

  const tokenEmail = String(caller.claims?.email || '').toLowerCase();
  if (!tokenEmail || tokenEmail !== String(invite.email || '').toLowerCase()) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This invite was issued to a different email address.');
  }
  const expMs = invite.expiresAt ? parseTimestampMs(invite.expiresAt) : NaN;
  if (Number.isFinite(expMs) && expMs > 0 && expMs < Date.now()) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This invite has expired.');
  }

  await addTeamMemberInternal(
    String(invite.projectId),
    caller.uid,
    String(invite.role || 'viewer'),
    invite.invitedBy ? String(invite.invitedBy) : null,
  );
  await firestorePatchDoc(`collaboration_invites/${inviteId}`, {
    status: 'accepted',
    acceptedAt: new Date(),
    acceptedBy: caller.uid,
  }, { useAdmin: true, fieldPaths: ['status', 'acceptedAt', 'acceptedBy'] });
  return { success: true, projectId: invite.projectId };
}

export async function handleDeclineCollaborationInvite(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `declineCollaborationInvite:${caller.uid}`, 20, 60);

  const inviteId = typeof body.inviteId === 'string' ? body.inviteId.trim() : '';
  if (!inviteId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'inviteId is required.');
  const invite = await firestoreGetDoc(`collaboration_invites/${inviteId}`, { useAdmin: true });
  if (!invite) throw new GatewayHttpError(404, 'functions/not-found', 'Invite not found.');

  const tokenEmail = String(caller.claims?.email || '').toLowerCase();
  const isInvitee = Boolean(tokenEmail && tokenEmail === String(invite.email || '').toLowerCase());
  if (invite.invitedBy !== caller.uid && !isInvitee) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot decline this invite.');
  }

  await firestorePatchDoc(`collaboration_invites/${inviteId}`, {
    status: 'declined',
    declinedAt: new Date(),
    declinedBy: caller.uid,
  }, { useAdmin: true, fieldPaths: ['status', 'declinedAt', 'declinedBy'] });
  return { success: true };
}

// ---------------------------------------------------------------------------
// Collaboration Content Versions & Review Workflow
// ---------------------------------------------------------------------------
export async function handleCreateCollaborationContent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createCollaborationContent:${caller.uid}`, 60, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'content.create');
  const versionId = `ver_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await firestorePatchDoc(`collaboration_projects/${projectId}/content/${versionId}`, {
    id: versionId,
    projectId,
    content: body.content && typeof body.content === 'object' ? body.content : {},
    createdBy: caller.uid,
    createdAt: now,
    state: REVIEW_STATES.DRAFT,
    notes: cleanText(body.notes || '', 2000),
    timestamp: Date.now(),
  }, { useAdmin: true });

  const versions = await firestoreRunQuery(`collaboration_projects/${projectId}`, {
    from: [{ collectionId: 'content' }],
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: MAX_VERSION_LOGS + 20,
  }, { useAdmin: true }).catch(() => []);
  if (versions.length > MAX_VERSION_LOGS) {
    const deletes = versions.slice(MAX_VERSION_LOGS)
      .filter((d) => d.__id)
      .map((d) => ({ delete: fullFirestoreDocResourceName(`collaboration_projects/${projectId}/content/${String(d.__id)}`) }));
    if (deletes.length > 0) await firestoreCommitWrites(deletes).catch(() => null);
  }
  return { versionId };
}

export async function handleSubmitCollaborationContentForReview(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `submitCollaborationContentForReview:${caller.uid}`, 60, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'content.edit');
  const versionId = typeof body.versionId === 'string' ? body.versionId.trim() : '';
  if (!versionId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'versionId is required.');

  const version = await firestoreGetDoc(`collaboration_projects/${projectId}/content/${versionId}`, { useAdmin: true });
  if (!version) throw new GatewayHttpError(404, 'functions/not-found', 'Content version not found.');

  await firestorePatchDoc(`collaboration_projects/${projectId}/content/${versionId}`, {
    state: REVIEW_STATES.PENDING_REVIEW,
    submittedBy: caller.uid,
    submittedAt: new Date(),
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['state', 'submittedBy', 'submittedAt', 'updatedAt'] });
  return { success: true };
}

export async function handleReviewCollaborationContent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `reviewCollaborationContent:${caller.uid}`, 60, 60);

  const { id: projectId } = await requirePermission(body.projectId, caller.uid, 'content.review');
  const versionId = typeof body.versionId === 'string' ? body.versionId.trim() : '';
  const decision = String(body.decision || '').trim();
  if (!versionId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'versionId is required.');

  const state = decision === 'approve'
    ? REVIEW_STATES.APPROVED
    : decision === 'changes_requested'
    ? REVIEW_STATES.CHANGES_REQUESTED
    : REVIEW_STATES.DRAFT;

  const version = await firestoreGetDoc(`collaboration_projects/${projectId}/content/${versionId}`, { useAdmin: true });
  if (!version) throw new GatewayHttpError(404, 'functions/not-found', 'Content version not found.');
  if (version.state !== REVIEW_STATES.PENDING_REVIEW) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This version is not awaiting review.');
  }

  await firestorePatchDoc(`collaboration_projects/${projectId}/content/${versionId}`, {
    state,
    reviewedBy: caller.uid,
    reviewedAt: new Date(),
    feedback: cleanText(body.feedback || '', 2000),
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['state', 'reviewedBy', 'reviewedAt', 'feedback', 'updatedAt'] });
  return { success: true, state };
}

export async function handlePublishCollaborationContent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `publishCollaborationContent:${caller.uid}`, 30, 60);

  const { id: projectId, data: project } = await requirePermission(body.projectId, caller.uid, 'content.publish');
  const versionId = typeof body.versionId === 'string' ? body.versionId.trim() : '';
  if (!versionId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'versionId is required.');

  const version = await firestoreGetDoc(`collaboration_projects/${projectId}/content/${versionId}`, { useAdmin: true });
  if (!version) throw new GatewayHttpError(404, 'functions/not-found', 'Content version not found.');

  const requireReview = (project.settings as { requireReview?: unknown } | undefined)?.requireReview !== false;
  if (requireReview && version.state !== REVIEW_STATES.APPROVED) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This version must be approved before it can be published.');
  }

  await firestorePatchDoc(`collaboration_projects/${projectId}/content/${versionId}`, {
    state: REVIEW_STATES.PUBLISHED,
    publishedBy: caller.uid,
    publishedAt: new Date(),
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['state', 'publishedBy', 'publishedAt', 'updatedAt'] });
  return { success: true };
}

// ---------------------------------------------------------------------------
// Brand Partnerships & Ad Authorizations
// ---------------------------------------------------------------------------
export async function handleCreateBrandPartnership(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createBrandPartnership:${caller.uid}`, 20, 60);

  const targetCreatorId = cleanText(body.creatorId || caller.uid, 128);
  const targetBrandId = cleanText(body.brandId || caller.uid, 128);
  if (targetCreatorId !== caller.uid && targetBrandId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Caller must be either the creator or brand party.');
  }
  const cleanTitle = cleanText(body.title || '', 200);
  if (!cleanTitle) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Partnership title is required.');

  const partnershipId = `bp_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const deliverables = Array.isArray(body.deliverables)
    ? body.deliverables.slice(0, 20).map((raw, idx) => {
        const d = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
        const text = cleanText(d.label || d.title || String(raw || 'Deliverable'), 160);
        return {
          id: cleanText(d.id || `del_${idx + 1}`, 64),
          label: text,
          title: text,
          completed: Boolean(d.completed),
          postId: d.postId ? cleanText(d.postId, 128) : null,
        };
      })
    : [];

  const status = targetCreatorId === caller.uid && targetBrandId === caller.uid ? 'active' : 'proposed';
  const now = new Date();
  await firestorePatchDoc(`brand_partnerships/${partnershipId}`, {
    creatorId: targetCreatorId,
    brandId: targetBrandId,
    initiatedBy: caller.uid,
    brandName: cleanText(body.brandName || 'Brand Partner', 160),
    title: cleanTitle,
    compensationCents: Math.max(0, Math.round(Number(body.compensationCents) || 0)),
    currency: String(body.currency || 'USD').toUpperCase().slice(0, 6),
    disclosureType: body.disclosureType === 'sponsored_ad' ? 'sponsored_ad' : 'paid_partnership',
    deliverables,
    status,
    createdAt: now,
    updatedAt: now,
  }, { useAdmin: true });

  return { success: true, partnershipId, status };
}

export async function handleRespondBrandPartnership(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `respondBrandPartnership:${caller.uid}`, 30, 60);

  const partnershipId = typeof body.partnershipId === 'string' ? body.partnershipId.trim() : '';
  const decision = String(body.decision || '').trim();
  const statusMap: Record<string, string> = {
    accept: 'active',
    decline: 'declined',
    complete: 'completed',
    cancel: 'cancelled',
  };
  if (!partnershipId || !statusMap[decision]) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'partnershipId and valid decision required.');
  }

  const p = await firestoreGetDoc(`brand_partnerships/${partnershipId}`, { useAdmin: true });
  if (!p) throw new GatewayHttpError(404, 'functions/not-found', 'Partnership not found.');
  if (p.creatorId !== caller.uid && p.brandId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only partnership parties can respond.');
  }

  await firestorePatchDoc(`brand_partnerships/${partnershipId}`, {
    status: statusMap[decision],
    respondedBy: caller.uid,
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['status', 'respondedBy', 'updatedAt'] });
  return { success: true, partnershipId, status: statusMap[decision] };
}

export async function handleUpdatePartnershipDeliverable(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `updatePartnershipDeliverable:${caller.uid}`, 40, 60);

  const partnershipId = typeof body.partnershipId === 'string' ? body.partnershipId.trim() : '';
  const deliverableId = typeof body.deliverableId === 'string' ? body.deliverableId.trim() : '';
  if (!partnershipId || !deliverableId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'partnershipId and deliverableId are required.');
  }

  const p = await firestoreGetDoc(`brand_partnerships/${partnershipId}`, { useAdmin: true });
  if (!p) throw new GatewayHttpError(404, 'functions/not-found', 'Partnership not found.');
  if (p.creatorId !== caller.uid && p.brandId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only partnership parties can update deliverables.');
  }

  const nextDeliverables = (Array.isArray(p.deliverables) ? p.deliverables : []).map((raw) => {
    const d = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
    if (d.id !== deliverableId) return d;
    return {
      ...d,
      completed: body.completed !== undefined ? Boolean(body.completed) : d.completed,
      postId: body.postId !== undefined && body.postId !== null ? cleanText(body.postId, 128) : (d.postId || null),
    };
  });

  await firestorePatchDoc(`brand_partnerships/${partnershipId}`, {
    deliverables: nextDeliverables,
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['deliverables', 'updatedAt'] });
  return { success: true, partnershipId, deliverables: nextDeliverables };
}

export async function handleListBrandPartnerships(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  _body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `listBrandPartnerships:${caller.uid}`, 60, 60);

  const [asCreator, asBrand] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'brand_partnerships' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 30,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'brand_partnerships' }],
      where: { fieldFilter: { field: { fieldPath: 'brandId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 30,
    }, { useAdmin: true }).catch(() => []),
  ]);

  const seen = new Map<string, Record<string, unknown>>();
  for (const d of [...asCreator, ...asBrand]) {
    if (!d.__id) continue;
    seen.set(String(d.__id), {
      id: d.__id,
      ...d,
      createdAt: toIsoSafe(d.createdAt),
      updatedAt: toIsoSafe(d.updatedAt),
    });
  }
  return { success: true, partnerships: [...seen.values()] };
}

export async function handleGrantAdAuthorization(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `grantAdAuthorization:${caller.uid}`, 20, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  if (!postId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId is required to grant ad authorization.');

  const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
  if (!post || post.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
  if (post.authorId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the post author can grant ad promotion authorization.');
  }

  const days = Math.min(Math.max(Number(body.expiresInDays) || 30, 1), 365);
  const expiresAtIso = new Date(Date.now() + days * 86_400_000).toISOString();
  const authCode = `ARV-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
  const authorizationId = `adauth_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();

  await firestorePatchDoc(`ad_authorizations/${authorizationId}`, {
    creatorId: caller.uid,
    partnerId: body.partnerId ? cleanText(body.partnerId, 128) : null,
    partnerName: cleanText(body.partnerName || 'Authorized Partner', 120),
    postId,
    authCode,
    status: 'active',
    expiresAt: expiresAtIso,
    createdAt: now,
    updatedAt: now,
  }, { useAdmin: true });

  return {
    success: true,
    authorizationId,
    authCode,
    postId,
    expiresAt: expiresAtIso,
    status: 'active',
  };
}

export async function handleRevokeAdAuthorization(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `revokeAdAuthorization:${caller.uid}`, 30, 60);

  const authorizationId = typeof body.authorizationId === 'string' ? body.authorizationId.trim() : '';
  if (!authorizationId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'authorizationId is required.');

  const authDoc = await firestoreGetDoc(`ad_authorizations/${authorizationId}`, { useAdmin: true });
  if (!authDoc) throw new GatewayHttpError(404, 'functions/not-found', 'Ad authorization not found.');
  if (authDoc.creatorId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the creator can revoke this ad authorization.');
  }

  await firestorePatchDoc(`ad_authorizations/${authorizationId}`, {
    status: 'revoked',
    revokedAt: new Date(),
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['status', 'revokedAt', 'updatedAt'] });
  return { success: true, authorizationId, status: 'revoked' };
}

export async function handleListAdAuthorizations(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  _body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `listAdAuthorizations:${caller.uid}`, 60, 60);

  const [owned, partner] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'ad_authorizations' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 50,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'ad_authorizations' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'partnerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'active' } } },
          ],
        },
      },
      limit: 50,
    }, { useAdmin: true }).catch(() => []),
  ]);

  const byId = new Map<string, Record<string, unknown>>();
  for (const d of [...owned, ...partner]) {
    if (!d.__id) continue;
    byId.set(String(d.__id), {
      id: d.__id,
      ...d,
      createdAt: toIsoSafe(d.createdAt),
      expiresAt: toIsoSafe(d.expiresAt),
    });
  }
  return { success: true, authorizations: [...byId.values()] };
}

export async function handleGetPartnershipAnalytics(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `getPartnershipAnalytics:${caller.uid}`, 40, 60);

  const partnershipId = typeof body.partnershipId === 'string' ? body.partnershipId.trim() : '';
  if (!partnershipId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'partnershipId is required.');

  const p = await firestoreGetDoc(`brand_partnerships/${partnershipId}`, { useAdmin: true });
  if (!p) throw new GatewayHttpError(404, 'functions/not-found', 'Partnership not found.');
  if (p.creatorId !== caller.uid && p.brandId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Access denied to partnership analytics.');
  }

  const postIds = (Array.isArray(p.deliverables) ? p.deliverables : [])
    .map((d) => (d && typeof d === 'object' ? (d as { postId?: unknown }).postId : null))
    .filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
    .slice(0, 10);

  const posts: Array<Record<string, unknown>> = [];
  if (postIds.length > 0) {
    const postDocs = await firestoreBatchGetDocs(postIds.map((id) => `posts/${id}`), { useAdmin: true });
    for (const id of postIds) {
      const pd = postDocs[`posts/${id}`];
      if (pd) {
        posts.push({
          postId: id,
          organicStats: pd.stats || {},
          paidStats: pd.paidStats || null,
        });
      }
    }
  }
  return { success: true, partnershipId, posts };
}

// ---------------------------------------------------------------------------
// Collaboration Milestones & Escrow
// ---------------------------------------------------------------------------
export async function handleCreateCollaborationMilestone(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createCollaborationMilestone:${caller.uid}`, 30, 60);
  if (!(await isBrandCollabsEnabled())) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Brand collaboration milestones are temporarily paused.');
  }

  const partnershipId = typeof body.partnershipId === 'string' ? body.partnershipId.trim() : '';
  const cleanTitle = cleanText(body.title || '', 160);
  const coins = Math.floor(Number(body.coinAmount));
  if (!partnershipId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'partnershipId is required.');
  if (!cleanTitle) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Milestone title is required.');
  if (!Number.isInteger(coins) || coins < 1 || coins > 1_000_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'coinAmount must be an integer between 1 and 1,000,000.');
  }

  const p = await firestoreGetDoc(`brand_partnerships/${partnershipId}`, { useAdmin: true });
  if (!p) throw new GatewayHttpError(404, 'functions/not-found', 'Partnership not found.');
  if (p.creatorId !== caller.uid && p.brandId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only partnership parties can add milestones.');
  }
  if (!['proposed', 'active'].includes(String(p.status || ''))) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Milestones can only be added to proposed or active partnerships.');
  }

  const milestoneId = `ms_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await firestorePatchDoc(`brand_partnerships/${partnershipId}/milestones/${milestoneId}`, {
    partnershipId,
    title: cleanTitle,
    deliverableId: body.deliverableId ? cleanText(body.deliverableId, 64) : null,
    coinAmount: coins,
    dueDate: body.dueDate ? toIsoSafe(body.dueDate) : null,
    sponsorId: p.brandId,
    creatorId: p.creatorId,
    createdBy: caller.uid,
    status: 'pending_funding',
    escrowId: null,
    createdAt: now,
    updatedAt: now,
  }, { useAdmin: true });

  return {
    success: true,
    milestoneId,
    partnershipId,
    status: 'pending_funding',
    coinAmount: coins,
  };
}

export async function handleFundCollaborationMilestone(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `fundCollaborationMilestone:${caller.uid}`, 20, 60);
  if (!(await isBrandCollabsEnabled())) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Brand collaboration milestones are temporarily paused.');
  }

  const partnershipId = typeof body.partnershipId === 'string' ? body.partnershipId.trim() : '';
  const milestoneId = typeof body.milestoneId === 'string' ? body.milestoneId.trim() : '';
  if (!partnershipId || !milestoneId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'partnershipId and milestoneId are required.');
  }
  const key = safeKey(body.idempotencyKey || `fund_${caller.uid}_${partnershipId}_${milestoneId}`);

  const existingIdem = await firestoreGetDoc(`idempotency_ledger/collab_fund_${key}`, { useAdmin: true }).catch(() => null);
  if (existingIdem) {
    if (existingIdem.userId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Idempotency key belongs to another user.');
    }
    return (existingIdem.result as Record<string, unknown>) || { success: true };
  }

  const [p, m, escrow] = await Promise.all([
    firestoreGetDoc(`brand_partnerships/${partnershipId}`, { useAdmin: true }),
    firestoreGetDoc(`brand_partnerships/${partnershipId}/milestones/${milestoneId}`, { useAdmin: true }),
    firestoreGetDoc(`brand_collab_escrows/${milestoneId}`, { useAdmin: true }).catch(() => null),
  ]);
  if (!p) throw new GatewayHttpError(404, 'functions/not-found', 'Partnership not found.');
  if (!m) throw new GatewayHttpError(404, 'functions/not-found', 'Milestone not found.');
  if (p.brandId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the brand sponsor can fund milestone escrow.');
  }
  if (!p.creatorId || p.creatorId === p.brandId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Sponsor and creator must be distinct accounts to fund escrow.');
  }
  if (!['proposed', 'active'].includes(String(p.status || ''))) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Cannot fund a milestone on a closed partnership.');
  }
  if (m.status === 'funded' || m.status === 'released' || escrow) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This milestone has already been funded.');
  }

  const coinAmount = Math.floor(Number(m.coinAmount) || 0);
  if (coinAmount <= 0) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Milestone coin amount is invalid.');

  const { data: spendData, error: spendError } = await supabase.rpc('arvdoul_spend_coin_allocations', {
    p_idempotency_key: `collab_fund_${key}`.slice(0, 180),
    p_uid: caller.uid,
    p_credit_uid: 'system:brand_collab_escrow',
    p_coins: coinAmount,
    p_entry_type: 'brand_collab_escrow',
    p_reference_type: 'brand_collab_milestone',
    p_reference_id: milestoneId,
    p_metadata: { partnershipId, milestoneId, creatorId: p.creatorId, sponsorId: caller.uid },
  });
  if (spendError) {
    if (spendError.message.includes('INSUFFICIENT_BALANCE') || spendError.message.includes('INSUFFICIENT_PURCHASED_ALLOCATIONS')) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient purchased coin balance to fund escrow.');
    }
    throw new GatewayHttpError(500, 'functions/internal', spendError.message);
  }

  const row = (Array.isArray(spendData) ? spendData[0] : spendData) as Record<string, unknown> | null;
  const newBalance = row?.new_balance != null ? Number(row.new_balance) : null;
  const escrowedValueMinor = Math.max(0, Math.round(Number(row?.value_minor) || 0));
  const now = new Date();
  const currency = String(p.currency || 'USD').toUpperCase();

  const out = {
    success: true,
    partnershipId,
    milestoneId,
    escrowId: milestoneId,
    status: 'funded',
    coinUnits: coinAmount,
    escrowedValueMinor,
    currency,
    newBalance,
  };

  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: fullFirestoreDocResourceName(`brand_collab_escrows/${milestoneId}`),
        fields: encodeFirestoreFields({
          partnershipId,
          milestoneId,
          sponsorId: caller.uid,
          creatorId: p.creatorId,
          coinUnits: coinAmount,
          escrowedValueMinor,
          currency,
          status: 'funded',
          idempotencyKey: key,
          coinTransactionId: row?.ledger_id ? String(row.ledger_id) : null,
          fundedAt: now,
          updatedAt: now,
        }),
      },
      currentDocument: { exists: false },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`brand_partnerships/${partnershipId}/milestones/${milestoneId}`),
        fields: encodeFirestoreFields({
          status: 'funded',
          escrowId: milestoneId,
          escrowedValueMinor,
          currency,
          fundedBy: caller.uid,
          fundedAt: now,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['status', 'escrowId', 'escrowedValueMinor', 'currency', 'fundedBy', 'fundedAt', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`brand_partnerships/${partnershipId}`),
        fields: encodeFirestoreFields({
          status: p.status === 'proposed' ? 'active' : p.status,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['status', 'updatedAt'] },
      updateTransforms: [{ fieldPath: 'fundedTotalMinor', increment: { integerValue: String(escrowedValueMinor) } }],
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`idempotency_ledger/collab_fund_${key}`),
        fields: encodeFirestoreFields({
          function: 'fundCollaborationMilestone',
          userId: caller.uid,
          result: out,
          processedAt: now,
          expireAt: new Date(Date.now() + 30 * 86_400_000),
        }),
      },
    },
  ];
  if (newBalance != null) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`users_private/${caller.uid}`),
        fields: encodeFirestoreFields({ coins: newBalance, updatedAt: now }),
      },
      updateMask: { fieldPaths: ['coins', 'updatedAt'] },
    });
  }
  await firestoreCommitWrites(writes);

  await dispatchAuthoritativeNotification(supabase, {
    recipientId: String(p.creatorId),
    type: 'brand_collab_funded',
    senderId: caller.uid,
    title: 'Milestone escrow funded',
    message: `${String(p.brandName || 'Brand partner')} funded "${String(m.title || 'Milestone')}" (${coinAmount.toLocaleString()} coins in escrow).`,
    actionUrl: '/collaboration?tab=partnerships',
    metadata: { partnershipId, milestoneId },
  }).catch(() => null);

  return out;
}

export async function handleReleaseCollaborationMilestone(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `releaseCollaborationMilestone:${caller.uid}`, 20, 60);
  if (!(await isBrandCollabsEnabled())) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Brand collaboration milestones are temporarily paused.');
  }

  const partnershipId = typeof body.partnershipId === 'string' ? body.partnershipId.trim() : '';
  const milestoneId = typeof body.milestoneId === 'string' ? body.milestoneId.trim() : '';
  if (!partnershipId || !milestoneId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'partnershipId and milestoneId are required.');
  }

  const key = safeKey(body.idempotencyKey || `rel_${caller.uid}_${partnershipId}_${milestoneId}`);
  const existingIdem = await firestoreGetDoc(`idempotency_ledger/collab_rel_${key}`, { useAdmin: true }).catch(() => null);
  if (existingIdem) {
    if (existingIdem.userId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Idempotency key belongs to another user.');
    }
    return (existingIdem.result as Record<string, unknown>) || { success: true };
  }

  const isAdmin = await checkIsAdminCaller(caller);
  const [p, m, escrow] = await Promise.all([
    firestoreGetDoc(`brand_partnerships/${partnershipId}`, { useAdmin: true }),
    firestoreGetDoc(`brand_partnerships/${partnershipId}/milestones/${milestoneId}`, { useAdmin: true }),
    firestoreGetDoc(`brand_collab_escrows/${milestoneId}`, { useAdmin: true }).catch(() => null),
  ]);
  if (!p) throw new GatewayHttpError(404, 'functions/not-found', 'Partnership not found.');
  if (!m) throw new GatewayHttpError(404, 'functions/not-found', 'Milestone not found.');
  if (!escrow) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Milestone must be funded before release.');

  if (p.brandId !== caller.uid && escrow.sponsorId !== caller.uid && !isAdmin) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the sponsor or an admin can release milestone escrow.');
  }
  if (escrow.status === 'released') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This milestone escrow has already been released.');
  }
  if (escrow.status !== 'funded') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Cannot release escrow in status "${String(escrow.status)}".`);
  }

  const grossMinor = Math.max(0, Math.round(Number(escrow.escrowedValueMinor) || 0));
  const creatorEarningsMinor = Math.round(grossMinor * 0.8);
  const platformRevenueMinor = Math.max(0, grossMinor - creatorEarningsMinor);
  const currency = String(escrow.currency || 'USD').toUpperCase();
  const creatorId = String(escrow.creatorId || '');

  await creditCreatorCashEarnings(supabase, {
    creatorUid: creatorId,
    creatorEarningsMinor,
    platformEarningsMinor: platformRevenueMinor,
    grossMinor,
    currency,
    sourceType: 'brand_collab',
    sourceId: milestoneId,
    idempotencyKey: `collab_rel_${key}`,
    metadata: { partnershipId, milestoneId, sponsorId: escrow.sponsorId, coinUnits: escrow.coinUnits },
  });

  const now = new Date();
  const out = {
    success: true,
    partnershipId,
    milestoneId,
    escrowId: milestoneId,
    status: 'released',
    creatorEarningsMinor,
    platformRevenueMinor,
    currency,
  };

  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`brand_collab_escrows/${milestoneId}`),
        fields: encodeFirestoreFields({
          status: 'released',
          releasedBy: caller.uid,
          releasedAt: now,
          creatorEarningsMinor,
          platformRevenueMinor,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['status', 'releasedBy', 'releasedAt', 'creatorEarningsMinor', 'platformRevenueMinor', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`brand_partnerships/${partnershipId}/milestones/${milestoneId}`),
        fields: encodeFirestoreFields({
          status: 'released',
          releasedBy: caller.uid,
          releasedAt: now,
          creatorEarningsMinor,
          platformRevenueMinor,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['status', 'releasedBy', 'releasedAt', 'creatorEarningsMinor', 'platformRevenueMinor', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`brand_partnerships/${partnershipId}`),
        fields: encodeFirestoreFields({ updatedAt: now }),
      },
      updateMask: { fieldPaths: ['updatedAt'] },
      updateTransforms: [{ fieldPath: 'releasedTotalMinor', increment: { integerValue: String(creatorEarningsMinor) } }],
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`idempotency_ledger/collab_rel_${key}`),
        fields: encodeFirestoreFields({
          function: 'releaseCollaborationMilestone',
          userId: caller.uid,
          result: out,
          processedAt: now,
          expireAt: new Date(Date.now() + 30 * 86_400_000),
        }),
      },
    },
  ]);

  if (isAdmin && p.brandId !== caller.uid && escrow.sponsorId !== caller.uid) {
    await writeModerationAudit(caller.uid, 'admin_release_collaboration_milestone', milestoneId, {
      partnershipId,
      creatorId,
      creatorEarningsMinor,
      currency,
    }, 'collaboration');
  }

  await dispatchAuthoritativeNotification(supabase, {
    recipientId: creatorId,
    type: 'brand_collab_released',
    senderId: caller.uid,
    title: 'Collaboration milestone released',
    message: `Escrow for "${String(m.title || 'Milestone')}" released: ${currency} ${(creatorEarningsMinor / 100).toFixed(2)} credited to pending creator earnings.`,
    actionUrl: '/creator-payout',
    metadata: { partnershipId, milestoneId },
  }).catch(() => null);

  return out;
}
