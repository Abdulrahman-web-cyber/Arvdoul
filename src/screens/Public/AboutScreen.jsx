// src/screens/Public/AboutScreen.jsx
//
// Public institutional overview of Arvdoul for visitors, search crawlers, and
// Google AdSense site review verification.

import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Globe,
  MessageCircle,
  Mic,
  PenLine,
  Play,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import PublicPageLayout from './PublicPageLayout.jsx';

const CAPABILITIES = [
  { icon: PenLine, title: 'Publish', copy: 'Posts, ideas, questions, polls, and creator updates.' },
  { icon: Play, title: 'Sparks', copy: 'Short-form video discovery built for motion and reach.' },
  { icon: Mic, title: 'Spaces', copy: 'Live audio rooms for communities, hosts, and conversations.' },
  { icon: MessageCircle, title: 'Messages', copy: 'Direct and group messaging with real privacy controls.' },
];

const COMMITMENTS = [
  {
    icon: Globe,
    title: 'Global discovery',
    copy: 'Connect across borders with people, creators, and topic-driven communities using structured search, verified profiles, and creator channels.',
    accent: 'text-[var(--arv-info)]',
  },
  {
    icon: ShieldCheck,
    title: 'Privacy and safety first',
    copy: 'Granular visibility scopes, bidirectional blocking and muting, verified sessions, and dedicated moderation reporting protect every member.',
    accent: 'text-[var(--arv-success)]',
  },
  {
    icon: Sparkles,
    title: 'Creator economy',
    copy: 'Transparent digital gifting, collaborative brand campaigns, and Stripe Connect payouts help original creators build sustainable audiences.',
    accent: 'text-arvdoul-purple',
  },
];

export default function AboutScreen() {
  const { isDark } = useTheme();
  const secondaryText = isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary';
  const mutedText = isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary';

  return (
    <PublicPageLayout
      title="About Arvdoul — Global Creator & Community Network"
      description="Learn about Arvdoul, our mission to build a safe, creative, and globally connected social platform with real creator tools and community governance."
      canonicalPath="/about"
      plain
    >
      <div className="space-y-6 sm:space-y-8">
        <section className="relative overflow-hidden rounded-[28px] arv-glass-f p-6 sm:p-10 lg:p-12">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            <div
              className="absolute -right-24 -top-28 h-80 w-80 rounded-full blur-3xl opacity-40"
              style={{ background: `radial-gradient(circle, ${brandRgba(0.34)} 0%, transparent 72%)` }}
            />
            <div
              className="absolute -bottom-28 left-1/3 h-64 w-64 rounded-full blur-3xl opacity-25"
              style={{ background: `radial-gradient(circle, ${brandRgba(0.22)} 0%, transparent 72%)` }}
            />
          </div>

          <div className="relative grid items-center gap-8 lg:grid-cols-[1.25fr_0.75fr]">
            <div>
              <span
                className="inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-onmedia shadow-sm"
                style={{ background: BRAND_GRADIENT }}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Platform overview
              </span>
              <h1 className="mt-5 max-w-3xl text-4xl font-black leading-[1.05] tracking-tight sm:text-5xl lg:text-[3.5rem]">
                Built for global creators and authentic communities.
              </h1>
              <p className={cn('mt-5 max-w-2xl text-base leading-relaxed sm:text-lg', secondaryText)}>
                Arvdoul brings social publishing, short-form Sparks video, live audio Spaces, real-time messaging, and transparent creator monetization together in one unified social network.
              </p>

              <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                <Link
                  to="/signup/step1"
                  className="min-h-[48px] rounded-xl px-5 text-sm font-bold text-onmedia inline-flex items-center justify-center gap-2 shadow-md transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <span>Create your account</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <Link
                  to="/contact"
                  className={cn(
                    'min-h-[48px] rounded-xl border px-5 text-sm font-semibold inline-flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark
                      ? 'border-white/[0.15] text-arv-ink-muted hover:bg-white/[0.06]'
                      : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                  )}
                >
                  Contact support
                </Link>
              </div>
            </div>

            <div className="arv-glass-c rounded-3xl p-5 sm:p-6">
              <p className={cn('text-[11px] font-bold uppercase tracking-[0.16em]', mutedText)}>
                One network
              </p>
              <h2 className="mt-2 text-lg font-extrabold tracking-tight">Four ways to belong</h2>
              <ul className="mt-4 space-y-3">
                {CAPABILITIES.map(({ icon: Icon, title, copy }) => (
                  <li key={title} className="flex items-start gap-3">
                    <span
                      className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-onmedia shadow-sm"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-bold">{title}</p>
                      <p className={cn('text-xs leading-relaxed', secondaryText)}>{copy}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section aria-label="Platform commitments">
          <div className="mb-4">
            <p className={cn('text-[11px] font-bold uppercase tracking-[0.16em]', mutedText)}>
              What we protect
            </p>
            <h2 className="mt-1.5 text-2xl font-extrabold tracking-tight sm:text-3xl">
              A social network with a spine.
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {COMMITMENTS.map(({ icon: Icon, title, copy, accent }) => (
              <article key={title} className="arv-glass-c rounded-2xl p-6">
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-arv-surface-inset">
                  <Icon className={cn('h-5 w-5', accent)} aria-hidden="true" />
                </span>
                <h3 className="mt-4 text-base font-bold tracking-tight">{title}</h3>
                <p className={cn('mt-2 text-sm leading-relaxed', secondaryText)}>{copy}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="arv-glass-c relative overflow-hidden rounded-[28px] p-6 sm:p-8">
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-1"
            style={{ background: BRAND_GRADIENT }}
          />
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="max-w-2xl">
              <p className={cn('text-[11px] font-bold uppercase tracking-[0.16em]', mutedText)}>
                Trust and support
              </p>
              <h2 className="mt-1.5 text-xl font-extrabold tracking-tight sm:text-2xl">
                Talk to the people behind the nation.
              </h2>
              <p className={cn('mt-2 text-sm leading-relaxed', secondaryText)}>
                Review our platform policies or contact us directly for support, partnerships, or compliance inquiries.
              </p>
            </div>
            <Link
              to="/help"
              className="arv-glass-c min-h-[44px] shrink-0 rounded-xl px-4 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors hover:border-arvdoul-purple/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Visit the Help Center
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </section>
      </div>
    </PublicPageLayout>
  );
}
