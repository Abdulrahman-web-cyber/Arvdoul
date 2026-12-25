// src/screens/Admin/AdminSupportTicketsScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect } from "react";
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { MessageCircle, Search, Send, User, Bot, ChevronRight, X } from "lucide-react";
import { useAuth } from '../../context/AuthContext';
import { supportAutomationService } from '../../services/supportAutomationService.js';
import { callFunction, FUNCTIONS, fetchAdminStatus } from '../../services/callableService.js';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import ErrorState from '../../design-system/ErrorState.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const AdminSupportTicketsScreen = () => {
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [statusFilter, setStatusFilter] = useState('open');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [replyMessage, setReplyMessage] = useState('');
  const [tickets, setTickets] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [loadNonce, setLoadNonce] = useState(0);

  useEffect(() => {
    if (!authInitialized) return;
    const loadTickets = async () => {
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
          callFunction(FUNCTIONS.ADMIN_LIST_SUPPORT_TICKETS, { limit: 50 }),
          10000
        );
        setTickets(Array.isArray(res?.tickets) ? res.tickets : []);
      } catch (err) {
        __log.warn('Failed to load support queue:', err);
        toast.error('Could not load the support queue.');
        setTickets([]);
        setLoadError('The support queue could not be read. No tickets were changed.');
      } finally {
        setLoading(false);
      }
    };
    loadTickets();
  }, [authInitialized, user?.uid, loadNonce]);

  const handleSendReply = async () => {
    if (!replyMessage.trim() || !selectedTicket) return;

    const reply = replyMessage.trim();
    try {
      await callFunction(FUNCTIONS.ADMIN_RESOLVE_SUPPORT_TICKET, {
        ticketId: selectedTicket.id,
        reply,
        status: 'resolved',
      });

      const messages = [
        ...(selectedTicket.messages || []),
        { sender: 'agent', text: reply, timestamp: new Date().toISOString() },
      ];
      const updated = { ...selectedTicket, status: 'resolved', messages };
      setTickets((prev) => prev.map((t) => (t.id === selectedTicket.id ? updated : t)));
      setSelectedTicket(updated);
      setReplyMessage('');

      toast.success('Reply dispatched. Ticket marked as resolved.');
    } catch {
      toast.error('Could not save the reply.');
    }
  };

  const handleAutoSuggest = () => {
    if (!selectedTicket || !selectedTicket.messages?.length) return;
    const triage = supportAutomationService.triageSupportTicket(selectedTicket.messages[0].text);
    if (triage.response) {
      setReplyMessage(triage.response);
    }
  };

  const filteredTickets = tickets.filter((t) => {
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      String(t.subject || '').toLowerCase().includes(q) ||
      String(t.userName || '').toLowerCase().includes(q) ||
      String(t.userEmail || '').toLowerCase().includes(q) ||
      String(t.id || '').toLowerCase().includes(q)
    );
  });

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div id="admin-support-screen" className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="Support Ticket Center"
        subtitle="Inquiry resolution, user assistance, and automated triage routing"
        actions={
          <div className="flex items-center gap-1 bg-arv-surface-inset p-1 rounded-lg">
            {['open', 'in_progress', 'resolved', 'all'].map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`px-3 py-1 rounded-md text-xs font-semibold capitalize whitespace-nowrap shrink-0 transition cursor-pointer ${
                  statusFilter === status
                    ? 'bg-arv-surface-raised text-arv-ink dark:text-onmedia shadow-xs'
                    : 'text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink-muted'
                }`}
              >
                {status.replace('_', ' ')}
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
              aria-label="Search user, subject, or email"
              type="text"
              placeholder="Search user, subject, or email..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-lg focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
            />
          </div>
          <div className="text-xs text-arv-ink-secondary font-medium tabular-nums">
            {loadError ? 'Queue unavailable' : `${filteredTickets.length} tickets in queue`}
          </div>
        </div>

        {!loading && loadError && (
          <ErrorState
            title="Could not load the support queue"
            message={loadError}
            onRetry={() => setLoadNonce((n) => n + 1)}
          />
        )}

        <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line overflow-hidden">
          <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-[var(--arv-border-subtle)]">
            {!loading && !loadError && filteredTickets.length === 0 && (
              <div className="p-12 text-center text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
                {tickets.length === 0
                  ? 'No support tickets have been submitted yet.'
                  : 'No tickets match this filter.'}
              </div>
            )}
            {filteredTickets.map((tkt) => (
              <button
                key={tkt.id}
                type="button"
                onClick={() => setSelectedTicket(tkt)}
                className="w-full text-left p-5 flex items-center justify-between gap-4 hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_70%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] transition cursor-pointer"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div
                    className={`p-2.5 rounded-lg shrink-0 ${
                      tkt.priority === 'high'
                        ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] dark:bg-[color-mix(in_srgb,var(--arv-error)_60%,transparent)] dark:text-[var(--arv-error)]'
                        : 'bg-arv-surface-inset text-arv-ink dark:bg-arv-surface-raised dark:text-arv-ink'
                    }`}
                  >
                    <MessageCircle className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-arv-ink dark:text-onmedia">{tkt.subject}</span>
                      <span className="text-xs text-arv-ink-muted font-mono tabular-nums">#{tkt.id}</span>
                      {tkt.autoResolved && (
                        <>
                          <span aria-hidden="true" className="text-arv-ink-muted">·</span>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                            <Bot className="w-3.5 h-3.5" /> Auto-Resolved
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1 flex items-center gap-2 flex-wrap">
                      <span>{tkt.userName} ({tkt.userEmail})</span>
                      <span aria-hidden="true">·</span>
                      <span>Category: <strong className="text-arv-ink dark:text-arv-ink capitalize">{String(tkt.category || 'uncategorised').replace('_', ' ')}</strong></span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span
                    className={`text-xs font-semibold capitalize ${
                      tkt.status === 'resolved'
                        ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                        : tkt.status === 'in_progress'
                          ? 'text-[var(--arv-info)] dark:text-[var(--arv-info)]'
                          : 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                    }`}
                  >
                    {String(tkt.status || 'open').replace('_', ' ')}
                  </span>
                  <ChevronRight className="w-4 h-4 text-arv-ink-muted" />
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {selectedTicket && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-arv-surface-raised rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl border border-arv-line dark:border-arv-line overflow-hidden"
          >
            <div className="p-5 border-b border-arv-line dark:border-arv-line flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="font-semibold text-base text-arv-ink dark:text-onmedia truncate">{selectedTicket.subject}</h3>
                <p className="text-xs text-arv-ink-secondary mt-0.5 tabular-nums truncate">
                  #{selectedTicket.id} · {selectedTicket.userName} ({selectedTicket.userEmail})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                aria-label="Close ticket dialog"
                className="p-2 rounded-lg text-arv-ink-muted hover:text-arv-ink dark:hover:text-arv-ink-muted hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition shrink-0 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 flex-1 overflow-y-auto space-y-4">
              {selectedTicket.messages?.map((msg, idx) => (
                <div
                  key={idx}
                  className={`p-4 rounded-xl text-xs sm:text-sm ${
                    msg.sender === 'user'
                      ? 'bg-arv-surface-inset text-arv-ink dark:text-arv-ink mr-8'
                      : msg.sender === 'ai_bot'
                        ? 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_40%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)] ml-8 border border-[var(--arv-info)] dark:border-[var(--arv-info)]'
                        : 'bg-[var(--arv-bg-dark)] dark:bg-white text-onmedia dark:text-arv-ink-muted ml-8'
                  }`}
                >
                  <div className="font-semibold mb-1 flex items-center gap-1.5">
                    {msg.sender === 'ai_bot' ? (
                      <>
                        <Bot className="w-3.5 h-3.5" />
                        <span>Arvdoul Support AI</span>
                      </>
                    ) : msg.sender === 'agent' ? (
                      <>
                        <User className="w-3.5 h-3.5" />
                        <span>Support Specialist</span>
                      </>
                    ) : (
                      <span>{selectedTicket.userName}</span>
                    )}
                  </div>
                  <p>{msg.text}</p>
                </div>
              ))}
            </div>

            <div className="p-5 border-t border-arv-line dark:border-arv-line bg-[color-mix(in_srgb,var(--arv-surface-inset)_60%,transparent)]">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-arv-ink-secondary">Compose Official Response</span>
                <button
                  type="button"
                  onClick={handleAutoSuggest}
                  className="text-xs font-semibold text-[var(--arv-info)] dark:text-[var(--arv-info)] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Bot className="w-3.5 h-3.5" />
                  <span>Insert Triage Draft</span>
                </button>
              </div>

              <textarea
                aria-label="Official support response"
                rows={3}
                value={replyMessage}
                onChange={(e) => setReplyMessage(e.target.value)}
                placeholder="Type resolution details to send to user..."
                className="w-full p-3 text-sm bg-arv-surface-raised border border-arv-line dark:border-arv-line rounded-lg focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
              />

              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTicket(null)}
                  className="px-4 py-2 text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-surface-selected)] rounded-lg transition cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleSendReply}
                  disabled={!replyMessage.trim()}
                  className="px-4 py-2 text-xs font-semibold bg-[var(--arv-bg-dark)] dark:bg-white text-onmedia dark:text-arv-ink-muted hover:opacity-90 rounded-lg transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Dispatch &amp; Resolve</span>
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  );
};

export default AdminSupportTicketsScreen;
