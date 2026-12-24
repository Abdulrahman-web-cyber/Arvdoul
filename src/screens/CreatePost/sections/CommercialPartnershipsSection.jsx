// src/screens/CreatePost/sections/CommercialPartnershipsSection.jsx
import { logger as __log } from '../../../utils/Logger.js';
import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useCreatePostServices, useCreatePostState } from '../CreatePostContext.jsx';
import { COMMERCIAL_TYPES, INPUT_CLASS, SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import collaborationService from '../../../services/collaborationService.js';
import creatorEarningsService from '../../../services/creatorEarningsService.js';

export default function CommercialPartnershipsSection() {
  const { state, dispatch } = useCreatePostState();
  const { searchUsers } = useCreatePostServices();
  const [partnerQuery, setPartnerQuery] = useState('');
  const [partnerResults, setPartnerResults] = useState([]);
  const [issuingAuth, setIssuingAuth] = useState(false);
  const [savedLinks, setSavedLinks] = useState([]);
  const [savedCodes, setSavedCodes] = useState([]);

  const commercial = state.commercialSettings || {};
  const disclosureType = commercial.disclosureType || 'none';

  const updateCommercial = (patch) => {
    dispatch({ type: 'SET_COMMERCIAL_SETTINGS', payload: patch });
  };

  useEffect(() => {
    if (disclosureType === 'none') return undefined;
    let active = true;
    creatorEarningsService
      .listAffiliateAssets()
      .then((res) => {
        if (!active) return;
        setSavedLinks(Array.isArray(res?.affiliateLinks) ? res.affiliateLinks : []);
        setSavedCodes(Array.isArray(res?.promoCodes) ? res.promoCodes : []);
      })
      .catch((err) => {
        __log.warn('[CommercialPartnershipsSection] Affiliate assets load skipped:', err?.message);
      });
    return () => {
      active = false;
    };
  }, [disclosureType]);

  const handlePartnerSearch = async (val) => {
    setPartnerQuery(val);
    if (val.trim().length < 2) {
      setPartnerResults([]);
      return;
    }
    try {
      const users = await searchUsers(val.trim());
      setPartnerResults(users || []);
    } catch (err) {
      __log.warn('[CommercialPartnershipsSection] Partner search failed:', err?.message);
      setPartnerResults([]);
    }
  };

  const handleIssueAdAuthCode = async () => {
    if (!commercial.brandPartnerId) {
      toast.error('Select a brand partner first to issue a revocable ad authorization code.');
      return;
    }
    if (!state.editPostId) {
      updateCommercial({ allowPartnerPromotion: true });
      toast.info('Partner promotion enabled — the revocable ad authorization code will be issued automatically once this post publishes.');
      return;
    }
    setIssuingAuth(true);
    try {
      const res = await collaborationService.grantAdAuthorization({
        partnerId: commercial.brandPartnerId,
        partnerName: commercial.brandPartnerName || 'Brand Partner',
        postId: state.editPostId,
        expiresInDays: 30,
      });
      if (res?.authCode) {
        updateCommercial({
          adAuthorizationId: res.authorizationId || null,
          adAuthorizationCode: res.authCode,
          allowPartnerPromotion: true,
        });
        toast.success('Ad authorization code generated (expires in 30 days, revocable anytime).');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not generate ad authorization code.');
    } finally {
      setIssuingAuth(false);
    }
  };

  return (
    <section
      id="composer-section-commercial"
      aria-labelledby="heading-commercial"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex items-center gap-2.5">
        <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-xs tabular-nums">
          05
        </span>
        <div>
          <h3 id="heading-commercial" className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
            Commercial &amp; Brand Partnerships
          </h3>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            Transparent separation: organic vs own promotion vs paid partnership vs sponsored ad
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {COMMERCIAL_TYPES.map((type) => {
          const active = disclosureType === type.id;
          return (
            <button
              key={type.id}
              type="button"
              onClick={() => updateCommercial({ disclosureType: type.id })}
              className={`p-3 rounded-xl border text-left transition-all ${
                active
                  ? 'border-arvdoul-indigo/50 dark:border-[color-mix(in_srgb,var(--arv-brand-electric)_45%,transparent)] bg-arvdoul-indigo/8 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)]'
                  : 'border-arv-line dark:border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_75%,transparent)] dark:bg-arv-surface-raised'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-arv-ink dark:text-arv-ink">
                  {type.label}
                </span>
                {type.badge && (
                  <span className="text-[10px] font-semibold text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                    {type.badge}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary mt-1">
                {type.description}
              </p>
            </button>
          );
        })}
      </div>

      {disclosureType === 'paid_partnership' && (
        <div className="p-3.5 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] bg-[var(--arv-warning)]/[0.06] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-arv-ink dark:text-arv-ink">
              Brand Partner Tag &amp; Ad Authorization
            </span>
            {commercial.brandPartnerName && (
              <button
                type="button"
                onClick={() =>
                  updateCommercial({
                    brandPartnerId: '',
                    brandPartnerName: '',
                    brandPartnerHandle: '',
                    adAuthorizationCode: '',
                    adAuthorizationId: null,
                  })
                }
                className="text-xs text-[var(--arv-error)] hover:underline"
              >
                Clear partner
              </button>
            )}
          </div>

          {commercial.brandPartnerName ? (
            <div className="p-2.5 rounded-lg bg-white dark:bg-arv-surface-raised border border-arv-line dark:border-white/[0.08] flex items-center justify-between gap-2 text-xs">
              <div>
                <p className="font-semibold text-arv-ink dark:text-arv-ink">
                  {commercial.brandPartnerName}
                </p>
                {commercial.brandPartnerHandle && (
                  <p className="text-arv-ink-secondary dark:text-arv-ink-secondary">
                    @{commercial.brandPartnerHandle}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={handleIssueAdAuthCode}
                disabled={issuingAuth}
                style={{ background: BRAND_GRADIENT }}
                className="min-h-[44px] px-3.5 py-2 rounded-xl text-onmedia text-xs font-semibold disabled:opacity-50 shadow-sm"
              >
                {issuingAuth ? 'Generating...' : 'Generate Ad Auth Code'}
              </button>
            </div>
          ) : (
            <div>
              <input
                aria-label="Search brand partner account"
                type="text"
                value={partnerQuery}
                onChange={(e) => handlePartnerSearch(e.target.value)}
                placeholder="Search brand account on Arvdoul..."
                className={INPUT_CLASS}
              />
              {partnerResults.length > 0 && (
                <div className="mt-1.5 rounded-xl border border-arv-line dark:border-white/[0.09] bg-white dark:bg-arv-surface-raised max-h-36 overflow-y-auto divide-y divide-[var(--arv-border-subtle)] dark:divide-white/[0.06]">
                  {partnerResults.map((u) => (
                    <button
                      key={u.uid || u.id}
                      type="button"
                      onClick={() => {
                        updateCommercial({
                          brandPartnerId: u.uid || u.id,
                          brandPartnerName: u.displayName || u.name || u.username,
                          brandPartnerHandle: u.username || '',
                        });
                        setPartnerQuery('');
                        setPartnerResults([]);
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised flex items-center justify-between"
                    >
                      <span className="font-semibold text-arv-ink dark:text-arv-ink">{u.displayName || u.name || u.username}</span>
                      {u.username && <span className="text-arv-ink-muted">@{u.username}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {commercial.adAuthorizationCode && (
            <div className="p-2.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_25%,transparent)] flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <span className="text-[var(--arv-success)] dark:text-[var(--arv-success)] font-semibold block">
                  Active Ad Authorization Code
                </span>
                <span className="font-mono text-arv-ink dark:text-arv-ink">
                  {commercial.adAuthorizationCode}
                </span>
              </div>
              <ShieldCheck className="w-4 h-4 text-[var(--arv-success)] shrink-0" />
            </div>
          )}
        </div>
      )}

      {disclosureType !== 'none' && (
        <div className="space-y-3 pt-1">
          {(savedLinks.length > 0 || savedCodes.length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
              {savedLinks.length > 0 && (
                <div>
                  <label
                    htmlFor="commercial-saved-affiliate"
                    className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
                  >
                    Reuse Saved Tracked Link
                  </label>
                  <select
                    id="commercial-saved-affiliate"
                    value={commercial.affiliateLinkId || ''}
                    onChange={(e) => {
                      const selected = savedLinks.find((l) => l.id === e.target.value);
                      if (selected) {
                        updateCommercial({
                          affiliateLinkId: selected.id,
                          affiliateUrl: selected.destinationUrl || '',
                          ctaUrl: selected.destinationUrl || '',
                          affiliateLabel: selected.label || '',
                          productTag: commercial.productTag || selected.label || '',
                        });
                      } else {
                        updateCommercial({ affiliateLinkId: null });
                      }
                    }}
                    className={INPUT_CLASS}
                  >
                    <option value="">Custom or new tracked URL</option>
                    {savedLinks.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label || l.destinationUrl} ({l.commissionRatePct || 10}% comm.)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {savedCodes.length > 0 && (
                <div>
                  <label
                    htmlFor="commercial-saved-promo"
                    className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
                  >
                    Reuse Saved Promo Code
                  </label>
                  <select
                    id="commercial-saved-promo"
                    value={savedCodes.some((c) => c.code === commercial.promoCode) ? commercial.promoCode : ''}
                    onChange={(e) => {
                      if (e.target.value) updateCommercial({ promoCode: e.target.value });
                    }}
                    className={INPUT_CLASS}
                  >
                    <option value="">Select promo code...</option>
                    {savedCodes.map((c) => (
                      <option key={c.id} value={c.code}>
                        {c.code}{c.discountText ? ` · ${c.discountText}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="commercial-product-tag"
                className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
              >
                Product or Service Tag
              </label>
              <input
                id="commercial-product-tag"
                type="text"
                value={commercial.productTag || ''}
                onChange={(e) => updateCommercial({ productTag: e.target.value })}
                placeholder="e.g. Studio Headphones Pro"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label
                htmlFor="commercial-promo-code"
                className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
              >
                Promo / Discount Code
              </label>
              <input
                id="commercial-promo-code"
                type="text"
                value={commercial.promoCode || ''}
                onChange={(e) => updateCommercial({ promoCode: e.target.value.toUpperCase() })}
                placeholder="e.g. ARVDOUL20"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label
                htmlFor="commercial-affiliate-url"
                className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
              >
                Affiliate / Destination URL
              </label>
              <input
                id="commercial-affiliate-url"
                type="url"
                value={commercial.affiliateUrl || ''}
                onChange={(e) =>
                  updateCommercial({
                    affiliateUrl: e.target.value,
                    ctaUrl: e.target.value,
                    affiliateLinkId: null,
                  })
                }
                placeholder="https://example.com/offer"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label
                htmlFor="commercial-cta-label"
                className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1"
              >
                Call-to-Action Label
              </label>
              <input
                id="commercial-cta-label"
                type="text"
                value={commercial.ctaLabel || 'Learn More'}
                onChange={(e) => updateCommercial({ ctaLabel: e.target.value })}
                placeholder="Learn More / Shop Now"
                className={INPUT_CLASS}
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
