// src/screens/Admin/AdminCommunityManagementScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect } from "react";
import { usePrompt } from '../../components/Shared/ConfirmProvider.jsx';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Search, CheckCircle2, Lock, Globe, Flag } from "lucide-react";
import { useAuth } from '../../context/AuthContext';
import { callFunction, FUNCTIONS, fetchAdminStatus } from '../../services/callableService.js';
import { unknownNumber } from '../../lib/unknownNumber.js';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import ErrorState from '../../design-system/ErrorState.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const AdminCommunityManagementScreen = () => {
  const prompt = usePrompt();
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [privacyFilter, setPrivacyFilter] = useState('all');
  const [communities, setCommunities] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [loadNonce, setLoadNonce] = useState(0);

  useEffect(() => {
    if (!authInitialized) return;
    const loadCommunities = async () => {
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
        const res = await raceWithTimeout(
          callFunction(FUNCTIONS.ADMIN_LIST_COMMUNITIES, { limit: 50 }),
          10000
        );
        setCommunities(Array.isArray(res?.communities) ? res.communities : []);
      } catch (err) {
        __log.warn('Failed to load community directory:', err);
        toast.error('Could not load the community directory.');
        setCommunities([]);
        setLoadError('The community directory could not be read. No community was changed.');
      } finally {
        setLoading(false);
      }
    };
    loadCommunities();
  }, [authInitialized, user?.uid, loadNonce]);

  const handleToggleVerified = async (comm) => {
    const newStatus = !comm.isVerified;
    try {
      await callFunction(FUNCTIONS.ADMIN_SET_COMMUNITY_VERIFIED, {
        communityId: comm.id,
        verified: newStatus,
      });
      setCommunities((prev) =>
        prev.map((c) => (c.id === comm.id ? { ...c, isVerified: newStatus } : c))
      );
      toast.success(`Community "${comm.name || comm.id}" marked as ${newStatus ? 'verified' : 'unverified'}`);
    } catch {
      toast.error('Could not update community verification.');
    }
  };

  const handleIssueStrike = async (comm) => {
    const reason = await prompt({
      title: 'Issue policy strike',
      description: `Strike "${comm.name || comm.id}" for a guideline breach.`,
      placeholder: 'Describe the breach',
      confirmText: 'Issue strike',
    });
    if (!reason) return;
    try {
      await callFunction(FUNCTIONS.ADMIN_ISSUE_COMMUNITY_STRIKE, {
        communityId: comm.id,
        reason,
      });
      setCommunities((prev) =>
        prev.map((c) => (c.id === comm.id ? { ...c, strikesCount: (c.strikesCount || 0) + 1 } : c))
      );
      toast.warning(`Strike issued to "${comm.name || comm.id}".`);
    } catch {
      toast.error('Could not issue the strike.');
    }
  };

  const filtered = communities.filter((c) => {
    if (privacyFilter !== 'all' && c.privacy !== privacyFilter) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      String(c.name || '').toLowerCase().includes(q) ||
      String(c.slug || '').toLowerCase().includes(q) ||
      String(c.ownerHandle || c.ownerId || '').toLowerCase().includes(q)
    );
  });

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div id="admin-communities-screen" className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="Community Governance"
        subtitle="Hub verification, policy adherence, member health, and community strike records"
        actions={
          <div className="flex items-center gap-1 bg-arv-surface-inset p-1 rounded-lg">
            {['all', 'public', 'private'].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPrivacyFilter(p)}
                className={`px-3 py-1 rounded-md text-xs font-semibold capitalize transition whitespace-nowrap shrink-0 cursor-pointer ${
                  privacyFilter === p
                    ? 'bg-arv-surface-raised text-arv-ink dark:text-onmedia shadow-xs'
                    : 'text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink-muted'
                }`}
              >
                {p}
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
              aria-label="Search community name, slug, or creator"
              type="text"
              placeholder="Search community name, slug, or creator..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-lg focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
            />
          </div>
          <div className="text-xs text-arv-ink-secondary font-medium tabular-nums">
            {loadError ? 'Directory unavailable' : loading ? 'Loading communities…' : `${filtered.length} communities listed`}
          </div>
        </div>

        {!loading && loadError && (
          <ErrorState
            title="Could not load the community directory"
            message={loadError}
            onRetry={() => setLoadNonce((n) => n + 1)}
          />
        )}

        {!loading && !loadError && filtered.length === 0 && (
          <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line p-12 text-center text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
            {communities.length === 0
              ? 'No communities have been created yet.'
              : 'No communities match this filter.'}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((comm) => (
            <div
              key={comm.id}
              className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-start justify-between gap-4 mb-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-base text-arv-ink dark:text-onmedia truncate">{comm.name || comm.id}</h3>
                      {comm.isVerified && (
                        <CheckCircle2 className="w-4 h-4 text-[var(--arv-info)] shrink-0" aria-label="Verified community" />
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5">
                      <span className="font-mono">c/{comm.slug || comm.id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 capitalize">
                        {comm.privacy === 'public' ? <Globe className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                        {comm.privacy || 'public'}
                      </span>
                    </div>
                  </div>
                </div>

                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary line-clamp-2 mb-4">
                  {comm.description || 'No description provided.'}
                </p>

                <div className="grid grid-cols-3 gap-3 py-3 border-y border-arv-line dark:border-arv-line text-xs tabular-nums">
                  <div>
                    <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">Members</span>
                    <div className="font-semibold text-arv-ink dark:text-onmedia mt-0.5">
                      {(() => { const v = comm.stats?.memberCount ?? comm.memberCount; return typeof v === 'number' ? v.toLocaleString() : '—'; })()}
                    </div>
                  </div>
                  <div>
                    <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">Posts</span>
                    <div className="font-semibold text-arv-ink dark:text-onmedia mt-0.5">
                      {(() => { const v = comm.stats?.postCount ?? comm.postCount; return typeof v === 'number' ? v.toLocaleString() : '—'; })()}
                    </div>
                  </div>
                  <div>
                    <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">Strikes</span>
                    <div className={`font-semibold mt-0.5 ${Number(comm.strikesCount) > 0 ? 'text-[var(--arv-error)]' : 'text-[var(--arv-success)] dark:text-[var(--arv-success)]'}`}>
                      {unknownNumber(comm.strikesCount) ?? '—'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                  Lead: <span className="font-semibold text-arv-ink dark:text-arv-ink">{comm.ownerHandle || comm.ownerId || '—'}</span>
                </span>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleVerified(comm)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition whitespace-nowrap cursor-pointer ${
                      comm.isVerified
                        ? 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] text-[var(--arv-info)] hover:bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] dark:text-[var(--arv-info)]'
                        : 'bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)] dark:bg-arv-surface-raised dark:text-arv-ink'
                    }`}
                  >
                    {comm.isVerified ? 'Remove Badge' : 'Grant Verified'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleIssueStrike(comm)}
                    className="p-2 rounded-lg text-arv-ink-secondary hover:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] transition cursor-pointer"
                    aria-label={`Issue strike to ${comm.name || comm.id}`}
                    title="Issue Strike"
                  >
                    <Flag className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default AdminCommunityManagementScreen;
