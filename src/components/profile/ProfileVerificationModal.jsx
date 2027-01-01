/**
 * Production-grade Verification Modal for Arvdoul Profile Screens.
 *
 * Supports two distinct modes:
 * 1. Verified Account Info: When the user is already verified, displays authentication seal,
 *    civic credential standing, verified badge, and official trust guarantees.
 * 2. Verification Application: When unverified, explains the verification standards,
 *    evaluates requirement checklist (CREATOR_VERIFICATION_REQUIREMENTS), checks for pending
 *    application, and allows the creator to submit an application to creator_verifications.
 *
 * @component
 */
import { logger as __log } from '../../utils/Logger.js';

import { memo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { X, BadgeCheck, ShieldCheck, CheckCircle2, Clock, Sparkles, AlertCircle, Send, Loader2, Lock, Upload, FileText, Trash2 } from "lucide-react";
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { getUserService } from '../../services/userService';
import { storageService } from '../../services/storageService.js';
import { pickDisplayName, pickHandle } from '../../services/profileReadModel.js';
import { CREATOR_VERIFICATION_REQUIREMENTS, getVerificationBadgeMeta } from '../../config/profileContracts.js';
import { LEVEL_GATES, XP_RULES } from '../../shared/levelConfig.cjs';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const CATEGORIES = [
  'Content Creator / Artist',
  'Musician / Audio Producer',
  'Developer / Technologist',
  'Civic / Community Leader',
  'Journalist / Public Figure',
  'Entrepreneur / Business',
  'Other Notable Entity'
];

export const ProfileVerificationModal = memo(({
  isOpen,
  onClose,
  isVerified = false,
  profile = {},
  isOwner = false,
  theme = 'light',
  onVerificationSubmitted
}) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  const userId = profile?.id || profile?.uid;

  const [category, setCategory] = useState(CATEGORIES[0]);
  const [statement, setStatement] = useState('');
  const [portfolioLink, setPortfolioLink] = useState(profile?.website || '');
  const [pendingApplication, setPendingApplication] = useState(null);
  const [loadingApp, setLoadingApp] = useState(false);
  const [appLoadError, setAppLoadError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [verificationFile, setVerificationFile] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: isOpen,
    onClose: () => { if (!submitting) onClose?.(); },
  });

  // Load existing application if unverified and isOwner
  useEffect(() => {
    if (!isOpen || isVerified || !isOwner || !userId) return;
    let active = true;
    const fetchStatus = async () => {
      setLoadingApp(true);
      setAppLoadError(null);
      try {
        const userService = getUserService();
        const app = await userService.getVerificationApplication(userId);
        if (active) setPendingApplication(app);
      } catch (err) {
        __log.warn('Failed to load application status:', err);
        // An unread status is not "no application": hide the form so a creator
        // cannot submit a duplicate while the real status is unknown.
        if (active) setAppLoadError(err?.message || 'Could not check your application status.');
      } finally {
        if (active) setLoadingApp(false);
      }
    };
    fetchStatus();
    return () => { active = false; };
  }, [isOpen, isVerified, isOwner, userId]);

  if (!isOpen) return null;

  const userLevel = typeof profile?.level === 'number' ? profile.level : null;
  // Threshold comes from the shared level config; never restate the literal.
  const requiredLevel = LEVEL_GATES.verifiedPriority;
  const isLevelEligible = userLevel !== null && requiredLevel != null && userLevel >= requiredLevel;
  // An unknown level is "Unranked" with no measurable progress toward the
  // target; a genuine (but low) level gets the 5% sliver for visibility.
  const standingProgress = userLevel !== null && requiredLevel
    ? Math.min(100, Math.max(5, (userLevel / requiredLevel) * 100))
    : 0;

  // The applicant sees the same requirements the admin queue enforces, derived
  // from the shared contract (a restated "1,000 followers" literal would drift).
  // A criterion whose value the applicant cannot know (policy strikes, phone
  // verification) is listed as a requirement without claiming a status.
  // An absent follower count is unknown, not 0: the checklist must not claim
  // the applicant has "0 so far" (or pass the gate) before the profile loads.
  const rawFollowers = profile?.followerCount ?? profile?.followersCount ?? null;
  const followerCount = rawFollowers == null ? null : Number(rawFollowers);
  const meetsFollowers = followerCount !== null && followerCount >= CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS;
  const checklist = [
    {
      key: 'level',
      label: `Reach Level ${requiredLevel}`,
      met: isLevelEligible,
    },
    {
      key: 'followers',
      label: `${CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS.toLocaleString()}+ followers`,
      met: meetsFollowers,
      detail: followerCount === null ? 'count unavailable' : `${followerCount.toLocaleString()} so far`,
    },
    {
      key: 'strikes',
      label: 'No active policy strikes',
      met: null,
    },
    ...(CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_EMAIL_VERIFIED
      ? [{ key: 'email', label: 'Email verified', met: Boolean(profile?.emailVerified) }]
      : []),
    ...(CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_PHONE_VERIFIED
      ? [{ key: 'phone', label: 'Phone verified', met: Boolean(profile?.phoneVerified) }]
      : []),
  ];

  const handleVerificationFileChange = (e) => {
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Supporting document must be 10 MB or smaller.');
      return;
    }
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
    if (file.type && !allowed.includes(file.type.toLowerCase())) {
      toast.error('Please upload a JPG, PNG, WebP, or PDF document.');
      return;
    }
    setVerificationFile(file);
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (submitting) return;

    if (!statement.trim() || statement.trim().length < 20) {
      toast.error('Please provide a brief statement (at least 20 characters) explaining your creator identity or public work.');
      return;
    }

    setSubmitting(true);
    setUploadProgress(0);
    const toastId = toast.loading('Submitting verification application...');
    let uploadedDocPath = null;

    try {
      if (verificationFile) {
        const uploadRes = await storageService.uploadVerificationDocument(verificationFile, userId, {
          onProgress: (pct) => {
            const numeric = typeof pct === 'number' ? pct : Number(pct?.progress ?? 0);
            setUploadProgress(Math.min(100, Math.max(0, Math.round(Number.isFinite(numeric) ? numeric : 0))));
          },
        });
        uploadedDocPath = uploadRes?.storagePath || uploadRes?.path || null;
        if (!uploadedDocPath) {
          throw new Error('Could not upload verification document.');
        }
      }

      const userService = getUserService();
      const res = await userService.submitVerificationApplication(userId, {
        applicantName: pickDisplayName([profile.displayName, profile.name], { fallback: null }) || `user ${String(userId).slice(0, 6)}`,
        username: profile.username || '',
        category,
        reason: statement.trim(),
        portfolioLink: portfolioLink.trim(),
        verificationDocumentPath: uploadedDocPath,
        verificationDocumentMime: verificationFile?.type || null,
        verificationDocumentName: verificationFile?.name || null,
        followerCount,
        level: typeof profile.level === 'number' ? profile.level : 0,
      });

      if (res.success) {
        toast.success('Application submitted successfully! Our verification council will review it.', { id: toastId });
        setPendingApplication({
          status: 'pending',
          category,
          reason: statement.trim(),
          verificationDocumentPath: uploadedDocPath,
          submittedAt: new Date()
        });
        setVerificationFile(null);
        onVerificationSubmitted?.();
      } else {
        if (uploadedDocPath) {
          await storageService.rollbackUpload(uploadedDocPath).catch((rollbackErr) => {
            __log.warn('Verification doc rollback failed:', rollbackErr?.message || rollbackErr);
          });
        }
        toast.error(res.error || 'Failed to submit application', { id: toastId });
      }
    } catch (err) {
      if (uploadedDocPath) {
        await storageService.rollbackUpload(uploadedDocPath).catch((rollbackErr) => {
          __log.warn('Verification doc rollback failed:', rollbackErr?.message || rollbackErr);
        });
      }
      toast.error(err?.message || 'Failed to submit application', { id: toastId });
    } finally {
      setSubmitting(false);
      setUploadProgress(0);
    }
  };

  const modal = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 pt-20 pb-24 sm:p-4 arv-media-overlay animate-in fade-in duration-200"
      onClick={() => !submitting && onClose?.()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="verification-modal-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative w-full max-w-lg rounded-2xl sm:rounded-3xl border shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-11rem)] sm:max-h-[90dvh]",
          isDark
            ? "bg-[color-mix(in_srgb,var(--arv-canvas)_88%,transparent)] backdrop-blur border-white/[0.10] text-onmedia shadow-[inset_0_1px_0_rgba(255,255,255,0.10),0_14px_40px_rgba(3,7,27,0.55)]"
            : "bg-white border-arv-line text-arv-ink"
        )}
      >
        {/* Header */}
        <div className={cn(
          "px-6 py-4 border-b flex items-center justify-between shrink-0",
          isDark ? "border-white/10 bg-white/[0.02]" : "border-arv-line bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_50%,transparent)]"
        )}>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center">
              <BadgeCheck className="w-5 h-5 fill-[var(--arv-brand-violet)] text-onmedia" />
            </div>
            <div>
              <h2 id="verification-modal-title" className="text-base font-bold leading-tight">
                {isVerified ? 'Verified Account' : 'Creator Verification'}
              </h2>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                {isVerified ? 'Authentic Identity & Trust Seal' : 'Arvdoul Trust & Authenticity Seal'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-arv-ink-muted hover:text-arv-ink dark:hover:text-onmedia transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 text-sm">
          {isVerified ? (
            /* Mode 1: Already Verified */
            <div className="space-y-4 text-center py-4">
              <div className="relative mx-auto w-20 h-20 rounded-full p-[3px] bg-arvdoul-gradient shadow-sm flex items-center justify-center">
                <div className={cn("w-full h-full rounded-full flex items-center justify-center", isDark ? "bg-arv-canvas" : "bg-white")}>
                  <BadgeCheck className="w-10 h-10 fill-arvdoul-purple text-onmedia" />
                </div>
                <div className="absolute -top-1 -right-1 text-arvdoul-glow-cyan">
                  <Sparkles className="w-6 h-6 fill-arvdoul-glow-cyan" />
                </div>
              </div>

              <div>
                <h3 className="text-lg font-black text-arv-ink dark:text-onmedia">
                  {pickDisplayName([profile.displayName, profile.name], { fallback: null }) || `user ${String(userId || '').slice(0, 6)}`}
                </h3>
                <p className="text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]">
                  @{pickHandle([profile.username, profile.handle]) || '—'} • {getVerificationBadgeMeta(profile).label}
                </p>
              </div>

              <div className={cn(
                "p-4 rounded-2xl border text-left space-y-2.5",
                isDark ? "bg-white/[0.03] border-white/10" : "bg-[color-mix(in_srgb,var(--arv-surface-selected)_50%,transparent)] border-[var(--arv-brand-violet)]"
              )}>
                <div className="flex items-center gap-2 text-xs font-bold text-arv-ink dark:text-arv-ink">
                  <ShieldCheck className="w-4 h-4 text-[var(--arv-success)]" />
                  <span>{getVerificationBadgeMeta(profile).label}</span>
                </div>
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink leading-relaxed">
                  {getVerificationBadgeMeta(profile).description} Arvdoul has reviewed this creator/account application against platform standards, not as a government-issued identity document.
                </p>
              </div>

              <button
                type="button"
                onClick={onClose}
                style={{ background: BRAND_GRADIENT }}
                className="w-full py-2.5 min-h-[44px] rounded-xl hover:opacity-95 text-onmedia font-bold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Close
              </button>
            </div>
          ) : (
            /* Mode 2: Unverified Application */
            <>
              {loadingApp ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-arv-ink-muted">
                  <Loader2 className="w-6 h-6 animate-spin text-[var(--arv-brand-violet)]" />
                  <span className="text-xs">Checking application status...</span>
                </div>
              ) : appLoadError ? (
                <div role="alert" className="space-y-4 text-center py-6">
                  <div className="w-16 h-16 rounded-2xl bg-[color-mix(in_srgb,var(--arv-danger)_10%,transparent)] text-[var(--arv-danger)] flex items-center justify-center mx-auto">
                    <AlertCircle className="w-8 h-8" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-arv-ink dark:text-onmedia">
                      Application status unavailable
                    </h3>
                    <p className="text-xs text-arv-ink-secondary mt-1 max-w-sm mx-auto">
                      We could not check your verification status. Close this dialog and try again; do not submit a second application.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full py-2.5 min-h-[44px] rounded-xl hover:opacity-95 text-onmedia font-bold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Close
                  </button>
                </div>
              ) : pendingApplication?.status === 'pending' ? (
                /* Already Pending Application */
                <div className="space-y-4 text-center py-4">
                  <div className="w-16 h-16 rounded-2xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] flex items-center justify-center mx-auto">
                    <Clock className="w-8 h-8" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-arv-ink dark:text-onmedia">
                      Application Under Review
                    </h3>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1 max-w-sm mx-auto">
                      Your verification request has been received and is currently being reviewed by the Arvdoul council.
                    </p>
                  </div>

                  <div className={cn(
                    "p-3.5 rounded-xl border text-left text-xs space-y-1.5",
                    isDark ? "bg-white/[0.03] border-white/10" : "bg-arv-canvas-elevated border-arv-line"
                  )}>
                    <div className="text-[11px] text-arv-ink-muted font-semibold">Submitted Category</div>
                    <div className="font-bold">{pendingApplication.category || '—'}</div>
                    {pendingApplication.reason && (
                      <>
                        <div className="text-[11px] text-arv-ink-muted font-semibold pt-1">Statement</div>
                        <div className="text-arv-ink-secondary dark:text-arv-ink line-clamp-3">{pendingApplication.reason}</div>
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={onClose}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full py-2.5 min-h-[44px] rounded-xl hover:opacity-95 text-onmedia font-bold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Got It
                  </button>
                </div>
              ) : !isLevelEligible ? (
                /* Level Requirement Not Met */
                <div className="space-y-4 text-center py-4">
                  <div className="w-16 h-16 rounded-2xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center mx-auto">
                    <Lock className="w-8 h-8 text-[var(--arv-brand-violet)]" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-arv-ink dark:text-onmedia">
                      Level {requiredLevel} Required
                    </h3>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1 max-w-sm mx-auto">
                      Arvdoul creator verification unlocks once your account reaches Level {requiredLevel} standing.
                    </p>
                  </div>

                  <div className={cn(
                    "p-4 rounded-2xl border text-left space-y-3",
                    isDark ? "bg-white/[0.03] border-white/10" : "bg-[color-mix(in_srgb,var(--arv-surface-selected)_50%,transparent)] border-[var(--arv-brand-violet)]"
                  )}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-arv-ink dark:text-arv-ink">Your Standing:</span>
                      <span className="font-black text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]">
                        {userLevel !== null ? `Level ${userLevel}` : 'Unranked'}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="w-full bg-arv-surface-secondary dark:bg-white/10 h-2 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{ width: `${standingProgress}%`, background: BRAND_GRADIENT }}
                        />
                      </div>
                      <div className="flex justify-between text-[10px] text-arv-ink-muted font-medium">
                        <span>{userLevel !== null ? `Level ${userLevel}` : 'Unranked'}</span>
                        <span>Level {requiredLevel} Target</span>
                      </div>
                    </div>

                    <div className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary space-y-1 pt-1 border-t border-arv-line dark:border-white/5">
                      <div className="font-bold text-arv-ink dark:text-arv-ink">How to level up:</div>
                      <p>Share posts (+{XP_RULES.post_created.xp} XP), receive likes and comments, stream (+{XP_RULES.live_minute.xp} XP/min), and build community trust.</p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onClose}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full py-2.5 min-h-[44px] rounded-xl hover:opacity-95 text-onmedia font-bold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Got It
                  </button>
                </div>
              ) : (
                /* New Application Form */
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className={cn(
                    "p-3.5 rounded-xl border text-xs space-y-2",
                    isDark ? "bg-white/[0.03] border-white/10" : "bg-arv-canvas-elevated border-arv-line"
                  )}>
                    <div className="font-bold flex items-center gap-1.5 text-arv-ink dark:text-arv-ink">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />
                      <span>Verification Standards</span>
                    </div>
                    <ul className="space-y-1.5 text-arv-ink-secondary dark:text-arv-ink-secondary text-[11px]">
                      {checklist.map((item) => (
                        <li key={item.key} className="flex items-center gap-1.5">
                          {item.met === true ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)] shrink-0" />
                          ) : item.met === false ? (
                            <AlertCircle className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" />
                          ) : (
                            <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center text-arv-ink-muted">•</span>
                          )}
                          <span className={item.met === false ? 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]' : ''}>
                            {item.label}
                          </span>
                          {item.detail && (
                            <span className="text-arv-ink-muted">({item.detail})</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Category Picker */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-arv-ink dark:text-arv-ink">
                      Creator Category
                    </label>
                    <select aria-label="Creator Category"
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className={cn(
                        "w-full px-3 py-2 rounded-xl text-xs border outline-none transition cursor-pointer",
                        isDark
                          ? "bg-[var(--arv-bg-dark)] border-white/10 text-onmedia focus:border-[var(--arv-brand-violet)]"
                          : "bg-white border-arv-line text-arv-ink focus:border-[var(--arv-brand-violet)]"
                      )}
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c} className={isDark ? "bg-[var(--arv-bg-dark)]" : "bg-white"}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Public Link / Portfolio */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-arv-ink dark:text-arv-ink">
                      Portfolio or Notable Work Link
                    </label>
                    <input aria-label="https://yourportfolio.com or social link"
                      type="url"
                      value={portfolioLink}
                      onChange={(e) => setPortfolioLink(e.target.value)}
                      placeholder="https://yourportfolio.com or social link"
                      className={cn(
                        "w-full px-3 py-2 rounded-xl text-xs border outline-none transition",
                        isDark
                          ? "bg-[var(--arv-bg-dark)] border-white/10 text-onmedia focus:border-[var(--arv-brand-violet)]"
                          : "bg-white border-arv-line text-arv-ink focus:border-[var(--arv-brand-violet)]"
                      )}
                    />
                  </div>

                  {/* Identity Statement */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-arv-ink dark:text-arv-ink">
                        Identity &amp; Relevance Statement
                      </label>
                      <span className="text-[10px] text-arv-ink-muted">
                        {statement.length}/500
                      </span>
                    </div>
                    <textarea aria-label="Describe your public creative work, brand, or contribution to the community..."
                      rows={3}
                      value={statement}
                      onChange={(e) => setStatement(e.target.value.slice(0, 500))}
                      placeholder="Describe your public creative work, brand, or contribution to the community..."
                      className={cn(
                        "w-full px-3 py-2 rounded-xl text-xs border outline-none transition resize-none",
                        isDark
                          ? "bg-[var(--arv-bg-dark)] border-white/10 text-onmedia focus:border-[var(--arv-brand-violet)]"
                          : "bg-white border-arv-line text-arv-ink focus:border-[var(--arv-brand-violet)]"
                      )}
                    />
                  </div>

                  {/* Supporting Verification Document (Private bucket) */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-arv-ink dark:text-arv-ink">
                        Supporting Document (Optional)
                      </label>
                      <span className="text-[10px] text-arv-ink-muted">
                        Private · PDF/JPG/PNG/WebP · Max 10 MB
                      </span>
                    </div>
                    {verificationFile ? (
                      <div className={cn(
                        "flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs",
                        isDark ? "bg-[var(--arv-bg-dark)] border-white/10 text-arv-ink-muted" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                      )}>
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-[var(--arv-brand-violet)] shrink-0" />
                          <span className="truncate font-medium">{verificationFile.name}</span>
                          {submitting && uploadProgress > 0 && (
                            <span className="text-[10px] text-[var(--arv-brand-violet)] shrink-0 tabular-nums">
                              {uploadProgress}%
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => setVerificationFile(null)}
                          className="p-1 text-arv-ink-muted hover:text-[var(--arv-error)] transition cursor-pointer disabled:opacity-40"
                          aria-label="Remove verification document"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <label className={cn(
                        "flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-dashed text-xs font-medium cursor-pointer transition",
                        isDark
                          ? "border-white/15 bg-white/[0.02] hover:bg-white/[0.05] text-arv-ink-muted"
                          : "border-arv-line bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_70%,transparent)] hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary"
                      )}>
                        <Upload className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                        <span>Attach ID, press accreditation, or official proof</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,application/pdf"
                          onChange={handleVerificationFileChange}
                          disabled={submitting}
                          className="sr-only"
                        />
                      </label>
                    )}
                  </div>

                  <div className="pt-2 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={onClose}
                      disabled={submitting}
                      className={cn(
                        "flex-1 py-2.5 min-h-[44px] rounded-xl text-xs font-bold border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        isDark
                          ? "border-white/10 hover:bg-white/5 text-arv-ink-muted"
                          : "border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink"
                      )}
                    >
                      Cancel
                    </button>

                    <button
                      type="submit"
                      disabled={submitting || !statement.trim() || Boolean(appLoadError)}
                      style={{ background: BRAND_GRADIENT }}
                      className="flex-1 py-2.5 min-h-[44px] rounded-xl hover:opacity-95 text-onmedia font-bold text-xs transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Submitting...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          <span>Submit Request</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

ProfileVerificationModal.displayName = 'ProfileVerificationModal';
export default ProfileVerificationModal;
