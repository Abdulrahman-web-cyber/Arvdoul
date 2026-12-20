// src/screens/Public/AboutScreen.jsx
//
// Public institutional overview of Arvdoul for visitors, search crawlers, and
// Google AdSense site review verification.

import { Link } from 'react-router-dom';
import { Globe, ShieldCheck, Sparkles, Users } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import PublicPageLayout from './PublicPageLayout.jsx';

export default function AboutScreen() {
  const { isDark } = useTheme();

  return (
    <PublicPageLayout
      title="About Arvdoul — Global Creator & Community Network"
      description="Learn about Arvdoul, our mission to build a safe, creative, and globally connected social platform with real creator tools and community governance."
      canonicalPath="/about"
    >
      <div className="space-y-10">
        <section className="space-y-4">
          <span
            className="inline-block text-xs font-bold uppercase tracking-widest text-white px-3 py-1 rounded-md"
            style={{ background: BRAND_GRADIENT }}
          >
            Platform Overview
          </span>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight">
            Built for Global Creators and Authentic Communities
          </h1>
          <p className={cn('text-base sm:text-lg leading-relaxed max-w-2xl', isDark ? 'text-slate-300' : 'text-slate-600')}>
            Arvdoul brings social publishing, short-form Sparks video, live audio Spaces, real-time messaging, and transparent creator monetization together in one unified social network.
          </p>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <article className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[#03071B]/60 border-white/[0.08]' : 'bg-[#F6F8FC] border-slate-200')}>
            <Globe className="w-5 h-5 text-sky-500" aria-hidden="true" />
            <h2 className="text-base font-bold">Global Discovery</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
              Connect across borders with people, creators, and topic-driven communities using structured search, verified profiles, and creator channels.
            </p>
          </article>

          <article className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[#03071B]/60 border-white/[0.08]' : 'bg-[#F6F8FC] border-slate-200')}>
            <ShieldCheck className="w-5 h-5 text-emerald-500" aria-hidden="true" />
            <h2 className="text-base font-bold">Privacy &amp; Safety First</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
              Granular visibility scopes, bidirectional blocking and muting, verified sessions, and dedicated moderation reporting protect every member.
            </p>
          </article>

          <article className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[#03071B]/60 border-white/[0.08]' : 'bg-[#F6F8FC] border-slate-200')}>
            <Sparkles className="w-5 h-5 text-arvdoul-purple" aria-hidden="true" />
            <h2 className="text-base font-bold">Creator Economy</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
              Audited digital gifting, collaborative brand campaigns, and Stripe Connect payouts help original creators build sustainable audiences.
            </p>
          </article>
        </section>

        <section className={cn('rounded-2xl border p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4', isDark ? 'bg-[#03071B]/60 border-white/[0.08]' : 'bg-[#F6F8FC] border-slate-200')}>
          <div className="space-y-1">
            <h2 className="text-lg font-bold flex items-center gap-2">
              <Users className="w-5 h-5 text-sky-500" aria-hidden="true" />
              <span>Join the Community or Reach Trust &amp; Support</span>
            </h2>
            <p className={cn('text-sm', isDark ? 'text-slate-300' : 'text-slate-600')}>
              Review our platform policies or contact us directly for support, partnerships, or compliance inquiries.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/contact"
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold border inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'border-white/[0.15] text-slate-100 hover:bg-white/[0.06]' : 'border-slate-300 text-slate-800 hover:bg-slate-100'
              )}
            >
              Contact Support
            </Link>
            <Link
              to="/signup/step1"
              className="min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-white inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              Create Account
            </Link>
          </div>
        </section>
      </div>
    </PublicPageLayout>
  );
}
