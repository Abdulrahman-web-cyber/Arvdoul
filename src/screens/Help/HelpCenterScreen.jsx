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
import { HelpCircle, Search, ChevronDown, Send, LifeBuoy, Loader2, MessageCircle, BookOpen, Shield, Coins, RefreshCw } from "lucide-react";
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { getSupportTicketService } from '../../services/supportTicketService.js';
import { CREATOR_VERIFICATION_REQUIREMENTS } from '../../config/profileContracts.js';
import ErrorState from '../../design-system/ErrorState.jsx';
import PublicPageLayout from '../Public/PublicPageLayout.jsx';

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
        a: 'Coin balances refresh automatically after network confirmation. If your balance does not update within 2 minutes, open Wallet and tap the refresh icon, then contact billing support if it is still missing.',
      },
      {
        q: 'How do I get coins?',
        a: 'Coins are purchased from the Coin Vault and spent on gifts, tips and post boosts. Posting, commenting, going live and other real activity grant XP; a rewarded ad grants XP only, never coins.',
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
        a: 'Visit the Login screen and choose "Forgot Password". A reset link is sent to your verified email address.',
      },
      {
        q: 'How do I turn on two-factor authentication?',
        a: 'Open Settings and find Two-Factor Authentication under Account & Identity. Save the setup key shown during enrollment somewhere safe — it is the only way to restore access if you lose your authenticator device. Arvdoul does not issue recovery codes.',
      },
      {
        q: 'Someone reported my account. What happens now?',
        a: 'Reports are reviewed by the moderation team. Enforcement decisions are recorded against the content. If you believe a decision is wrong, file a support ticket from this page to request a review.',
      },
      {
        q: 'How do I delete my account?',
        a: 'Open Settings, go to the Danger Zone and choose Delete Account. Deletion runs on the server. If cleanup cannot finish in one pass, the app tells you the deletion is still pending instead of claiming it is complete.',
      },
    ],
  },
  {
    title: 'Creator & Verification',
    icon: LifeBuoy,
    items: [
      {
        q: 'How do I get verified?',
        a: `Creator verification requires ${verificationCopy}. Apply from the verification badge on your own profile header, or from Menu > Creator Verification & Standing.`,
      },
      {
        q: 'How do I send a gift to a creator?',
        a: 'Open the creator’s post or Spark and tap the gift button, or visit their profile and choose Send Gift. Gifts are transferred instantly from your coin balance.',
      },
      {
        q: 'Why was my post removed?',
        a: 'Posts are removed when they break the community guidelines. If you believe a post was removed in error, file a support ticket with the post link so a moderator can review it.',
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
        toast.success('Ticket filed with a suggested answer below. A specialist can still follow up.');
      } else {
        toast.success('Ticket filed. Our Trust & Support team will reply in-app.');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not file the ticket. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const card = isDark ? 'bg-arv-surface-raised border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm';
  const text = isDark ? 'text-onmedia' : 'text-arv-ink';
  const muted = isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary';

  return (
    <PublicPageLayout
      title="Help Center — Arvdoul Support"
      description="Search Arvdoul FAQs, read the community guidelines, and file a tracked support ticket."
      canonicalPath="/help"
    >
      <div className="space-y-6 max-w-2xl mx-auto">
        <header className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-widest text-arvdoul-purple">Arvdoul Support</p>
          <h1 className={`text-3xl font-extrabold tracking-tight ${text}`}>Help Center</h1>
          <p className={`text-sm leading-relaxed ${muted}`}>
            Search common questions, read the community guidelines, or file a tracked support ticket.
          </p>
        </header>

        <div className={`rounded-2xl border px-4 py-2 flex items-center gap-3 min-h-[48px] ${card}`}>
          <Search className={`w-5 h-5 ${muted}`} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search help articles…"
            aria-label="Search help articles"
            className={`flex-1 bg-transparent outline-none text-sm ${text} placeholder:text-arv-ink-secondary`}
          />
        </div>

        {filteredSections.length === 0 ? (
          <p className={`text-sm ${muted}`}>No FAQ matches “{search}”. You can still file a ticket below.</p>
        ) : (
          filteredSections.map((section) => (
            <section key={section.title} className={`rounded-2xl border overflow-hidden ${card}`}>
              <div className={`px-4 py-3 flex items-center gap-2 border-b ${isDark ? 'border-white/[0.08]' : 'border-arv-line'}`}>
                <section.icon className="w-4 h-4 text-arvdoul-purple" />
                <h2 className={`font-semibold text-sm ${text}`}>{section.title}</h2>
              </div>
              {section.items.map((item) => {
                const key = `${section.title}:${item.q}`;
                const isOpen = openIndex === key;
                return (
                  <div key={key} className={`border-b last:border-b-0 ${isDark ? 'border-white/[0.08]' : 'border-arv-line'}`}>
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
                          key={key}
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

        <section id="community-guidelines" aria-labelledby="community-guidelines-title" className={`rounded-2xl border p-5 scroll-mt-24 ${card}`}>
          <div className="flex items-center gap-2 mb-3">
            <BookOpen className="w-4 h-4 text-arvdoul-purple" />
            <h2 id="community-guidelines-title" className={`font-semibold ${text}`}>Community guidelines</h2>
          </div>
          <ul className={`list-disc space-y-2 pl-5 text-sm leading-relaxed ${muted}`}>
            <li>Treat people with respect. Harassment, hate speech, threats, doxxing and targeted abuse are not allowed.</li>
            <li>Do not spam, scam, impersonate someone, or manipulate engagement. Label AI-generated or edited media honestly.</li>
            <li>No illegal content, sexual content involving minors, graphic violence, or content that promotes self-harm.</li>
            <li>Respect privacy and intellectual property. Share only what you have the right to share.</li>
            <li>Use in-app reporting. Moderators review reports; to ask for a review of an enforcement decision, file a support ticket from this page.</li>
          </ul>
        </section>

        <div className="flex flex-wrap items-center gap-4">
          <a href="#community-guidelines" className="min-h-[44px] inline-flex items-center gap-2 text-sm text-arvdoul-purple hover:underline">
            <BookOpen className="w-4 h-4" /> Read the community guidelines
          </a>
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
              className={`w-full min-h-[44px] rounded-xl border px-3 py-2.5 text-sm outline-none focus:border-arvdoul-purple ${isDark ? 'bg-black/30 border-white/15' : 'bg-white border-arv-line'} ${text}`}
            />
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Describe the issue — what happened, and what you expected."
              aria-label="Ticket message"
              rows={4}
              maxLength={4000}
              className={`w-full rounded-xl border px-3 py-2.5 text-sm outline-none focus:border-arvdoul-purple resize-none ${isDark ? 'bg-black/30 border-white/15' : 'bg-white border-arv-line'} ${text}`}
            />
            <button
              type="submit"
              disabled={submitting || !user?.uid}
              className="w-full min-h-[48px] rounded-xl py-3 text-sm font-bold text-onmedia hover:opacity-95 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              style={{ background: BRAND_GRADIENT }}
            >
              {submitting ? <><Loader2 className="w-4 h-4 animate-spin" /> Filing…</> : <><Send className="w-4 h-4" /> File ticket</>}
            </button>
            {!user?.uid && (
              <p className={`text-xs ${muted}`}>
                <Link to="/login" className="text-[var(--arv-brand-violet)] hover:underline">Sign in</Link> to file a ticket.
              </p>
            )}
            <p className={`text-xs ${muted}`}>
              Prefer email? Reach us at{' '}
              <a href="mailto:arvdoulplatforms@gmail.com" className="text-[var(--arv-brand-violet)] hover:underline">arvdoulplatforms@gmail.com</a>.
            </p>
          </form>
        </section>

        <section className={`rounded-2xl border p-5 ${card}`}>
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <h2 className={`font-semibold ${text}`}>Your tickets</h2>
            </div>
            {user?.uid && (
              <button
                type="button"
                onClick={() => loadTickets()}
                disabled={ticketsLoading}
                aria-label="Refresh your tickets"
                className={`min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-50 cursor-pointer ${isDark ? 'border-white/10 hover:bg-white/5' : 'border-arv-line hover:bg-[var(--arv-surface-hover)]'}`}
              >
                <RefreshCw className={`w-4 h-4 ${ticketsLoading ? 'animate-spin' : ''}`} />
              </button>
            )}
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
              {tickets.map((ticket) => {
                const messages = Array.isArray(ticket.messages) ? ticket.messages : [];
                const latestAgentMessage = [...messages].reverse().find((m) => m.sender === 'agent');
                const supportResponse = latestAgentMessage?.text || ticket.autoResponse;
                return (
                  <li key={ticket.id} className={`rounded-xl border p-3 ${isDark ? 'border-arv-line-strong bg-black/20' : 'border-arv-line bg-arv-canvas-elevated'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-sm font-medium ${text}`}>{ticket.subject}</span>
                      <span className={`text-[11px] font-bold uppercase tracking-wide ${
                        ticket.status === 'resolved' ? 'text-[var(--arv-success)]'
                          : ticket.status === 'in_progress' ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-brand-violet)]'
                      }`}>
                        {String(ticket.status || 'open').replace('_', ' ')}
                      </span>
                    </div>
                    {messages[0]?.text && (
                      <p className={`text-xs mt-1 line-clamp-2 ${muted}`}>{messages[0].text}</p>
                    )}
                    {supportResponse && (
                      <div className={`mt-2 rounded-lg px-3 py-2 text-xs ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)]' : 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)]'}`}>
                        <span className="font-semibold">{latestAgentMessage ? 'Support: ' : 'Suggested answer: '}</span>
                        <span className="whitespace-pre-wrap">{supportResponse}</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </PublicPageLayout>
  );
}
