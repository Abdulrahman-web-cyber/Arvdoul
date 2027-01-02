// src/components/Admin/AdminNavHeader.jsx

import { useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, Shield } from 'lucide-react';

const ADMIN_NAV_ITEMS = [
  { label: 'Overview', path: '/admin' },
  { label: 'Users', path: '/admin/users' },
  { label: 'Moderation', path: '/admin/moderation' },
  { label: 'Content', path: '/admin/content' },
  { label: 'Economy', path: '/admin/economy' },
  { label: 'Verification', path: '/admin/verification' },
  { label: 'Communities', path: '/admin/communities' },
  { label: 'Flags', path: '/admin/flags' },
  { label: 'Growth', path: '/admin/growth' },
  { label: 'Health', path: '/admin/health' },
  { label: 'Audit Logs', path: '/admin/audit-logs' },
  { label: 'Tickets', path: '/admin/tickets' },
  { label: 'Access', path: '/admin/access' },
];

export default function AdminNavHeader({
  title,
  subtitle,
  backTo = '/admin',
  showBack = true,
  actions = null,
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <header className="bg-arv-surface-raised border-b border-arv-line sticky top-0 z-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {showBack && pathname !== '/admin' && (
            <button
              type="button"
              onClick={() => navigate(backTo)}
              aria-label="Back to Admin"
              className="p-2 rounded-lg text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] transition shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-arv-ink-secondary">
              <Shield className="w-3.5 h-3.5 text-arv-ink-muted shrink-0" />
              <span>Admin</span>
              <span aria-hidden="true">/</span>
              <span className="text-arv-ink truncate">{title}</span>
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-arv-ink tracking-tight truncate mt-0.5">
              {title}
            </h1>
            {subtitle && (
              <p className="text-xs text-arv-ink-secondary truncate mt-0.5">
                {subtitle}
              </p>
            )}
          </div>
        </div>

        {actions && (
          <div className="flex items-center gap-2 shrink-0">
            {actions}
          </div>
        )}
      </div>

      <nav
        aria-label="Admin sections"
        className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center gap-5 overflow-x-auto border-t border-arv-line scrollbar-none"
      >
        {ADMIN_NAV_ITEMS.map((item) => {
          const isActive = pathname === item.path;
          return (
            <button
              key={item.path}
              type="button"
              onClick={() => navigate(item.path)}
              className={`py-2.5 text-xs font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                isActive
                  ? 'border-[var(--arv-brand-violet)] text-arv-ink font-semibold'
                  : 'border-transparent text-arv-ink-secondary hover:text-arv-ink'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
