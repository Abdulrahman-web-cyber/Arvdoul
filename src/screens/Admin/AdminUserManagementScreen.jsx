// src/screens/Admin/AdminUserManagementScreen.jsx

import { useState, useEffect } from "react";
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import {
  Search, MoreVertical, Ban, CheckCircle, Eye, User,
  ShieldCheck, XCircle, Clock, Unlock,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { listUsers, applyUserAdminAction, clearPayoutHold, fetchAdminStatus } from '../../services/callableService.js';
import { resolveActorName } from '../../services/profileReadModel.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const formatJoined = (createdAt) => {
  if (!createdAt) return '—';
  if (typeof createdAt?.toDate === 'function') return createdAt.toDate().toLocaleDateString();
  const seconds = createdAt?._seconds ?? (typeof createdAt === 'number' ? createdAt : null);
  const date = seconds != null ? new Date(seconds * 1000) : new Date(createdAt);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
};

const AdminUserManagementScreen = () => {
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [users, setUsers] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selectedUser, setSelectedUser] = useState(null);
  const [showUserModal, setShowUserModal] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showPayoutHoldForm, setShowPayoutHoldForm] = useState(false);
  const [payoutHoldReason, setPayoutHoldReason] = useState('');

  useEffect(() => {
    if (!authInitialized) return;
    const loadUsers = async () => {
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
        const res = await raceWithTimeout(listUsers(100), 10000);
        setUsers(Array.isArray(res?.users) ? res.users : []);
        setNextCursor(res?.nextCursor || null);
      } catch {
        toast.error('Could not load users.');
      } finally {
        setLoading(false);
      }
    };
    loadUsers();
  }, [authInitialized, user?.uid]);

  const loadMoreUsers = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await listUsers(100, nextCursor);
      const page = Array.isArray(res?.users) ? res.users : [];
      setUsers((prev) => {
        const seen = new Set(prev.map((u) => u.id));
        return [...prev, ...page.filter((u) => !seen.has(u.id))];
      });
      setNextCursor(res?.nextCursor || null);
    } catch {
      toast.error('Could not load more users.');
    } finally {
      setLoadingMore(false);
    }
  };

  const filteredUsers = users
    .filter((u) => {
      if (filter === 'all') return true;
      if (filter === 'verified') return u.isVerified;
      if (filter === 'suspended') return u.accountStatus === 'suspended';
      if (filter === 'banned') return u.accountStatus === 'banned';
      return true;
    })
    .filter((u) => {
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return (
        u.displayName?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.username?.toLowerCase().includes(q)
      );
    });

  const handleUserAction = async (userId, action) => {
    try {
      await applyUserAdminAction(userId, action);
      const patch = action === 'verify'
        ? { isVerified: true }
        : action === 'unverify'
          ? { isVerified: false }
          : action === 'ban'
            ? { accountStatus: 'banned' }
            : action === 'suspend'
              ? { accountStatus: 'suspended' }
              : { accountStatus: 'active' };
      const labels = {
        verify: 'verified',
        unverify: 'unverified',
        ban: 'banned',
        suspend: 'suspended',
        unban: 'unbanned',
        restore: 'restored',
      };
      setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, ...patch } : u)));
      toast.success(`User ${labels[action] || action}`);
      setShowUserModal(false);
    } catch {
      toast.error('Action failed — check admin permissions.');
    }
  };

  const handleClearPayoutHold = async (userId) => {
    const reason = payoutHoldReason.trim();
    if (!reason) {
      toast.error('Enter a reason before clearing the payout hold.');
      return;
    }
    try {
      await clearPayoutHold(userId, reason);
      toast.success('Payout hold cleared');
      setShowPayoutHoldForm(false);
      setPayoutHoldReason('');
      setShowUserModal(false);
    } catch {
      toast.error('Could not clear the payout hold.');
    }
  };

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="User Management"
        subtitle="Manage citizen accounts, verification status, and safety interventions"
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="relative flex-1 sm:max-w-sm">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-arv-ink-muted" />
            <input
              aria-label="Search users"
              type="text"
              placeholder="Search users..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-lg focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-arv-surface-inset border border-arv-line dark:border-arv-line rounded-lg overflow-x-auto">
            {[
              { value: 'all', label: 'All' },
              { value: 'verified', label: 'Verified' },
              { value: 'suspended', label: 'Suspended' },
              { value: 'banned', label: 'Banned' },
            ].map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                  filter === value
                    ? 'bg-arv-surface-raised text-arv-ink dark:text-onmedia shadow-xs'
                    : 'text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-arv-line dark:border-arv-line bg-[color-mix(in_srgb,var(--arv-surface-inset)_60%,transparent)] text-xs font-semibold text-arv-ink-secondary uppercase tracking-wider">
                  <th className="px-5 py-3.5">User</th>
                  <th className="px-5 py-3.5">Email</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Joined</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--arv-border-subtle)] dark:divide-[var(--arv-border-subtle)]">
                {filteredUsers.map((u) => (
                  <tr key={u.id} className="hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-arv-surface-secondary dark:bg-arv-surface-raised overflow-hidden shrink-0">
                          {u.photoURL ? (
                            <LazyImage src={u.photoURL} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full bg-arvdoul-gradient flex items-center justify-center text-onmedia text-xs font-semibold">
                              {u.displayName?.charAt(0)?.toUpperCase() || '?'}
                            </div>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-arv-ink dark:text-onmedia truncate">
                              {resolveActorName([u.displayName, u.username], u.id || u.uid)}
                            </span>
                            {u.isVerified && <ShieldCheck className="w-4 h-4 text-[var(--arv-info)] shrink-0" />}
                          </div>
                          <span className="text-xs text-arv-ink-secondary">@{u.username || u.id}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-arv-ink-secondary dark:text-arv-ink">
                      {u.email || '—'}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-semibold capitalize ${
                          u.accountStatus === 'suspended'
                            ? 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                            : u.accountStatus === 'banned'
                              ? 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                              : 'text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                        }`}
                      >
                        {(!u.accountStatus || u.accountStatus === 'active') && <CheckCircle className="w-3.5 h-3.5" />}
                        {u.accountStatus === 'suspended' && <Clock className="w-3.5 h-3.5" />}
                        {u.accountStatus === 'banned' && <XCircle className="w-3.5 h-3.5" />}
                        {u.accountStatus || 'active'}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-arv-ink-secondary tabular-nums">
                      {formatJoined(u.createdAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => navigate(`/profile/${u.id}`)}
                          className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
                          aria-label="View Profile"
                          title="View Profile"
                        >
                          <Eye className="w-4 h-4 text-arv-ink-secondary" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedUser(u);
                            setShowUserModal(true);
                          }}
                          className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
                          aria-label="More Actions"
                          title="More Actions"
                        >
                          <MoreVertical className="w-4 h-4 text-arv-ink-secondary" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {loading ? (
            <div className="text-center py-12">
              <div className="w-8 h-8 mx-auto mb-3 border-2 border-arv-line border-t-slate-900 dark:border-t-white rounded-full animate-spin" />
              <p className="text-sm text-arv-ink-secondary">Loading users…</p>
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="text-center py-12">
              <User className="w-10 h-10 mx-auto text-arv-ink-muted mb-2" />
              <p className="text-sm text-arv-ink-secondary">No users found</p>
            </div>
          ) : null}

          {!loading && nextCursor && (
            <div className="p-4 border-t border-arv-line dark:border-arv-line text-center">
              <button
                type="button"
                onClick={loadMoreUsers}
                disabled={loadingMore}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-glass)] disabled:opacity-50 cursor-pointer"
              >
                {loadingMore ? 'Loading…' : 'Load more users'}
              </button>
            </div>
          )}
        </div>
      </div>

      {showUserModal && selectedUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-xl w-full max-w-md p-6 shadow-2xl"
          >
            <h2 className="text-lg font-semibold text-arv-ink dark:text-onmedia mb-1">
              User Actions
            </h2>
            <p className="text-sm text-arv-ink-secondary mb-5">
              Perform administrative actions on <strong>{selectedUser.displayName || selectedUser.username || selectedUser.id}</strong>
            </p>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => handleUserAction(selectedUser.id, selectedUser.isVerified ? 'unverify' : 'verify')}
                className="w-full flex items-center gap-3 p-3 bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] rounded-lg text-left cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-[var(--arv-info)] dark:text-[var(--arv-info)]" />
                <span className="text-sm font-medium text-[var(--arv-info)] dark:text-[var(--arv-info)]">
                  {selectedUser.isVerified ? 'Remove Verification' : 'Verify User'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleUserAction(selectedUser.id, 'suspend')}
                className="w-full flex items-center gap-3 p-3 bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)] rounded-lg text-left cursor-pointer"
              >
                <Clock className="w-4 h-4 text-[var(--arv-warning)] dark:text-[var(--arv-warning)]" />
                <span className="text-sm font-medium text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">Suspend User</span>
              </button>

              <button
                type="button"
                onClick={() => handleUserAction(selectedUser.id, 'ban')}
                className="w-full flex items-center gap-3 p-3 bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_60%,transparent)] rounded-lg text-left cursor-pointer"
              >
                <Ban className="w-4 h-4 text-[var(--arv-error)] dark:text-[var(--arv-error)]" />
                <span className="text-sm font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">Ban User</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPayoutHoldForm(true)}
                className="w-full flex items-center gap-3 p-3 bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-success)_60%,transparent)] rounded-lg text-left cursor-pointer"
              >
                <Unlock className="w-4 h-4 text-[var(--arv-success)] dark:text-[var(--arv-success)]" />
                <span className="text-sm font-medium text-[var(--arv-success)] dark:text-[var(--arv-success)]">Clear Payout Hold</span>
              </button>
            </div>

            {showPayoutHoldForm && (
              <div className="mt-4 p-3 rounded-lg border border-[var(--arv-success)] dark:border-[var(--arv-success)] bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)]/60 dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]">
                <label htmlFor="payout-hold-reason" className="block text-xs font-medium text-[var(--arv-success)] dark:text-[var(--arv-success)] mb-1">
                  Reason for clearing the payout hold
                </label>
                <textarea
                  id="payout-hold-reason"
                  value={payoutHoldReason}
                  onChange={(e) => setPayoutHoldReason(e.target.value)}
                  rows={2}
                  maxLength={500}
                  className="w-full p-2 text-sm bg-arv-surface-raised border border-[var(--arv-success)] dark:border-[var(--arv-success)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--arv-success)]"
                />
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => { setShowPayoutHoldForm(false); setPayoutHoldReason(''); }}
                    className="px-3 py-1.5 text-xs font-medium text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => handleClearPayoutHold(selectedUser.id)}
                    className="px-3 py-1.5 text-xs font-medium text-onmedia bg-[var(--arv-success)] hover:bg-[var(--arv-success)] rounded-lg cursor-pointer"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setShowUserModal(false)}
                className="px-4 py-2 text-sm font-medium text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  );
};

export default AdminUserManagementScreen;
