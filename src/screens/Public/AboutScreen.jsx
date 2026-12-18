// src/screens/Public/AboutScreen.jsx
import { Link } from 'react-router-dom';
import PublicPageLayout from './PublicPageLayout.jsx';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';

const PLATFORM_PILLARS = [
  {
    title: 'Social Feed, Vibes & Sparks',
    detail:
      'Share updates, temporary 24-hour Vibes stories, and multi-format Sparks short videos with granular audience and privacy controls.',
  },
  {
    title: 'Communities, Events & Messaging',
    detail:
      'Organize interest-based communities, host local or global events, and connect through private chats, groups, and real-time calls.',
  },
  {
    title: 'Trust, Safety & Moderation',
    detail:
      'Zero-tolerance enforcement against explicit abuse, mutual account blocking and muting across every feed, and transparent report review.',
  },
  {
    title: 'Creator Ecosystem & Fair Monetization',
    detail:
      'Support creators through verified coin tips, memberships, and server-reconciled earnings—alongside policy-compliant advertising governance.',
  },
];

export default function AboutScreen() {
  const { isDark } = useTheme();
  const body = isDark ? 'text-slate-200' : 'text-slate-700';
  const muted = isDark ? 'text-slate-400' : 'text-slate-600';
  const divider = isDark ? 'border-white/[0.08]' : 'border-slate-200';

  return (
    <PublicPageLayout
      title="About Arvdoul"
      description="Learn about Arvdoul — a global social platform and digital nation built around communities, creative expression, privacy, and trust."
      canonicalPath="/about"
    >
      <article className="space-y-8">
        <header className={cn('pb-6 border-b space-y-3', divider)}>
          <p className={cn('text-xs font-medium', muted)}>
            About the Platform · https://arvdoul-8057b.web.app/
          </p>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight">
            Built as a Connected Digital Nation
          </h1>
          <p className={cn('text-base leading-relaxed max-w-2xl', body)}>
            Arvdoul brings together social feeds, short-form Sparks videos, ephemeral Vibes,
            communities, events, and creator tools in one unified platform designed for safety,
            speed, and user control.
          </p>
        </header>

        <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {PLATFORM_PILLARS.map((pillar) => (
            <div
              key={pillar.title}
              className={cn(
                'p-5 rounded-2xl border',
                isDark ? 'bg-white/[0.03] border-white/[0.08]' : 'bg-slate-50/70 border-slate-200/80'
              )}
            >
              <h2 className="text-base font-bold mb-2">{pillar.title}</h2>
              <p className={cn('text-sm leading-relaxed', muted)}>{pillar.detail}</p>
            </div>
          ))}
        </section>

        <section className={cn('pt-6 border-t space-y-3', divider)}>
          <h2 className="text-lg font-bold">Privacy, Transparency &amp; Publisher Governance</h2>
          <p className={cn('text-sm sm:text-base leading-relaxed', body)}>
            Every public surface on Arvdoul is backed by clear privacy scopes, server-authoritative
            account protections, and fail-closed advertising controls that respect user consent and
            keep private, financial, and messaging screens completely free of third-party ad networks.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              to="/privacy"
              className="min-h-[44px] px-5 py-2.5 rounded-xl text-xs font-bold text-white inline-flex items-center hover:opacity-95 transition-opacity"
              style={{ background: BRAND_GRADIENT }}
            >
              Read Privacy Policy
            </Link>
            <Link
              to="/contact"
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border inline-flex items-center',
                isDark
                  ? 'border-white/15 text-slate-200 hover:bg-white/5'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50'
              )}
            >
              Contact Arvdoul
            </Link>
          </div>
        </section>
      </article>
    </PublicPageLayout>
  );
}
