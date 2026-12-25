// src/screens/Admin/AdminModerationQueueScreen.jsx

import { useState, useEffect } from "react";
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { fetchAdminStatus, callFunction, FUNCTIONS } from '../../services/callableService.js';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { CheckCircle, XCircle, Flag, AlertTriangle, User, MessageSquare, Image as ImageIcon, ChevronRight, ExternalLink } from "lucide-react";
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { resolveMediaUrl } from '../../services/supabaseMediaClient.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const MODERATABLE_REPORT_TYPES = new Set(['post', 'comment', 'video', 'story', 'vibe_reply', 'ad']);

const AdminModerationQueueScreen = () => {
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [reports, setReports] = useState([]);
  const [queueWarning, setQueueWarning] = useState('');
  const [denied, setDenied] = useState(false);
  const [filter, setFilter] = useState('pending');
  const [selectedReport, setSelectedReport] = useState(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [evidenceUrls, setEvidenceUrls] = useState([]);
  const [loadingEvidence, setLoadingEvidence] = useState(false);

  useEffect(() => {
    if (!authInitialized) return;
    const load = async () => {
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
          callFunction(FUNCTIONS.ADMIN_LIST_MODERATION_REPORTS, { limit: 100 }),
          10000
        );
        setReports(Array.isArray(res?.reports) ? res.reports : []);
        setQueueWarning(
          res?.partial
            ? `Some report queues could not be read (${(res.failedTypes || []).join(', ')}). This list is incomplete.`
            : ''
        );
      } catch {
        toast.error('Could not load moderation queue.');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [authInitialized, user?.uid]);

  useEffect(() => {
    if (!showDetailModal || !selectedReport) {
      setEvidenceUrls([]);
      setLoadingEvidence(false);
      return;
    }
    const candidates = [
      ...(Array.isArray(selectedReport.evidencePaths) ? selectedReport.evidencePaths : []),
      ...(Array.isArray(selectedReport.attachments) ? selectedReport.attachments : []),
      selectedReport.evidencePath,
      selectedReport.evidenceUrl,
      selectedReport.mediaPath,
    ].filter((v) => typeof v === 'string' && v.trim().length > 0);

    if (candidates.length === 0) {
      setEvidenceUrls([]);
      return;
    }

    let cancelled = false;
    setLoadingEvidence(true);
    Promise.all(
      candidates.slice(0, 6).map(async (raw) => {
        try {
          const signed = await resolveMediaUrl(raw, { expiresIn: 300 });
          return signed ? { raw, url: signed } : null;
        } catch {
          return null;
        }
      })
    )
      .then((resolved) => {
        if (!cancelled) setEvidenceUrls(resolved.filter(Boolean));
      })
      .finally(() => {
        if (!cancelled) setLoadingEvidence(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showDetailModal, selectedReport]);

  const filteredReports = reports.filter((r) => {
    if (filter === 'all') return true;
    return r.status === filter;
  });

  const handleReportAction = async (reportId, action) => {
    const report = reports.find((r) => r.id === reportId);
    try {
      const decision = { resolve: 'resolved', dismiss: 'dismissed', warn: 'warned', remove: 'removed' }[action] || 'escalated';
      await callFunction(FUNCTIONS.RESOLVE_USER_REPORT, {
        reportId,
        action: decision,
        reportType: report?.type || 'user',
      });
      setReports((prev) => prev.map((r) => (r.id === reportId ? { ...r, status: decision } : r)));
      const doneLabel = { resolve: 'resolved', dismiss: 'dismissed', warn: 'warned', remove: 'removed' }[action] || 'escalated';
      toast.success(`Report ${doneLabel}.`);
      setShowDetailModal(false);
    } catch {
      toast.error(`Failed to ${action} report`);
    }
  };

  const getReportTypeIcon = (type) => {
    switch (type) {
      case 'user':
        return <User className="w-4 h-4 text-[var(--arv-error)]" />;
      case 'post':
        return <MessageSquare className="w-4 h-4 text-[var(--arv-warning)]" />;
      case 'comment':
        return <MessageSquare className="w-4 h-4 text-[var(--arv-warning)]" />;
      case 'video':
        return <ImageIcon className="w-4 h-4 text-arvdoul-purple" />;
      default:
        return <Flag className="w-4 h-4 text-arv-ink-secondary" />;
    }
  };

  const getPriorityText = (priority) => {
    switch (priority) {
      case 'high':
        return 'text-[var(--arv-error)] dark:text-[var(--arv-error)]';
      case 'medium':
        return 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]';
      case 'low':
        return 'text-[var(--arv-success)] dark:text-[var(--arv-success)]';
      default:
        return 'text-arv-ink-secondary';
    }
  };

  const reporterLabel = (report) => report?.reporterName || report?.reporterId || null;
  const reportedItemLabel = (report) =>
    report?.reportedItemName
    || report?.postId || report?.videoId || report?.commentId || report?.storyId
    || report?.messageId || report?.reportedUserId || report?.adId || null;

  if (loading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-[var(--arv-bg-dark)]">
        <div className="w-10 h-10 border-4 border-arv-line border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="Moderation Queue"
        subtitle="Review reported posts, users, videos, comments, and safety escalations"
        actions={
          <span className="text-xs font-semibold text-[var(--arv-error)] dark:text-[var(--arv-error)] tabular-nums whitespace-nowrap shrink-0">
            {reports.filter((r) => r.status === 'pending').length} Pending
          </span>
        }
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {queueWarning && (
          <div role="alert" className="rounded-lg border border-[var(--arv-warning)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] dark:border-[var(--arv-warning)] px-4 py-3 text-xs text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
            {queueWarning}
          </div>
        )}
        <div className="flex items-center gap-1 p-1 bg-arv-surface-inset border border-arv-line dark:border-arv-line rounded-lg w-fit">
          {['pending', 'reviewing', 'resolved', 'all'].map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setFilter(status)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition cursor-pointer ${
                filter === status
                  ? 'bg-arv-surface-raised text-arv-ink dark:text-onmedia shadow-xs'
                  : 'text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia'
              }`}
            >
              {status}
            </button>
          ))}
        </div>

        <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line divide-y divide-[var(--arv-border-subtle)] dark:divide-[var(--arv-border-subtle)] overflow-hidden">
          {filteredReports.map((report) => (
            <div key={report.id} className="p-4 sm:p-5 flex items-start gap-4 hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_50%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] transition-colors">
              <div className="p-2.5 bg-arv-surface-inset rounded-lg shrink-0">
                {getReportTypeIcon(report.type)}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs mb-1">
                      <span className={`font-semibold capitalize ${getPriorityText(report.priority)}`}>
                        {report.priority || 'normal'} priority
                      </span>
                      <span aria-hidden="true" className="text-arv-ink-muted">·</span>
                      <span className="text-arv-ink-secondary capitalize">{report.type} report</span>
                    </div>
                    <p className="font-medium text-sm text-arv-ink dark:text-onmedia line-clamp-2">
                      {report.reason || 'No reason provided'}
                    </p>
                    <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                      Reported by {reporterLabel(report) ? `@${reporterLabel(report)}` : 'unknown'} · {new Date(report.createdAt).toLocaleDateString()}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedReport(report);
                      setShowDetailModal(true);
                    }}
                    className="flex items-center gap-1 px-3 py-1.5 bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-glass)] rounded-lg text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    Review <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {report.content && (
                  <p className="mt-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary line-clamp-2">
                    {report.content}
                  </p>
                )}
              </div>
            </div>
          ))}

          {filteredReports.length === 0 && (
            <div className="p-12 text-center">
              <CheckCircle className="w-10 h-10 mx-auto text-[var(--arv-success)] mb-2" />
              <p className="text-sm text-arv-ink-secondary">No reports to review</p>
            </div>
          )}
        </div>
      </div>

      {showDetailModal && selectedReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-2xl"
          >
            <h2 className="text-lg font-semibold mb-4">Report Details</h2>

            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-4 py-3 border-y border-arv-line dark:border-arv-line">
                <div>
                  <span className="text-xs text-arv-ink-secondary">Report ID</span>
                  <p className="font-mono text-xs font-medium mt-0.5">{selectedReport.id}</p>
                </div>
                <div>
                  <span className="text-xs text-arv-ink-secondary">Type</span>
                  <p className="font-medium capitalize mt-0.5">{selectedReport.type}</p>
                </div>
                <div>
                  <span className="text-xs text-arv-ink-secondary">Priority</span>
                  <p className={`font-semibold capitalize mt-0.5 ${getPriorityText(selectedReport.priority)}`}>
                    {selectedReport.priority}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-arv-ink-secondary">Status</span>
                  <p className="font-medium capitalize mt-0.5">{selectedReport.status}</p>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-medium text-arv-ink-secondary mb-1">Reason</h3>
                <p>{selectedReport.reason}</p>
              </div>

              {selectedReport.content && (
                <div>
                  <h3 className="text-xs font-medium text-arv-ink-secondary mb-1">Reported Content</h3>
                  <p className="p-3 bg-arv-surface-inset rounded-lg text-sm">{selectedReport.content}</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4 pt-2">
                <div>
                  <h3 className="text-xs font-medium text-arv-ink-secondary mb-1">Reported By</h3>
                  <p className="font-medium text-xs">{reporterLabel(selectedReport) ? `@${reporterLabel(selectedReport)}` : 'unknown'}</p>
                </div>
                <div>
                  <h3 className="text-xs font-medium text-arv-ink-secondary mb-1">Reported Item</h3>
                  <p className="font-medium text-xs">{reportedItemLabel(selectedReport) ? `@${reportedItemLabel(selectedReport)}` : '—'}</p>
                </div>
              </div>

              {(loadingEvidence || evidenceUrls.length > 0) && (
                <div className="pt-2 border-t border-arv-line dark:border-arv-line">
                  <h3 className="text-xs font-medium text-arv-ink-secondary mb-2">Moderation Evidence</h3>
                  {loadingEvidence ? (
                    <p className="text-xs text-arv-ink-muted">Resolving signed evidence URLs…</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {evidenceUrls.map((item, idx) => (
                        <a
                          key={`${item.raw}-${idx}`}
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-arv-surface-inset text-xs font-medium text-[var(--arv-info)] dark:text-[var(--arv-info)] hover:underline"
                        >
                          <span>Evidence #{idx + 1}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-6 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleReportAction(selectedReport.id, 'dismiss')}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-glass)] rounded-lg text-xs font-semibold cursor-pointer"
              >
                <XCircle className="w-4 h-4" /> Dismiss
              </button>
              <button
                type="button"
                onClick={() => handleReportAction(selectedReport.id, 'warn')}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] rounded-lg text-xs font-semibold text-[var(--arv-warning)] dark:text-[var(--arv-warning)] cursor-pointer"
              >
                <AlertTriangle className="w-4 h-4" /> Warn
              </button>
              {MODERATABLE_REPORT_TYPES.has(selectedReport.type) && (
                <button
                  type="button"
                  onClick={() => handleReportAction(selectedReport.id, 'remove')}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] rounded-lg text-xs font-semibold text-[var(--arv-error)] dark:text-[var(--arv-error)] cursor-pointer"
                >
                  <XCircle className="w-4 h-4" /> Remove
                </button>
              )}
              <button
                type="button"
                onClick={() => handleReportAction(selectedReport.id, 'resolve')}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] rounded-lg text-xs font-semibold text-[var(--arv-success)] dark:text-[var(--arv-success)] cursor-pointer"
              >
                <CheckCircle className="w-4 h-4" /> Resolve
              </button>
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setShowDetailModal(false)}
                className="px-4 py-2 text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  );
};

export default AdminModerationQueueScreen;
