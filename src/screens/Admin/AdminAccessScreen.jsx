// src/screens/Admin/AdminAccessScreen.jsx

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useCallback } from "react";
import { useConfirm } from '../../components/Shared/ConfirmProvider.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import MessageShardRepair from '../../components/Admin/MessageShardRepair.jsx';
import {
  fetchAdminStatus,
  bootstrapOwner,
  grantAdmin,
  revokeAdmin,
  listAdmins
} from '../../services/callableService.js';
import { Shield, Key, UserCheck, UserX, AlertCircle, RefreshCw, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

export default function AdminAccessScreen() {
  const confirm = useConfirm();
  const { user, authInitialized } = useAuth();
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [claiming, setClaiming] = useState(false);
  const [adminsList, setAdminsList] = useState([]);
  const [targetUid, setTargetUid] = useState('');
  const [grantReason, setGrantReason] = useState('');
  const [submittingGrant, setSubmittingGrant] = useState(false);

  const loadStatus = useCallback(async () => {
    if (!authInitialized) return;
    setLoading(true);
    try {
      const status = user?.uid
        ? await raceWithTimeout(fetchAdminStatus(), 8000, { fallback: false })
        : false;
      setIsAdmin(status);
      if (status) {
        try {
          const res = await raceWithTimeout(listAdmins(), 8000, { fallback: null });
          if (res?.admins) {
            setAdminsList(res.admins);
          }
        } catch (error) { logIgnored('src/screens/Admin/AdminAccessScreen.jsx:40')(error);
          // ignore if listAdmins not allowed
        }
      }
    } catch (err) {
      __log.warn('Failed to load admin status:', err);
    } finally {
      setLoading(false);
    }
  }, [authInitialized, user?.uid]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleClaimOwnership = async () => {
    setClaiming(true);
    try {
      const res = await bootstrapOwner();
      if (res?.success) {
        toast.success(res.created ? 'Successfully claimed ownership and admin grant!' : 'Ownership already verified!');
        setIsAdmin(true);
        loadStatus();
      } else {
        toast.error('Unable to claim ownership.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to claim ownership. Ensure your email is verified and in OWNER_EMAILS.');
    } finally {
      setClaiming(false);
    }
  };

  const handleGrant = async (e) => {
    e.preventDefault();
    if (!targetUid.trim()) return;
    setSubmittingGrant(true);
    try {
      await grantAdmin(targetUid.trim(), grantReason.trim());
      toast.success(`Admin access granted to ${targetUid}`);
      setTargetUid('');
      setGrantReason('');
      loadStatus();
    } catch (err) {
      toast.error(err?.message || 'Failed to grant admin access.');
    } finally {
      setSubmittingGrant(false);
    }
  };

  const handleRevoke = async (uidToRevoke) => {
    const ok = await confirm({ title: 'Revoke admin access?', description: `${uidToRevoke} will immediately lose all administrative privileges.`, confirmText: 'Revoke', tone: 'danger' });
    if (!ok) return;
    try {
      await revokeAdmin(uidToRevoke);
      toast.success(`Admin access revoked for ${uidToRevoke}`);
      loadStatus();
    } catch (err) {
      toast.error(err?.message || 'Failed to revoke admin access.');
    }
  };

  return (
    <div className="min-h-[100dvh] bg-arv-canvas-elevated dark:bg-arv-canvas text-arv-ink dark:text-onmedia p-4 sm:p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-brand-violet)_10%,transparent)] text-[var(--arv-brand-violet)]">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Admin & Owner Access</h1>
              <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Manage platform administration and bootstrap ownership</p>
            </div>
          </div>
          <button type="button"
            onClick={loadStatus}
            disabled={loading}
            className="p-2.5 rounded-xl border border-arv-line dark:border-arv-line hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition-all text-arv-ink-secondary dark:text-arv-ink"
            title="Refresh status"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Current status card */}
        <div className="p-6 rounded-2xl bg-white dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-arv-line shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold">Your Status</h2>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">Account: {user?.email || user?.uid || 'Not signed in'}</p>
            </div>
            <div className={`px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 ${
              isAdmin
                ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]'
                : 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]'
            }`}>
              {isAdmin ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
              {isAdmin ? 'Admin Active' : 'Non-Admin'}
            </div>
          </div>

          {!isAdmin && (
            <div className="pt-2 border-t border-arv-line dark:border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)]">
              <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary mb-4">
                If your email is configured in <code className="px-1.5 py-0.5 rounded bg-arv-surface-inset text-xs">OWNER_EMAILS</code> and your email is verified, click below to claim platform ownership.
              </p>
              <button type="button"
                onClick={handleClaimOwnership}
                disabled={claiming}
                className="px-5 py-2.5 rounded-xl bg-[var(--arv-brand-violet)] hover:bg-[var(--arv-brand-violet)] text-onmedia font-medium text-sm transition-all flex items-center gap-2 disabled:opacity-60"
              >
                <Key className="w-4 h-4" />
                {claiming ? 'Claiming Ownership...' : 'Claim Ownership'}
              </button>
            </div>
          )}
        </div>

        {/* Admin Management Section */}
        {isAdmin && (
          <>
            {/* Grant Admin Form */}
            <div className="p-6 rounded-2xl bg-white dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-arv-line shadow-sm space-y-4">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                Grant Admin Access
              </h2>
              <form onSubmit={handleGrant} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">User UID</label>
                  <input aria-label="User UID"
                    type="text"
                    required
                    value={targetUid}
                    onChange={(e) => setTargetUid(e.target.value)}
                    placeholder="e.g. 5xYk8..."
                    className="w-full px-3.5 py-2.5 rounded-xl bg-arv-canvas-elevated dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line text-sm focus:outline-none focus:border-[var(--arv-brand-violet)]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">Reason (optional)</label>
                  <input aria-label="Reason (optional)"
                    type="text"
                    value={grantReason}
                    onChange={(e) => setGrantReason(e.target.value)}
                    placeholder="e.g. Senior moderator"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-arv-canvas-elevated dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line text-sm focus:outline-none focus:border-[var(--arv-brand-violet)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submittingGrant}
                  className="px-5 py-2.5 rounded-xl bg-[var(--arv-brand-violet)] hover:bg-[var(--arv-brand-violet)] text-onmedia font-medium text-sm transition-all disabled:opacity-60"
                >
                  {submittingGrant ? 'Granting...' : 'Grant Admin'}
                </button>
              </form>
            </div>

            {/* Admin Roster */}
            <div className="p-6 rounded-2xl bg-white dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-arv-line shadow-sm space-y-4">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Shield className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                Active Admin Roster
              </h2>
              {adminsList.length === 0 ? (
                <p className="text-sm text-arv-ink-secondary">No other admins enumerated or access restricted.</p>
              ) : (
                <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)]">
                  {adminsList.map((adm) => (
                    <div key={adm.uid} className="py-3 flex items-center justify-between">
                      <div>
                        <div className="text-sm font-mono font-medium">{adm.uid}</div>
                        {adm.reason && <div className="text-xs text-arv-ink-secondary">{adm.reason}</div>}
                      </div>
                      {adm.uid !== user?.uid && (
                        <button type="button"
                          onClick={() => handleRevoke(adm.uid)}
                          className="px-3 py-1.5 rounded-lg border border-[var(--arv-error)] dark:border-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-xs font-medium flex items-center gap-1"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <MessageShardRepair />
          </>
        )}

      </div>
    </div>
  );
}
