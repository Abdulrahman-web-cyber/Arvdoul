// src/screens/Public/LegalDocumentScreen.jsx
import { Link } from 'react-router-dom';
import { SlidersHorizontal } from 'lucide-react';
import PublicPageLayout from './PublicPageLayout.jsx';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useConsent } from '../../context/ConsentContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';

const DOCUMENTS = {
  privacy: {
    title: 'Privacy Policy',
    description:
      'How Arvdoul collects, stores, secures, and lets you control your account data, content, and privacy preferences.',
    canonicalPath: '/privacy',
    updatedLabel: 'Current Platform Policy',
    sections: [
      {
        heading: '1. Information You Provide',
        body: [
          'When you register or interact on Arvdoul, we collect the details required to run your account, including your chosen handle, display name, authentication contact (email or phone via Firebase Authentication), profile bio, and content you choose to publish (posts, Vibes, Sparks videos, comments, and direct messages).',
          'Profile visibility controls allow you to restrict followers lists, activity, civic titles, creator details, and private account access to approved followers or connections.',
        ],
      },
      {
        heading: '2. Operational & Security Data',
        body: [
          'We process technical session signals such as authentication state, device session identifiers, moderation reports, and rate-limit counters to prevent abuse, protect accounts, and maintain service reliability across Firebase and media storage infrastructure.',
        ],
      },
      {
        heading: '3. Advertising, Consent & Third-Party Partners',
        body: [
          'Arvdoul supports first-party Arvdoul Ads campaigns and may display Google AdSense advertising only on eligible public content surfaces after publisher verification, user consent, and brand-safety checks pass.',
          'You can choose Personalized Advertising, Non-Personalized Advertising, or Reject Advertising at any time using Privacy Choices below or in Account Settings. In the European Economic Area, the United Kingdom, and Switzerland, ad serving remains disabled unless verified consent is granted through an approved Consent Management Platform.',
        ],
      },
      {
        heading: '4. Your Rights (NDPA 2023, GDPR & Global Privacy)',
        body: [
          'Depending on your jurisdiction—including under the Nigeria Data Protection Act (NDPA 2023) and EEA/UK data protection laws—you may access, update, export, or permanently delete your account data directly from Settings or by contacting us at arvdoulplatforms@gmail.com.',
        ],
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    description:
      'Rules governing accounts, community safety, user content, virtual coins, creator payouts, and platform access on Arvdoul.',
    canonicalPath: '/terms',
    updatedLabel: 'Current Platform Terms',
    sections: [
      {
        heading: '1. Eligibility & Account Integrity',
        body: [
          'You are responsible for safeguarding your account credentials and complying with applicable laws in your jurisdiction. Impersonation, automated scraping, or attempts to bypass moderation and security rules are prohibited.',
        ],
      },
      {
        heading: '2. User Content & Zero-Tolerance Safety Standards',
        body: [
          'You retain ownership of content you create and grant Arvdoul a limited licence to host, process, and display it according to your chosen audience and visibility settings.',
          'Child sexual abuse material, sexually explicit pornography, non-consensual intimate content, fraud, harassment, and illegal solicitation are strictly prohibited and subject to immediate removal and account termination.',
        ],
      },
      {
        heading: '3. Virtual Coins, Creator Tips & Payouts',
        body: [
          'Virtual Coins purchased through supported checkout flows are digital platform credits used for creator tips, gifts, and eligible platform features. Advertising views or impressions do not mint Coins or XP.',
          'Creator payouts remain subject to server-side ledger reconciliation, eligibility checks, fraud screening, and connected payout processor verification.',
        ],
      },
      {
        heading: '4. Enforcement, Disclaimers & Governing Law',
        body: [
          'We may suspend or restrict accounts that violate these Terms or pose safety or financial risk. Nothing in these Terms limits non-waivable statutory consumer rights.',
        ],
      },
    ],
  },
  cookies: {
    title: 'Cookie & Advertising Policy',
    description:
      'Transparent disclosure of essential browser storage, consent preferences, and how Google AdSense advertising cookies operate on Arvdoul.',
    canonicalPath: '/cookies',
    updatedLabel: 'Current Disclosure Policy',
    sections: [
      {
        heading: '1. Essential Storage & Session Continuity',
        body: [
          'Arvdoul uses essential browser storage (IndexedDB, localStorage, and sessionStorage) for theme selection, offline queue recovery, authentication persistence, and your recorded privacy consent choice.',
        ],
      },
      {
        heading: '2. Google AdSense & Third-Party Ad Technologies',
        body: [
          'When Google AdSense is enabled for eligible public web surfaces, Google and its partners may use cookies or local storage to serve ads, cap frequency, measure performance, and combat invalid traffic.',
          'If you select Non-Personalized Advertising, Google requests are marked non-personalized and avoid interest-based targeting profiles. If you reject advertising or remain in an unverified EEA/UK/CH state without TCF consent, live AdSense ad requests are suppressed.',
        ],
      },
      {
        heading: '3. Financial, Private & Messaging Exclusions',
        body: [
          'Arvdoul strictly excludes Google AdSense placements from login/registration screens, private direct messaging, audio/video calls, Coins/Wallet checkout surfaces, Settings, Admin consoles, and legal/policy pages.',
        ],
      },
    ],
  },
};

export default function LegalDocumentScreen({ docType = 'privacy' }) {
  const { isDark } = useTheme();
  const { openPreferences, decision } = useConsent();
  const doc = DOCUMENTS[docType] || DOCUMENTS.privacy;

  const muted = isDark ? 'text-slate-400' : 'text-slate-600';
  const bodyColor = isDark ? 'text-slate-200' : 'text-slate-700';
  const divider = isDark ? 'border-white/[0.08]' : 'border-slate-200';

  return (
    <PublicPageLayout
      title={doc.title}
      description={doc.description}
      canonicalPath={doc.canonicalPath}
    >
      <article className="space-y-8">
        <header className={cn('pb-6 border-b space-y-3', divider)}>
          <p className={cn('text-xs font-medium', muted)}>
            Arvdoul Platform Documentation · {doc.updatedLabel}
          </p>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight">
            {doc.title}
          </h1>
          <p className={cn('text-base leading-relaxed max-w-2xl', bodyColor)}>
            {doc.description}
          </p>
        </header>

        <div className="space-y-7">
          {doc.sections.map((section) => (
            <section key={section.heading} className="space-y-2.5">
              <h2 className="text-lg font-bold tracking-tight">{section.heading}</h2>
              {section.body.map((paragraph, index) => (
                <p key={index} className={cn('text-sm sm:text-base leading-relaxed', bodyColor)}>
                  {paragraph}
                </p>
              ))}
            </section>
          ))}
        </div>

        {/* Consent Management Control */}
        <section className={cn('pt-6 border-t space-y-3', divider)}>
          <h2 className="text-base font-bold">Advertising &amp; Cookie Consent Controls</h2>
          <p className={cn('text-sm leading-relaxed', muted)}>
            Current consent state: <span className="font-semibold">{decision?.state || 'UNKNOWN'}</span>{' '}
            · Region mode: <span className="font-semibold">{decision?.regionMode || 'STANDARD'}</span>
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={openPreferences}
              className="min-h-[44px] px-5 py-2.5 rounded-xl text-xs font-bold text-white inline-flex items-center gap-2 cursor-pointer hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
              <span>Manage Privacy &amp; Ad Choices</span>
            </button>
            <Link
              to="/contact"
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border inline-flex items-center transition-colors',
                isDark
                  ? 'border-white/15 text-slate-200 hover:bg-white/5'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50'
              )}
            >
              Contact Privacy Team
            </Link>
          </div>
        </section>

        {/* Honest Publisher Entity Notice */}
        <aside className={cn('pt-6 border-t text-xs leading-relaxed', divider, muted)}>
          <p>
            Operator &amp; Contact Notice: Arvdoul is operated by the Arvdoul platform organization
            (Nigeria). Official contact email:{' '}
            <a href="mailto:arvdoulplatforms@gmail.com" className="underline">
              arvdoulplatforms@gmail.com
            </a>
            . Corporate registration numbers and verified payout banking details are managed strictly
            by the platform owner and are never fabricated in client code.
          </p>
        </aside>
      </article>
    </PublicPageLayout>
  );
}
