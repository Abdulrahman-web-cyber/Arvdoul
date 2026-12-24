// src/screens/CreatePost/sections/SchedulingLifecycleSection.jsx
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useCreatePostState } from '../CreatePostContext.jsx';
import { INPUT_CLASS, SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { SchedulingPanel } from '../ComposerPanels.jsx';

export default function SchedulingLifecycleSection() {
  const { state, dispatch } = useCreatePostState();
  const lifecycle = state.lifecycleSettings || {};
  const commercial = state.commercialSettings || {};
  const safety = state.safetyAccessibility || {};

  const updateLifecycle = (patch) => {
    dispatch({ type: 'SET_LIFECYCLE_SETTINGS', payload: patch });
  };

  const checklist = [
    {
      label: 'Content ready for selected format',
      ok: Boolean(
        (typeof state.content === 'string' && state.content.trim()) ||
          state.mediaItems?.length ||
          state.typeData?.audio?.url ||
          state.typeData?.link?.url
      ),
    },
    {
      label: 'Commercial disclosure verified',
      ok:
        commercial.disclosureType !== 'paid_partnership' ||
        Boolean(commercial.brandPartnerName || commercial.brandPartnerId),
    },
    {
      label: 'Media & copyright rights confirmed',
      ok: safety.copyrightConfirmed !== false,
    },
  ];

  return (
    <section
      id="composer-section-schedule"
      aria-labelledby="heading-schedule"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-xs tabular-nums">
            10
          </span>
          <div>
            <h3 id="heading-schedule" className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
              Scheduling &amp; Lifecycle
            </h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Publish timing, archival expiration, follower alerts, and readiness review
            </p>
          </div>
        </div>
      </div>

      <SchedulingPanel defaultOpen={true} />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="lifecycle-expires-at"
            className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
          >
            Auto-Archive / Expiration Date (optional)
          </label>
          <input
            id="lifecycle-expires-at"
            type="date"
            value={lifecycle.expiresAt ? String(lifecycle.expiresAt).slice(0, 10) : ''}
            onChange={(e) =>
              updateLifecycle({
                expiresAt: e.target.value ? new Date(`${e.target.value}T23:59:59Z`).toISOString() : null,
              })
            }
            className={INPUT_CLASS}
          />
        </div>

      </div>

      <div className="p-3.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] space-y-2">
        <span className="text-xs font-semibold text-arv-ink dark:text-arv-ink block">
          Pre-Publish Readiness Checklist
        </span>
        <ul className="space-y-1.5 text-xs">
          {checklist.map((item) => (
            <li key={item.label} className="flex items-center gap-2">
              {item.ok ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)] shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />
              )}
              <span className={item.ok ? 'text-arv-ink dark:text-arv-ink' : 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'}>
                {item.label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
