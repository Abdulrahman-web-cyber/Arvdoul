// src/components/profile/ProfileReferralCard.jsx
//
// Owner-facing referral activity. Counts are read from the server-authoritative
// lifecycle aggregate; an invite open is never counted as a referral.
import { useCallback, useEffect, useState } from 'react';
import { Copy, Link2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { ensureReferralCode, buildReferralLink, getMyReferralSummary } from '../../services/referralService.js';
import { shareUrl } from '../../utils/shareUtils.js';
import { logIgnored } from '../../utils/logIgnored.js';

function valueOrUnavailable(value) {
  if (value == null || value === '') return '—';
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString() : '—';
}

export default function ProfileReferralCard({ profile, uid }) {
  const [summary, setSummary] = useState(null);
  const [code, setCode] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    if (!uid) return;
    setLoading(true);
    setError(false);
    try {
      const [nextSummary, nextCode] = await Promise.all([
        getMyReferralSummary(),
        ensureReferralCode(uid),
      ]);
      setSummary(nextSummary);
      setCode(nextCode);
      if (!nextSummary && !nextCode) setError(true);
    } catch (err) {
      logIgnored('src/components/profile/ProfileReferralCard.jsx:load')(err);
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    load();
  }, [load]);

  const handleShare = useCallback(async () => {
    try {
      const target = profile?.uid ? profile : { uid };
      const resolvedCode = code || await ensureReferralCode(uid);
      const result = await shareUrl(buildReferralLink(target, { code: resolvedCode }), {
        title: 'Join me on Arvdoul',
        text: 'Create your Arvdoul account with my invite link.',
      });
      if (result?.copied) toast.success('Invite link copied to clipboard!');
    } catch (err) {
      logIgnored('src/components/profile/ProfileReferralCard.jsx:share')(err);
      toast.error('Could not share the invite link.');
    }
  }, [code, profile, uid]);

  if (!uid) return null;

  return (
    <section aria-label="Referral activity" className="arv-surface-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-arv-surface-inset flex items-center justify-center shrink-0">
            <Users className="w-4 h-4 text-arv-ink-secondary" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-arv-ink">Invites & referrals</h2>
            <p className="text-xs text-arv-ink-secondary mt-0.5">
              {code ? <>Your code: <span className="font-mono font-semibold text-arv-ink">{code}</span></> : 'Your invite code is unavailable right now.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleShare}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-arv-line text-xs font-medium text-arv-ink hover:bg-arv-surface-inset"
        >
          {code ? <Link2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
          Share invite
        </button>
      </div>

      {loading ? (
        <p className="text-xs text-arv-ink-secondary mt-3" aria-live="polite">Loading referral activity…</p>
      ) : error ? (
        <p className="text-xs text-arv-ink-secondary mt-3" role="status">Referral activity is unavailable.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 mt-3" aria-live="polite">
          <div>
            <p className="text-lg font-bold text-arv-ink">{valueOrUnavailable(summary?.attributed)}</p>
            <p className="text-[11px] text-arv-ink-secondary">Attributed</p>
          </div>
          <div>
            <p className="text-lg font-bold text-arv-ink">{valueOrUnavailable(summary?.activated)}</p>
            <p className="text-[11px] text-arv-ink-secondary">Activated</p>
          </div>
          <div>
            <p className="text-lg font-bold text-arv-ink">{valueOrUnavailable(summary?.retained)}</p>
            <p className="text-[11px] text-arv-ink-secondary">Retained D7+</p>
          </div>
        </div>
      )}
    </section>
  );
}
