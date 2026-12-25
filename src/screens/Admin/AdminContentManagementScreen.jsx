// src/screens/Admin/AdminContentManagementScreen.jsx

import { useState, useEffect } from "react";
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { fetchAdminStatus, callFunction, FUNCTIONS } from '../../services/callableService.js';
import { toast } from 'sonner';
import { Search, Eye, Trash2, Flag, Image as ImageIcon, Video, FileText, CheckCircle } from "lucide-react";
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import { LazyImage } from '../../components/Shared/LazyImage';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const formatStat = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n.toLocaleString() : "—";
};

const formatDate = (value) => {
  const seconds = value?._seconds;
  const ms = value?.toMillis?.() ?? (typeof seconds === 'number' ? seconds * 1000 : value);
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
};

const AdminContentManagementScreen = () => {
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [content, setContent] = useState([]);
  const [denied, setDenied] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState('all');

  useEffect(() => {
    if (!authInitialized) return;
    const load = async () => {
      setDenied(false);
      try {
        const isAdmin = user?.uid
          ? await raceWithTimeout(fetchAdminStatus(), 8000, { fallback: false })
          : false;
        if (!isAdmin) { setDenied(true); setLoading(false); return; }
        const { getAdminService } = await import('../../services/adminService.js');
        const rows = await raceWithTimeout(getAdminService().listContent(100), 10000);
        setContent(rows);
      } catch {
        toast.error('Could not load content.');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [authInitialized, user?.uid]);

  const filteredContent = content
    .filter((c) => {
      if (filter === 'all') return true;
      return c.type === filter;
    })
    .filter((c) => {
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return c.content?.toLowerCase().includes(q) || c.authorName?.toLowerCase().includes(q);
    });

  const handleContentAction = async (item, action) => {
    try {
      await callFunction(FUNCTIONS.ADMIN_MODERATE_CONTENT, {
        contentType: 'post',
        contentId: item.id,
        action,
      });
      setContent((prev) => prev.map((c) => (
        c.id === item.id
          ? { ...c, isDeleted: action === 'remove', moderationStatus: action === 'remove' ? 'removed' : 'approved' }
          : c
      )));
      toast.success(action === 'remove' ? 'Content removed.' : 'Content restored.');
    } catch (error) {
      toast.error(error?.message || 'Action failed.');
    }
  };

  const getContentIcon = (type) => {
    switch (type) {
      case 'image':
        return <ImageIcon className="w-5 h-5 text-[var(--arv-info)]" />;
      case 'video':
        return <Video className="w-5 h-5 text-arvdoul-purple" />;
      default:
        return <FileText className="w-5 h-5 text-arv-ink-secondary" />;
    }
  };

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
        title="Content Management"
        subtitle="Manage posts, videos, and media across the platform"
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="relative flex-1 sm:max-w-sm">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-arv-ink-muted" />
            <input
              aria-label="Search posts and media"
              type="text"
              placeholder="Search content..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-lg focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-arv-surface-inset border border-arv-line dark:border-arv-line rounded-lg">
            {['all', 'text', 'image', 'video'].map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setFilter(type)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition cursor-pointer ${
                  filter === type
                    ? 'bg-arv-surface-raised text-arv-ink dark:text-onmedia shadow-xs'
                    : 'text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia'
                }`}
              >
                {type === 'all' ? 'All' : type}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line divide-y divide-[var(--arv-border-subtle)] dark:divide-[var(--arv-border-subtle)] overflow-hidden">
          {filteredContent.map((item) => (
            <div key={item.id} className="p-4 sm:p-5 flex gap-4 hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_50%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] transition-colors">
              <div className="w-14 h-14 rounded-lg bg-arv-surface-inset overflow-hidden shrink-0 flex items-center justify-center">
                {item.media?.[0]?.url ? (
                  <LazyImage src={item.media[0].url} alt="" className="w-full h-full object-cover" />
                ) : (
                  getContentIcon(item.type)
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-medium text-sm text-arv-ink dark:text-onmedia line-clamp-2">
                      {item.content || 'No content'}
                    </p>
                    <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                      by @{item.authorName || item.authorId || 'unknown'} · {formatDate(item.createdAt)}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => navigate(`/post/${item.id}`)}
                      className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
                      aria-label="View post"
                      title="View"
                    >
                      <Eye className="w-4 h-4 text-arv-ink-secondary" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/profile/${item.authorId}`)}
                      className="px-2 py-1.5 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg text-xs text-arv-ink-secondary cursor-pointer"
                      aria-label={`View author ${item.authorName || item.authorId}`}
                    >
                      @{item.authorName}
                    </button>
                    {item.isDeleted ? (
                      <button
                        type="button"
                        onClick={() => handleContentAction(item, 'restore')}
                        className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
                        aria-label="Restore post"
                        title="Restore"
                      >
                        <CheckCircle className="w-4 h-4 text-[var(--arv-success)]" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleContentAction(item, 'remove')}
                        className="p-2 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg cursor-pointer"
                        aria-label="Remove post"
                        title="Remove"
                      >
                        <Trash2 className="w-4 h-4 text-[var(--arv-error)]" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-4 mt-2 text-xs text-arv-ink-secondary tabular-nums">
                  <span className="flex items-center gap-1">
                    <Eye className="w-3.5 h-3.5" /> {formatStat(item.stats?.views)} views
                  </span>
                  <span className="flex items-center gap-1">
                    <CheckCircle className="w-3.5 h-3.5" /> {formatStat(item.stats?.likes)} likes
                  </span>
                  {item.reportCount > 0 && (
                    <span className="flex items-center gap-1 text-[var(--arv-error)] font-medium">
                      <Flag className="w-3.5 h-3.5" /> {item.reportCount} reports
                    </span>
                  )}
                </div>
              </div>
            </div>
          ))}

          {filteredContent.length === 0 && (
            <div className="p-12 text-center">
              <FileText className="w-10 h-10 mx-auto text-arv-ink-muted mb-2" />
              <p className="text-sm text-arv-ink-secondary">No content found</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AdminContentManagementScreen;
