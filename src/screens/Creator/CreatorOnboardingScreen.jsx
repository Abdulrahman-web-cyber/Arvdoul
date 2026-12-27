// src/screens/Creator/CreatorOnboardingScreen.jsx
//
// Gate check (Level >= 5, good standing), category selection, server submission.

import { logger as __log } from '../../utils/Logger.js';
import { useState } from "react";
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useProfileStore } from '../../store/profileStore';
import creatorService from '../../services/creatorService';
import { LEVEL_GATES } from '../../services/levelSystemService';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { Sparkles, Link as LinkIcon, Loader2, Lock } from "lucide-react";
import { toast } from 'sonner';

const CATEGORIES = [
  'Art & Visual Design',
  'Software & Engineering',
  'Writing & Journalism',
  'Music & Audio Production',
  'Civic Leadership & Debate',
  'Gaming & Entertainment',
  'Education & Mentorship',
  'General Creation',
];

export default function CreatorOnboardingScreen() {
  const navigate = useNavigate();
  const { user, userProfile } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const storeProfile = useProfileStore((s) => s.profile);
  const { tier } = useAdaptiveMaterial();

  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  // A missing level is unknown, not Level 1 — read from profileStore, userProfile,
  // or auth user so a recently leveled-up citizen is recognized immediately.
  const resolvedLevelRaw =
    (storeProfile && (storeProfile.uid === user?.uid || storeProfile.id === user?.uid) ? storeProfile.level : null) ??
    userProfile?.level ??
    user?.level;
  const hasLevel = resolvedLevelRaw != null && Number.isFinite(Number(resolvedLevelRaw));
  const userLevel = hasLevel ? Number(resolvedLevelRaw) : 1;
  const policyStanding = storeProfile?.policyStanding || userProfile?.policyStanding || user?.policyStanding;
  const isEligible = hasLevel && userLevel >= LEVEL_GATES.creatorProfile && (!policyStanding || policyStanding === 'good');

  const [category, setCategory] = useState(CATEGORIES[0]);
  const [bio, setBio] = useState('');
  const [links, setLinks] = useState(['']);
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleAddLink = () => {
    if (links.length < 3) setLinks([...links, '']);
  };

  const handleLinkChange = (index, value) => {
    const updated = [...links];
    updated[index] = value;
    setLinks(updated);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!isEligible) {
      toast.error(`Requires Level ${LEVEL_GATES.creatorProfile} to apply.`);
      return;
    }
    if (!bio.trim()) {
      toast.error('Please provide a brief creator summary.');
      return;
    }
    if (!agreed) {
      toast.error('Please agree to the Creator Code of Integrity.');
      return;
    }

    setSubmitting(true);
    try {
      const validLinks = links.filter((l) => l.trim().length > 0);
      await creatorService.applyForCreator({
        category,
        bio: bio.trim(),
        links: validLinks,
      });

      toast.success('Creator status approved! Welcome to the Creator Collective.');
      if (user?.uid) {
        await useProfileStore.getState().refreshProfile(user.uid, user.uid).catch((e) => {
          __log.warn('Creator onboarding profile refresh failed', e?.message);
        });
      }
      navigate('/creator/dashboard');
    } catch (err) {
      toast.error(err?.message || 'Failed to submit creator application');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-material-tier={tier}
      className={`min-h-[100dvh] pb-24 transition-colors ${'arv-page'}`}
    >
      <main className="max-w-2xl mx-auto px-4 py-4 space-y-6">
        <div className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary font-medium">
          Official Arvdoul Creator Workspace &amp; Accreditation
        </div>
        {/* Gate Eligibility Notice */}
        {!isEligible ? (
          <div className={`p-6 rounded-2xl border text-center space-y-3 ${
            isDark ? 'border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]' : 'border-[var(--arv-warning)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)]'
          }`}>
            <Lock className="w-8 h-8 text-[var(--arv-warning)] mx-auto" />
            <h2 className="text-lg font-bold">Creator Application Locked</h2>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink max-w-md mx-auto">
              In accordance with Arvdoul Product Law, creator status requires authenticated platform standing.
              You must reach Level {LEVEL_GATES.creatorProfile} ({hasLevel ? `Current: Level ${userLevel}` : 'your level is not yet available'}) before applying.
            </p>
            <button
              type="button"
              onClick={() => navigate('/progress')}
              style={{ background: BRAND_GRADIENT }}
              className="min-h-[44px] px-5 py-2 text-onmedia rounded-xl text-xs font-semibold cursor-pointer"
            >
              View Progression Requirements
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Intro Card */}
            <div className={`p-6 rounded-2xl border ${isDark ? 'bg-arv-surface-raised border-white/[0.08]' : 'bg-white border-arv-line shadow-sm'}`}>
              <div className="flex items-center space-x-3">
                <div
                  style={{ background: BRAND_GRADIENT }}
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-onmedia shrink-0"
                >
                  <Sparkles className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-base font-bold">You Are Eligible to Create</h2>
                  <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                    Qualifying citizen status verified at Level {userLevel}.
                  </p>
                </div>
              </div>
            </div>

            {/* Category Selection */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary uppercase tracking-wider block">
                Primary Creative Discipline
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {CATEGORIES.map((cat) => (
                  <button
                    type="button"
                    key={cat}
                    onClick={() => setCategory(cat)}
                    style={category === cat ? { background: BRAND_GRADIENT } : undefined}
                    className={`min-h-[44px] p-3 rounded-xl border text-left text-xs font-semibold transition-colors cursor-pointer ${
                      category === cat
                        ? 'border-transparent text-onmedia shadow-sm'
                        : isDark
                        ? 'border-white/[0.08] bg-arv-surface-raised text-arv-ink-muted hover:border-white/20'
                        : 'border-arv-line bg-white text-arv-ink hover:border-arv-line'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            {/* Creator Summary Bio */}
            <div className="space-y-2">
              <label htmlFor="creator-bio" className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary uppercase tracking-wider block">
                Creator Summary &amp; Intent
              </label>
              <textarea
                id="creator-bio"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={300}
                rows={3}
                placeholder="What kinds of original works will you contribute to Arvdoul?"
                className={`w-full p-3 rounded-xl border text-sm outline-none resize-none ${
                  isDark ? 'bg-arv-surface-raised border-white/[0.1] text-onmedia focus:border-arvdoul-purple' : 'bg-white border-arv-line text-arv-ink focus:border-arvdoul-purple'
                }`}
              />
              <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary block text-right tabular-nums">
                {bio.length}/300
              </span>
            </div>

            {/* Portfolio Links */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary uppercase tracking-wider block">
                  External Proof &amp; Portfolios (Optional)
                </label>
                {links.length < 3 && (
                  <button
                    type="button"
                    onClick={handleAddLink}
                    className="min-h-[44px] px-2 text-xs text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline font-semibold cursor-pointer"
                  >
                    + Add Link
                  </button>
                )}
              </div>

              {links.map((link, idx) => (
                <div key={idx} className={`min-h-[44px] flex items-center px-3 py-2 rounded-xl border ${
                  isDark ? 'bg-arv-surface-raised border-white/[0.1]' : 'bg-white border-arv-line'
                }`}>
                  <LinkIcon className="w-4 h-4 text-arv-ink-muted mr-2 shrink-0" />
                  <input aria-label={`Portfolio link ${idx + 1}`}
                    type="url"
                    placeholder="https://..."
                    value={link}
                    onChange={(e) => handleLinkChange(idx, e.target.value)}
                    className="bg-transparent text-sm w-full outline-none"
                  />
                </div>
              ))}
            </div>

            {/* Agreement */}
            <div className={`p-4 rounded-xl border space-y-3 ${
              isDark ? 'border-white/[0.08] bg-arv-surface-raised' : 'border-arv-line bg-white'
            }`}>
              <label className="flex items-start space-x-3 cursor-pointer min-h-[44px] py-1">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  className="mt-0.5 w-5 h-5 rounded border-arv-line dark:border-white/20 text-arvdoul-purple focus:ring-arvdoul-purple shrink-0"
                />
                <span className="text-xs text-arv-ink-secondary dark:text-arv-ink leading-relaxed">
                  I agree to uphold the Arvdoul Creator Code of Integrity. I will publish original, authentic content, respect civic members, and not engage in engagement farming or manipulation.
                </span>
              </label>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={submitting}
              style={{ background: BRAND_GRADIENT }}
              className="w-full min-h-[48px] py-3 rounded-xl text-onmedia font-semibold text-sm transition-opacity hover:opacity-95 flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer shadow-lg"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Validating Credentials...</span>
                </>
              ) : (
                <span>Activate Creator Status</span>
              )}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
