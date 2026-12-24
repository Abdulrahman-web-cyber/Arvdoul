// src/screens/Public/LegalDocumentScreen.jsx
//
// Public legal documentation views for /privacy, /terms, and /cookies,
// including direct ad/cookie consent controls required for Google AdSense review.

import { FileText, SlidersHorizontal } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useConsent } from '../../context/ConsentContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import PublicPageLayout from './PublicPageLayout.jsx';

const DOCUMENTS = {
  privacy: {
    title: 'Privacy Policy',
    subtitle: 'How Arvdoul collects, protects, and lets you control your account and content data.',
    sections: [
      {
        heading: '1. Account and Profile Information',
        body: 'When you register for Arvdoul, we store the profile details you choose to provide such as display name, username, biography, avatar, and privacy preferences. Sensitive contact details and verification metadata are isolated in private user records.',
      },
      {
        heading: '2. Content, Media, and Safety Processing',
        body: 'Posts, Vibes, Sparks videos, messages, and media attachments are governed by your chosen visibility scope (public, followers, or private). Media uploads are validated server-side and stored in access-controlled object storage buckets.',
      },
      {
        heading: '3. Advertising & Third-Party Partners',
        body: 'Where enabled and consented, Arvdoul works with Google AdSense and Google AdMob to display policy-compliant ads. Personalized ads are disabled unless granted in your consent settings, and financial checkout screens never display third-party ads.',
      },
      {
        heading: '4. Your Data Rights & Deletion',
        body: 'You can export your account data or schedule permanent account deletion directly inside Settings. Deleted accounts trigger cascading removal of personal records, social edges, and associated media assets.',
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    subtitle: 'Rules governing respectful participation, intellectual property, and creator monetization on Arvdoul.',
    sections: [
      {
        heading: '1. Eligibility & Account Security',
        body: 'You are responsible for maintaining accurate account credentials and verifying your contact method. Automated abuse, impersonation, harassment, and attempts to bypass access controls are strictly prohibited.',
      },
      {
        heading: '2. User Content & Licensing',
        body: 'You retain ownership of original posts, videos, audio, and artwork you publish on Arvdoul. By posting publicly or to followers, you grant Arvdoul a limited license to host, optimize, and deliver that content in accordance with your visibility settings.',
      },
      {
        heading: '3. Virtual Currency & Creator Payouts',
        body: 'Coins are purchased digital items and are not redeemable directly for cash outside authorized creator monetization settlements. Creator earnings and Stripe Connect payouts are subject to compliance verification and fraud holds.',
      },
      {
        heading: '4. Moderation & Enforcement',
        body: 'Arvdoul may remove content or restrict accounts that violate community safety standards, copyright law, or advertising policies. Users may submit reports or contact trust and safety via our Contact page.',
      },
    ],
  },
  cookies: {
    title: 'Cookie & Consent Policy',
    subtitle: 'Transparent overview of essential session storage, performance analytics, and advertising cookies.',
    sections: [
      {
        heading: '1. Essential Authentication & Security Storage',
        body: 'Arvdoul uses browser storage strictly required to preserve signed-in sessions, theme preferences, offline upload queues scoped to the active account, and privacy consent choices.',
      },
      {
        heading: '2. Advertising & Measurement Cookies',
        body: 'Google advertising partners may set cookies or use device identifiers to limit ad frequency, prevent invalid traffic, and — only when you consent — tailor ad relevance.',
      },
      {
        heading: '3. Managing or Withdrawing Consent',
        body: 'You may update or withdraw your advertising and analytics consent preferences at any time using the button below or in Account Settings.',
      },
    ],
  },
};

export default function LegalDocumentScreen({ docType = 'privacy' }) {
  const { isDark } = useTheme();
  const { decision, openPreferences } = useConsent();
  const resolvedType = DOCUMENTS[docType] ? docType : 'privacy';
  const doc = DOCUMENTS[resolvedType];

  return (
    <PublicPageLayout
      title={doc.title}
      description={doc.subtitle}
      canonicalPath={`/${resolvedType}`}
    >
      <div className="space-y-8">
        <div className="space-y-3">
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--arv-info)]">
            <FileText className="w-4 h-4" aria-hidden="true" />
            <span>Arvdoul Legal</span>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight">{doc.title}</h1>
          <p className={cn('text-sm sm:text-base leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            {doc.subtitle}
          </p>
        </div>

        <div className="space-y-4">
          {doc.sections.map((section) => (
            <section
              key={section.heading}
              className={cn(
                'rounded-2xl border p-5 sm:p-6 space-y-2',
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]' : 'bg-arv-canvas border-arv-line'
              )}
            >
              <h2 className="text-base sm:text-lg font-bold">{section.heading}</h2>
              <p className={cn('text-sm leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                {section.body}
              </p>
            </section>
          ))}
        </div>

        <section className={cn('rounded-2xl border p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4', isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]' : 'bg-arv-canvas border-arv-line')}>
          <div>
            <h2 className="text-sm font-bold">Advertising &amp; Cookie Consent Settings</h2>
            <p className={cn('text-xs mt-1', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
              Current state: {decision?.state || 'UNKNOWN'} · Review or change your choice anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={openPreferences}
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia inline-flex items-center justify-center gap-2 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Manage Consent</span>
          </button>
        </section>
      </div>
    </PublicPageLayout>
  );
}
