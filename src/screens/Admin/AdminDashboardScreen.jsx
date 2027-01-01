// src/screens/Admin/AdminDashboardScreen.jsx

import { useState, useEffect } from "react";
import { useNavigate } from 'react-router-dom';
import {
  Users, FileText, Flag, AlertTriangle, Shield, TrendingUp,
  Clock, Activity, DollarSign, MessageCircle, Coins,
  ShieldCheck, UserCheck, Zap, ArrowUpRight,
} from "lucide-react";
import { useAuth } from '../../context/AuthContext';
import { fetchAdminStatus, callFunction, FUNCTIONS } from '../../services/callableService.js';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const formatLogTime = (value) => {
  if (!value) return 'Unknown time';
  const date = typeof value?.toDate === 'function'
    ? value.toDate()
    : value?.seconds != null
      ? new Date(value.seconds * 1000)
      : new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString();
};

const AdminDashboardScreen = () => {
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState(null);
  const [recentLogs, setRecentLogs] = useState([]);
  const [stats, setStats] = useState({
    totalUsers: null,
    activeUsers: null,
    totalPosts: null,
    totalReports: null,
    pendingReports: null,
    totalCommunities: null,
    totalEvents: null,
    revenue: null,
  });

  // Admin authz is the `admins` collection only (mirrors server-side
  // isAdmin()). No client-side role flags or email-suffix shortcuts.
  const isPermitted = Boolean(user?.uid);

  // Check admin access + load real platform stats & audit trail
  useEffect(() => {
    if (!authInitialized) return;
    if (!isPermitted) {
      setDenied(true);
      setLoading(false);
      return;
    }
    const init = async () => {
      try {
        setDenied(false);
        if (!user?.uid) {
          setDenied(true);
          setLoading(false);
          return;
        }
        const isAdmin = await raceWithTimeout(fetchAdminStatus(), 8000, { fallback: false });
        if (!isAdmin) {
          setDenied(true);
          setError('You do not have admin access.');
          setLoading(false);
          return;
        }

        const { getAdminService } = await import('../../services/adminService.js');
        const admin = getAdminService();
        const count = (path, constraints = []) => admin.count(path, constraints);
        const where = (field, op, value) => admin.where(field, op, value);
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

        const [
          users,
          activeUsers,
          posts,
          reports,
          reportSummary,
          communities,
          events,
          auditRows,
        ] = await raceWithTimeout(
          Promise.all([
            count('users'),
            count('user_presence', [await where('lastActive', '>=', thirtyDaysAgo)]),
            count('posts'),
            count('comment_reports'),
            callFunction(FUNCTIONS.ADMIN_REPORT_SUMMARY).catch(() => null),
            count('communities'),
            count('events'),
            admin.listAuditLogs(8).catch(() => []),
          ]),
          12000,
          { timeoutError: 'Could not load admin telemetry in time.' }
        );

        const pendingTotal = reportSummary?.success ? reportSummary.total : null;

        setStats({
          totalUsers: users,
          activeUsers,
          totalPosts: posts,
          totalReports: reports,
          pendingReports: pendingTotal,
          totalCommunities: communities,
          totalEvents: events,
          revenue: null,
        });
        setRecentLogs(Array.isArray(auditRows) ? auditRows : []);
      } catch {
        setError('Could not load admin data.');
      } finally {
        setLoading(false);
      }
    };
    init();
  }, [authInitialized, user, isPermitted]);

  const StatCard = ({ title, value, icon: Icon, trend, trendUp, color }) => (
    <div className="bg-arv-surface-raised rounded-xl p-5 border border-arv-line dark:border-arv-line">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-arv-ink-secondary dark:text-arv-ink-secondary">{title}</p>
          <p className="text-2xl font-bold text-arv-ink dark:text-onmedia tabular-nums mt-1">
            {value === null || value === undefined
              ? '—'
              : typeof value === 'number'
                ? value.toLocaleString()
                : value}
          </p>
          {trend && (
            <p className={`text-xs mt-2 flex items-center gap-1 tabular-nums ${trendUp ? 'text-[var(--arv-success)]' : 'text-[var(--arv-error)]'}`}>
              <TrendingUp className={`w-3.5 h-3.5 ${!trendUp ? 'rotate-180' : ''}`} />
              {trend}
            </p>
          )}
        </div>
        <div className={`p-2.5 rounded-lg shrink-0 ${color}`}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
    </div>
  );

  const QuickAction = ({ title, description, icon: Icon, route, color }) => (
    <button
      type="button"
      onClick={() => navigate(route)}
      className="flex items-start gap-3.5 p-4 bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line hover:border-arv-line dark:hover:border-arv-line-strong transition-colors text-left w-full cursor-pointer"
    >
      <div className={`p-2.5 rounded-lg shrink-0 ${color}`}>
        <Icon className="w-5 h-5" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-arv-ink dark:text-onmedia truncate">{title}</h3>
          <ArrowUpRight className="w-4 h-4 text-arv-ink-muted shrink-0" />
        </div>
        <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1 line-clamp-2">{description}</p>
      </div>
    </button>
  );

  if (!isPermitted || denied) {
    return (
      <PermissionDenied onGoHome={() => navigate('/')} />
    );
  }

  if (loading) {
    return (
      <div className="min-h-[100dvh] bg-arv-surface-inset flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-arv-line border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-[var(--arv-bg-dark)] text-onmedia">
        <div className="text-center p-8 max-w-sm">
          <AlertTriangle className="w-10 h-10 text-[var(--arv-warning)] mx-auto mb-3" />
          <h2 className="text-2xl font-bold mb-2">Dashboard unavailable</h2>
          <p className="text-arv-ink-muted text-sm">{error}</p>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="mt-4 px-4 py-2 bg-[var(--arv-bg-dark-elevated)] hover:bg-[var(--arv-bg-dark-glass)] rounded-lg text-sm font-medium cursor-pointer"
          >
            Go Home
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="Platform Overview"
        subtitle="Aggregate telemetry, governance controls, and server-written audit activity"
        showBack={false}
        actions={
          <button
            type="button"
            onClick={() => navigate('/admin/audit-logs')}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--arv-bg-dark)] dark:bg-white text-onmedia dark:text-arv-ink-muted hover:opacity-90 transition whitespace-nowrap shrink-0 cursor-pointer"
          >
            Inspect Audit Trail
          </button>
        }
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-8">
        <section>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
            <StatCard
              title="Total Users"
              value={stats.totalUsers}
              icon={Users}
              color="bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] text-[var(--arv-info)] dark:bg-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] dark:text-[var(--arv-info)]"
            />
            <StatCard
              title="Active Users (30d)"
              value={stats.activeUsers}
              icon={Activity}
              color="bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_60%,transparent)] dark:text-[var(--arv-success)]"
            />
            <StatCard
              title="Total Posts"
              value={stats.totalPosts}
              icon={FileText}
              color="bg-arv-surface-inset text-arv-ink dark:bg-arv-surface-raised dark:text-arv-ink"
            />
            <StatCard
              title="Pending Reports"
              value={stats.pendingReports}
              icon={Flag}
              color="bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] dark:bg-[color-mix(in_srgb,var(--arv-error)_60%,transparent)] dark:text-[var(--arv-error)]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Total Communities"
              value={stats.totalCommunities}
              icon={Users}
              color="bg-arv-surface-inset text-arv-ink dark:bg-arv-surface-raised dark:text-arv-ink"
            />
            <StatCard
              title="Total Events"
              value={stats.totalEvents}
              icon={Clock}
              color="bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)] dark:text-[var(--arv-warning)]"
            />
            <StatCard
              title="Comment Reports"
              value={stats.totalReports}
              icon={AlertTriangle}
              color="bg-[color-mix(in_srgb,var(--arv-warning)_12%,transparent)] text-[var(--arv-warning)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)] dark:text-[var(--arv-warning)]"
            />
            <StatCard
              title="Platform Revenue"
              value={stats.revenue === null ? 'Unavailable' : `$${Number(stats.revenue).toLocaleString()}`}
              icon={DollarSign}
              color="bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_60%,transparent)] dark:text-[var(--arv-success)]"
            />
          </div>
        </section>

        <section>
          <h2 className="text-base font-semibold text-arv-ink dark:text-onmedia mb-3">
            Platform Governance &amp; Controls
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            <QuickAction
              title="User Management"
              description="View and manage user accounts"
              icon={Users}
              route="/admin/users"
              color="bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] text-[var(--arv-info)] dark:bg-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] dark:text-[var(--arv-info)]"
            />
            <QuickAction
              title="Content Moderation"
              description="Review reported content and strikes"
              icon={Shield}
              route="/admin/moderation"
              color="bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] dark:bg-[color-mix(in_srgb,var(--arv-error)_60%,transparent)] dark:text-[var(--arv-error)]"
            />
            <QuickAction
              title="Content Management"
              description="Manage posts, media, and comments"
              icon={FileText}
              route="/admin/content"
              color="bg-arv-surface-inset text-arv-ink dark:bg-arv-surface-raised dark:text-arv-ink"
            />
            <QuickAction
              title="Economy Oversight"
              description="Tokenomics, treasury, and creator payouts"
              icon={Coins}
              route="/admin/economy"
              color="bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_60%,transparent)] dark:text-[var(--arv-success)]"
            />
            <QuickAction
              title="Creator Verification"
              description="Review creator badge applications"
              icon={UserCheck}
              route="/admin/verification"
              color="bg-arv-surface-inset text-arv-ink dark:bg-arv-surface-raised dark:text-arv-ink"
            />
            <QuickAction
              title="Feature Flags"
              description="Live overrides and emergency switches"
              icon={Zap}
              route="/admin/flags"
              color="bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)] dark:text-[var(--arv-warning)]"
            />
            <QuickAction
              title="Growth & Retention"
              description="Activation, cohorts, DAU/MAU and referral conversion"
              icon={TrendingUp}
              route="/admin/growth"
              color="bg-[color-mix(in_srgb,var(--arv-info)_12%,transparent)] text-[var(--arv-info)] dark:bg-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] dark:text-[var(--arv-info)]"
            />
            <QuickAction
              title="System Health"
              description="Observability, SLOs, and diagnostics"
              icon={Activity}
              route="/admin/health"
              color="bg-[color-mix(in_srgb,var(--arv-success)_12%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_60%,transparent)] dark:text-[var(--arv-success)]"
            />
            <QuickAction
              title="Security Audit Logs"
              description="Forensic investigation and trails"
              icon={ShieldCheck}
              route="/admin/audit-logs"
              color="bg-arv-surface-inset text-arv-ink dark:bg-arv-surface-raised dark:text-arv-ink"
            />
            <QuickAction
              title="Support Tickets"
              description="AI triage and customer inquiries"
              icon={MessageCircle}
              route="/admin/tickets"
              color="bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] dark:bg-[color-mix(in_srgb,var(--arv-error)_60%,transparent)] dark:text-[var(--arv-error)]"
            />
            <QuickAction
              title="Community Governance"
              description="Hub verification and community strikes"
              icon={Users}
              route="/admin/communities"
              color="bg-[color-mix(in_srgb,var(--arv-info)_12%,transparent)] text-[var(--arv-info)] dark:bg-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] dark:text-[var(--arv-info)]"
            />
          </div>
        </section>

        {/* Live Audit Activity */}
        <section className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line overflow-hidden">
          <div className="px-5 py-4 border-b border-arv-line dark:border-arv-line flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-arv-ink dark:text-onmedia">
              Recent Audit Activity
            </h2>
            <button
              type="button"
              onClick={() => navigate('/admin/audit-logs')}
              className="text-xs font-medium text-arv-ink-secondary dark:text-arv-ink hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              View full log
            </button>
          </div>

          {recentLogs.length === 0 ? (
            <div className="p-8 text-center text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
              No administrative interventions have been recorded in the audit log yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-[var(--arv-border-subtle)]">
              {recentLogs.map((entry) => (
                <div
                  key={entry.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-medium text-arv-ink dark:text-onmedia">
                      <span className="font-mono text-xs">{entry.action || 'admin_action'}</span>
                      {entry.targetType && (
                        <>
                          <span aria-hidden="true" className="text-arv-ink-muted">·</span>
                          <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary capitalize">{entry.targetType}</span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5 truncate tabular-nums">
                      Actor {entry.actorId || entry.actorUid || 'system'}
                      <span aria-hidden="true"> · </span>
                      {formatLogTime(entry.createdAt)}
                    </p>
                  </div>
                  <span className="text-xs font-mono text-arv-ink-secondary dark:text-arv-ink-secondary shrink-0 tabular-nums">
                    {entry.targetId || entry.id}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export default AdminDashboardScreen;
