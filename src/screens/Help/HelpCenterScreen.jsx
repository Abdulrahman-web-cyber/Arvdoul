// src/screens/Help/HelpCenterScreen.jsx
//
// Real, working support entry point (route: /help). Users search a FAQ, read
// community guidelines, and file a support ticket that is persisted to
// `support_tickets` (owner-readable per firestore.rules) and triaged by
// supportAutomationService. Admins answer from /admin/tickets.

import { useState, useEffect, useCallback } from "react";
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { HelpCircle, Search, ChevronDown, Send, LifeBuoy, Loader2, MessageCircle, BookOpen, Shield, Coins } from "lucide-react";
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT, brandCanvasBackground } from '../../design-system/tokens.js';
import { getSupportTicketService } from '../../services/supportTicketService.js';
import { CREATOR_VERIFICATION_REQUIREMENTS } from '../../config/profileContracts.js';
import ErrorState from '../../design-system/ErrorState.jsx';

// Build the checklist copy from the same constants the verification reviewer
// uses, so the FAQ can never advertise a threshold the app does not enforce.
// The old copy restated the follower count as a literal and invented a strike
// window that no rule enforces.
const verificationCopy = [
  CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_EMAIL_VERIFIED ? 'a verified email' : null,
  CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_PHONE_VERIFIED ? 'a verified phone' : null,
  `at least ${CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS.toLocaleString()} followers`,
  'no active community strikes',
].filter(Boolean).join(', ');

// FAQ content mirrors the automation knowledge base so an auto-resolved
// answer is exactly what the user can read here.
const FAQ_SECTIONS = [
  {
    title: 'Coins & Wallet',
    icon: Coins,
    items: [
      {
        q: 'Where are my coins?',
        a: 'Coin balances refresh automatically after network confirmation. If your balance does not update within 2 minutes, open Wallet > Refresh Balance, then contact billing support if it is still missing.',
      },
      {
        q: 'How do I get coins?',
        a: 'Coins are purchased from the Coin Vault and spent on gifts, tips and post boosts. Community contributions and achievements grant XP; a rewarded ad grants XP only, never coins.',
      },
      {
        q: 'How do creator payouts work?',
        a: 'Creators request a cash payout from their available earnings balance. Payouts are reviewed before settlement and tracked from the Creator Payout screen.',
      },
    ],
  },
  {
    title: 'Account & Security',
    icon: Shield,
    items: [
      {
        q: 'How do I reset my password?',
        a: 'Visit the Login screen and choose "Forgot Password", or sign in with your registered passkey. A reset link is sent to your verified email.',
      },
      {
        q: 'How do I turn on two-factor authentication?',
        a: 'Open Settings > Security and enable 2FA. Keep your recovery codes somewhere safe — they are the only way back in if you lose your device.',
      },
      {
        q: 'Someone reported my account. What happens now?',
        a: 'Reports are reviewed by the moderation team. If action is taken you will receive an in-app notice with the reason and the appeal window.',
      },
    ],
  },
  {
    title: 'Creator & Verification',
    icon: LifeBuoy,
    items: [
      {
        q: 'How do I get verified?',
        a: `Creator verification requires ${verificationCopy}. Apply from Settings > Creator Verification.`,
      },
      {
        q: 'How do I send a gift to a creator?',
        a: 'Open the creator’s post or reel and tap the gift button, or visit their profile and choose Send Gift. Gifts are transferred instantly from your coin balance.',
      },
      {
        q: 'Why was my post removed?',
        a: 'Posts are removed when they break the community guidelines. You will see the reason in your notifications and can appeal from the moderation notice.',
      },
    ],
  },
];

export default function HelpCenterScreen() {
  const { isDark } = useTheme();
  const { user } = useAuth();
  const { motionEnabled } = useAdaptiveMaterial();

  const [search, setSearch] = useState('');
  const [openIndex, setOpenIndex] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState(null);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadTickets = useCallback(async () => {
    if (!user?.uid) return;
    setTicketsLoading(true);
    setTicketsError(null);
    try {
      const rows = await getSupportTicketService().listMyTickets(user.uid);
      setTickets(rows);
    } catch (err) {
      // Filing a ticket is still possible, but the history must not read as
      // "no tickets" when the read actually failed.
      setTicketsError(err?.message || 'Could not load your tickets.');
      setTickets([]);
    } finally {
      setTicketsLoading(false);
    }
  }, [user?.uid]);

  useEffect(() => { loadTickets(); }, [loadTickets]);

  const q = search.trim().toLowerCase();
  const filteredSections = q
    ? FAQ_SECTIONS.map((section) => ({
        ...section,
        items: section.items.filter(
          (item) => item.q.toLowerCase().includes(q) || item.a.toLowerCase().includes(q)
        ),
      })).filter((section) => section.items.length > 0)
    : FAQ_SECTIONS;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!user?.uid) {
      toast.error('Sign in to contact support');
      return;
    }
    const trimmedSubject = subject.trim();
    const trimmedMessage = message.trim();
    if (trimmedSubject.length < 3) {
      toast.error('Please add a short subject');
      return;
    }
    if (trimmedMessage.length < 10) {
      toast.error('Please describe the issue in a little more detail');
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      const created = await getSupportTicketService().fileTicket(user.uid, {
        subject: trimmedSubject,
        message: trimmedMessage,
      });
      setTickets((prev) => [created, ...prev]);
      setSubject('');
      setMessage('');
      if (created.autoResolved) {
        toast.success('Thanks! A matching answer is in the FAQ above — a specialist can still follow up.');
      } else {
        toast.success('Ticket filed. Our Trust & Support team will reply in-app.');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not file the ticket. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const card = isDark ? 'bg-[#080F2E] border-white/[0.08]' : 'bg-white border-slate-200/90 shadow-sm';
  const text = isDark ? 'text-white' : 'text-slate-900';
  const muted = isDark ? 'text-slate-400' : 'text-slate-600';

  return (
    <div className="min-h-screen pb-24 transition-colors" style={{ background: brandCanvasBackground(isDark) }}>
      <main className="max-w-2xl mx-auto px-4 py-4 space-y-6">
        <div className={`rounded-2xl border px-4 py-2 flex items-center gap-3 min-h-[48px] ${card}`}>
          <Search className={`w-5 h-5 ${muted}`} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search help articles…"
            aria-label="Search help articles"
            className={`flex-1 bg-transparent outline-none text-sm ${text} placeholder:text-slate-500`}
          />
        </div>

        {filteredSections.length === 0 ? (
          <p className={`text-sm ${muted}`}>No FAQ matches “{search}”. You can still file a ticket below.</p>
        ) : (
          filteredSections.map((section) => (
            <section key={section.title} className={`rounded-2xl border overflow-hidden ${card}`}>
              <div className={`px-4 py-3 flex items-center gap-2 border-b ${isDark ? 'border-white/[0.08]' : 'border-slate-100'}`}>
                <section.icon className="w-4 h-4 text-arvdoul-purple" />
                <h2 className={`font-semibold text-sm ${text}`}>{section.title}</h2>
              </div>
              {section.items.map((item) => {
                const key = `${section.title}:${item.q}`;
                const isOpen = openIndex === key;
                return (
                  <div key={key} className={`border-b last:border-b-0 ${isDark ? 'border-white/[0.08]' : 'border-slate-100'}`}>
                    <button
                      type="button"
                      onClick={() => setOpenIndex(isOpen ? null : key)}
                      aria-expanded={isOpen}
                      className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
                    >
                      <span className={`text-sm font-medium ${text}`}>{item.q}</span>
                      <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''} ${muted}`} />
                    </button>
                    <AnimatePresence initial={false}>
                      {isOpen && (
                        <motion.p
                          initial={motionEnabled ? { height: 0, opacity: 0 } : false}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={motionEnabled ? { height: 0, opacity: 0 } : undefined}
                          className={`px-4 pb-3 text-sm leading-relaxed overflow-hidden ${muted}`}
                        >
                          {item.a}
                        </motion.p>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </section>
          ))
        )}

        <div className="flex flex-wrap items-center gap-4">
          <Link to="/community" className="min-h-[44px] inline-flex items-center gap-2 text-sm text-arvdoul-purple hover:underline">
            <BookOpen className="w-4 h-4" /> Read the community guidelines
          </Link>
          <Link to="/privacy" className={`min-h-[44px] inline-flex items-center text-sm hover:underline ${muted}`}>
            Privacy Policy
          </Link>
          <Link to="/terms" className={`min-h-[44px] inline-flex items-center text-sm hover:underline ${muted}`}>
            Terms
          </Link>
          <Link to="/cookies" className={`min-h-[44px] inline-flex items-center text-sm hover:underline ${muted}`}>
            Cookies &amp; Ads
          </Link>
          <Link to="/contact" className={`min-h-[44px] inline-flex items-center text-sm hover:underline ${muted}`}>
            Contact
          </Link>
        </div>

        <section className={`rounded-2xl border p-5 ${card}`}>
          <div className="flex items-center gap-2 mb-4">
            <MessageCircle className="w-4 h-4 text-arvdoul-purple" />
            <h2 className={`font-semibold ${text}`}>Contact support</h2>
          </div>
          <form onSubmit={handleSubmit} className="space-y-3">
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              aria-label="Ticket subject"
              maxLength={120}
              className={`w-full min-h-[44px] rounded-xl border px-3 py-2.5 text-sm outline-none focus:border-arvdoul-purple ${isDark ? 'bg-black/30 border-white/15' : 'bg-white border-slate-300'} ${text}`}
            />
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Describe the issue — what happened, and what you expected."
              aria-label="Ticket message"
              rows={4}
              maxLength={4000}
              className={`w-full rounded-xl border px-3 py-2.5 text-sm outline-none focus:border-arvdoul-purple resize-none ${isDark ? 'bg-black/30 border-white/15' : 'bg-white border-slate-300'} ${text}`}
            />
            <button
              type="submit"
              disabled={submitting || !user?.uid}
              className="w-full min-h-[48px] rounded-xl py-3 text-sm font-bold text-white hover:opacity-95 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              style={{ background: BRAND_GRADIENT }}
            >
              {submitting ? <><Loader2 className="w-4 h-4 animate-spin" /> Filing…</> : <><Send className="w-4 h-4" /> File ticket</>}
            </button>
            {!user?.uid && (
              <p className={`text-xs ${muted}`}>
                <Link to="/login" className="text-violet-500 hover:underline">Sign in</Link> to file a ticket.
              </p>
            )}
            <p className={`text-xs ${muted}`}>
              Prefer email? Reach us at{' '}
              <a href="mailto:arvdoulplatforms@gmail.com" className="text-violet-500 hover:underline">arvdoulplatforms@gmail.com</a>.
            </p>
          </form>
        </section>

        <section className={`rounded-2xl border p-5 ${card}`}>
          <div className="flex items-center gap-2 mb-4">
            <HelpCircle className="w-4 h-4 text-violet-500" />
            <h2 className={`font-semibold ${text}`}>Your tickets</h2>
          </div>
          {ticketsLoading ? (
            <p className={`text-sm ${muted} flex items-center gap-2`}><Loader2 className="w-4 h-4 animate-spin" /> Loading…</p>
          ) : ticketsError ? (
            <ErrorState
              title="Could not load your tickets"
              message={ticketsError}
              onRetry={() => loadTickets()}
            />
          ) : tickets.length === 0 ? (
            <p className={`text-sm ${muted}`}>You have not filed any tickets yet.</p>
          ) : (
            <ul className="space-y-3">
              {tickets.map((ticket) => (
                <li key={ticket.id} className={`rounded-xl border p-3 ${isDark ? 'border-gray-800 bg-black/20' : 'border-gray-200 bg-gray-50'}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-sm font-medium ${text}`}>{ticket.subject}</span>
                    <span className={`text-[11px] font-bold uppercase tracking-wide ${
                      ticket.status === 'resolved' ? 'text-emerald-500'
                        : ticket.status === 'in_progress' ? 'text-amber-500' : 'text-violet-500'
                    }`}>
                      {String(ticket.status || 'open').replace('_', ' ')}
                    </span>
                  </div>
                  {ticket.messages?.[0]?.text && (
                    <p className={`text-xs mt-1 line-clamp-2 ${muted}`}>{ticket.messages[0].text}</p>
                  )}
                  {ticket.messages?.some((m) => m.sender === 'agent') && (
                    <p className="text-xs mt-2 text-emerald-500">Support replied — see the latest message above.</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
