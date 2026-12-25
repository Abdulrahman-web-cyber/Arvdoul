// src/screens/Admin/AdminVerificationScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect } from "react";
import { usePrompt } from '../../components/Shared/ConfirmProvider.jsx';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  CheckCircle2,
  Search,
  UserCheck,
  AlertTriangle,
  ExternalLink,
  FileText,
  Loader2,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { callFunction, FUNCTIONS, fetchAdminStatus } from '../../services/callableService.js';
import {
  CREATOR_VERIFICATION_REQUIREMENTS,
  VERIFICATION_BADGE_TYPES,
  resolveVerificationCategoryType,
} from '../../config/profileContracts.js';
import { getRankTitle } from '../../services/levelSystemService.js';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import ErrorState from '../../design-system/ErrorState.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { sanitizeExternalUrl } from '../../config/messagingContracts.js';
import { resolveMediaUrl } from '../../services/supabaseMediaClient.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const AdminVerificationScreen = () => {
  const prompt = usePrompt();
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [filter, setFilter] = useState('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [applicants, setApplicants] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [resolvedDocs, setResolvedDocs] = useState({});
  const [resolvingDocId, setResolvingDocId] = useState(null);

  useEffect(() => {
    if (!authInitialized) return;
    const loadApplications = async () => {
      setLoading(true);
      setLoadError(null);
      setDenied(false);
      try {
        const isAdmin = user?.uid
          ? await raceWithTimeout(fetchAdminStatus(), 8000, { fallback: false })
          : false;
        if (!isAdmin) {
          setDenied(true);
          setLoading(false);
          return;
        }
        const { getAdminService } = await import('../../services/adminService.js');
        const rows = await raceWithTimeout(getAdminService().listVerificationApplications(50), 10000);
        setApplicants(rows);
      } catch (err) {
        __log.warn('Failed to load verification applications:', err);
        toast.error('Could not load creator verification applications.');
        setApplicants([]);
        setLoadError('Verification applications could not be read. No decision was recorded.');
      } finally {
        setLoading(false);
      }
    };
    loadApplications();
  }, [authInitialized, user?.uid, loadNonce]);

  const decide = async (applicant, decision, reason) => {
    try {
      await callFunction(FUNCTIONS.APPLY_VERIFICATION_DECISION, {
        applicationId: applicant.id,
        decision,
        reason: reason || '',
      });
      setApplicants((prev) =>
        prev.map((a) => (a.id === applicant.id ? { ...a, status: decision } : a))
      );
      toast.success(
        decision === 'approved'
          ? `Verified badge granted to ${applicant.displayName || applicant.handle || applicant.userId}.`
          : decision === 'revoked'
            ? `Verification revoked for ${applicant.displayName || applicant.handle || applicant.userId}.`
            : `Application ${applicant.id} declined.`
      );
    } catch {
      toast.error(`Could not record the ${decision} decision.`);
    }
  };

  const handleApprove = (applicant) => decide(applicant, 'approved');

  const handleReject = async (applicant) => {
    const reason = await prompt({
      title: 'Decline verification',
      description: 'Explain why this verification request is declined.',
      placeholder: 'Reason',
      confirmText: 'Decline',
    });
    if (!reason) return;
    decide(applicant, 'rejected', reason);
  };

  const handleRevoke = async (applicant) => {
    const reason = await prompt({
      title: 'Revoke verification badge',
      description: 'Explain why this verified badge is being revoked (recorded in audit logs).',
      placeholder: 'Policy or identity reason',
      confirmText: 'Revoke Badge',
    });
    if (!reason) return;
    decide(applicant, 'revoked', reason);
  };

  const handleResolveDocument = async (applicant) => {
    const rawTarget =
      applicant?.verificationDocumentPath ||
      applicant?.documentPath ||
      applicant?.verificationDocumentUrl ||
      null;
    if (!rawTarget) return;
    setResolvingDocId(applicant.id);
    try {
      const signedUrl = await resolveMediaUrl(rawTarget, { expiresIn: 300 });
      if (!signedUrl) {
        toast.error('Could not generate a signed preview link for this document.');
        return;
      }
      setResolvedDocs((prev) => ({ ...prev, [applicant.id]: signedUrl }));
    } catch (err) {
      toast.error(err?.message || 'Failed to resolve private verification document.');
    } finally {
      setResolvingDocId(null);
    }
  };

  const filteredApplicants = applicants.filter((a) => {
    if (filter !== 'all' && a.status !== filter) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      String(a.displayName || '').toLowerCase().includes(q) ||
      String(a.handle || '').toLowerCase().includes(q) ||
      String(a.category || '').toLowerCase().includes(q)
    );
  });

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div id="admin-verification-screen" className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="Creator Verification"
        subtitle="Review credentials, citizenship standing, and grant verified creator privileges"
        actions={
          <div className="flex items-center gap-1 bg-arv-surface-inset p-1 rounded-lg">
            {['pending', 'approved', 'rejected', 'revoked', 'all'].map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setFilter(status)}
                className={`px-3 py-1 rounded-md text-xs font-semibold capitalize whitespace-nowrap shrink-0 transition cursor-pointer ${
                  filter === status
                    ? 'bg-arv-surface-raised text-arv-ink dark:text-onmedia shadow-xs'
                    : 'text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink-muted'
                }`}
              >
                {status}
              </button>
            ))}
          </div>
        }
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-arv-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              aria-label="Search creator name or handle"
              type="text"
              placeholder="Search creator name or handle..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-lg focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
            />
          </div>
          <div className="text-xs text-arv-ink-secondary font-medium tabular-nums">
            {loadError ? 'Applications unavailable' : loading ? 'Loading applicants…' : `Showing ${filteredApplicants.length} applicants`}
          </div>
        </div>

        {!loading && loadError && (
          <ErrorState
            title="Could not load verification applications"
            message={loadError}
            onRetry={() => setLoadNonce((n) => n + 1)}
          />
        )}

        {!loading && !loadError && filteredApplicants.length === 0 && (
          <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line p-12 text-center text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
            {applicants.length === 0
              ? 'No verification applications have been submitted yet.'
              : 'No applications match this filter.'}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredApplicants.map((applicant) => {
            const rawFollowers = applicant.followerCount ?? applicant.followersCount ?? null;
            const followerCount = rawFollowers == null ? null : Number(rawFollowers);
            const strikesCount = applicant.strikesCount == null ? null : Number(applicant.strikesCount);
            const emailVerified = Boolean(applicant.emailVerified);
            const phoneVerified = Boolean(applicant.phoneVerified);
            const meetsFollowers = followerCount !== null && followerCount >= CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS;
            const meetsStrikes = strikesCount !== null && strikesCount <= CREATOR_VERIFICATION_REQUIREMENTS.MAX_STRIKES;
            const meetsVerification =
              (!CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_EMAIL_VERIFIED || emailVerified) &&
              (!CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_PHONE_VERIFIED || phoneVerified);
            const isFullyEligible = meetsFollowers && meetsStrikes && meetsVerification;

            return (
              <div
                key={applicant.id}
                className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="font-semibold text-base truncate">{applicant.displayName || applicant.userId}</h3>
                        {applicant.status === 'approved' && (
                          <CheckCircle2 className="w-4 h-4 text-[var(--arv-info)] shrink-0" />
                        )}
                      </div>
                      <p className="text-xs text-arv-ink-secondary truncate">
                        {applicant.handle || applicant.userId}
                        {' · '}
                        {VERIFICATION_BADGE_TYPES[applicant.verifiedType || resolveVerificationCategoryType(applicant.category)]?.shortLabel || 'Creator'}
                        {applicant.category ? ` (${applicant.category})` : ''}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold capitalize shrink-0 ${
                        applicant.status === 'approved'
                          ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                          : applicant.status === 'rejected' || applicant.status === 'revoked'
                            ? 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                            : 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                      }`}
                    >
                      {applicant.status}
                    </span>
                  </div>

                  <div
                    className={`mb-3 px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 ${
                      isFullyEligible
                        ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_40%,transparent)] dark:text-[var(--arv-success)]'
                        : 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] dark:text-[var(--arv-warning)]'
                    }`}
                  >
                    {isFullyEligible ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                    <span>{isFullyEligible ? 'Meets every badge requirement' : 'Does not meet all badge requirements'}</span>
                  </div>

                  <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary line-clamp-2 mb-4">
                    {applicant.bio || 'No bio provided.'}
                  </p>

                  <div className="space-y-2 py-3 border-y border-arv-line dark:border-arv-line text-xs tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="text-arv-ink-secondary">Citizenship</span>
                      <span className="font-semibold text-[var(--arv-info)] dark:text-[var(--arv-info)]">
                        {applicant.citizenshipTier || (Number.isFinite(applicant.level) ? getRankTitle(applicant.level) : '—')} (Lvl {applicant.level ?? '—'})
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-arv-ink-secondary">Followers</span>
                      <span className={`font-semibold ${meetsFollowers ? 'text-[var(--arv-success)]' : 'text-[var(--arv-error)]'}`}>
                        {followerCount === null ? '—' : followerCount.toLocaleString()} {meetsFollowers ? '✓' : `(Min ${CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS.toLocaleString()})`}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-arv-ink-secondary">Policy Strikes</span>
                      <span className={`font-semibold ${meetsStrikes ? 'text-[var(--arv-success)]' : 'text-[var(--arv-error)]'}`}>
                        {strikesCount === null ? '—' : `${strikesCount} strikes ${meetsStrikes ? '✓' : '· Active Strike'}`}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-arv-ink-secondary">Identity Security</span>
                      <div className="flex items-center gap-2 font-medium">
                        <span className={emailVerified ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'}>
                          Email {emailVerified ? '✓' : '✗'}
                        </span>
                        <span aria-hidden="true" className="text-arv-ink-muted">·</span>
                        <span className={phoneVerified ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'}>
                          SMS {phoneVerified ? '✓' : '✗'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {(() => {
                    const safePortfolioUrl = sanitizeExternalUrl(applicant.portfolioUrl || applicant.portfolioLink);
                    const hasPrivateDoc = Boolean(
                      applicant.verificationDocumentPath ||
                      applicant.documentPath ||
                      applicant.verificationDocumentUrl
                    );
                    const signedDocUrl = resolvedDocs[applicant.id] || null;

                    return (
                      <div className="flex flex-wrap items-center gap-3 mt-3">
                        {safePortfolioUrl && (
                          <a
                            href={safePortfolioUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-[var(--arv-info)] dark:text-[var(--arv-info)] hover:underline"
                          >
                            <span>View Portfolio</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {hasPrivateDoc && (
                          signedDocUrl ? (
                            <a
                              href={signedDocUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--arv-success)] dark:text-[var(--arv-success)] hover:underline"
                            >
                              <FileText className="w-3 h-3" />
                              <span>Open Signed Credential</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleResolveDocument(applicant)}
                              disabled={resolvingDocId === applicant.id}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline cursor-pointer disabled:opacity-50"
                            >
                              {resolvingDocId === applicant.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <FileText className="w-3 h-3" />
                              )}
                              <span>Inspect Private Document</span>
                            </button>
                          )
                        )}
                      </div>
                    );
                  })()}
                </div>

                {applicant.status === 'pending' ? (
                  <div className="flex items-center gap-2 pt-2">
                    <button
                      id={`approve-${applicant.id}`}
                      type="button"
                      onClick={() => handleApprove(applicant)}
                      className="flex-1 py-2 text-xs font-semibold bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-lg transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <UserCheck className="w-4 h-4" />
                      Grant Badge
                    </button>
                    <button
                      id={`reject-${applicant.id}`}
                      type="button"
                      onClick={() => handleReject(applicant)}
                      className="px-3 py-2 text-xs font-semibold bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-arv-ink hover:text-[var(--arv-error)] dark:bg-arv-surface-raised dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] dark:text-arv-ink rounded-lg transition cursor-pointer"
                    >
                      Decline
                    </button>
                  </div>
                ) : applicant.status === 'approved' ? (
                  <div className="flex items-center justify-between gap-2 pt-2">
                    <span className="text-xs text-arv-ink-muted capitalize">
                      Decision: {applicant.status}
                    </span>
                    <button
                      id={`revoke-${applicant.id}`}
                      type="button"
                      onClick={() => handleRevoke(applicant)}
                      className="px-3 py-1.5 text-xs font-semibold bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] dark:bg-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_70%,transparent)] dark:text-[var(--arv-error)] rounded-lg transition cursor-pointer"
                    >
                      Revoke Badge
                    </button>
                  </div>
                ) : (
                  <div className="pt-2 text-xs text-arv-ink-muted text-center capitalize">
                    Decision recorded: {applicant.status}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default AdminVerificationScreen;
