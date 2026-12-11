// src/shared/jurisdictionCatalog.cjs
//
// Canonical Stripe Connect Express payout jurisdiction catalog, restriction
// guidance, and creator tax classification definitions shared by client UI
// and Cloud Functions. Run `npm run sync:shared` after editing.

const STRIPE_CONNECT_SUPPORTED_COUNTRIES = Object.freeze({
  US: Object.freeze({ code: 'US', name: 'United States', currency: 'USD', railsLabel: 'ACH / Instant Debit', formHint: 'w9_confirmed' }),
  GB: Object.freeze({ code: 'GB', name: 'United Kingdom', currency: 'GBP', railsLabel: 'Faster Payments / BACS', formHint: 'w8ben_confirmed' }),
  CA: Object.freeze({ code: 'CA', name: 'Canada', currency: 'CAD', railsLabel: 'EFT / Interac', formHint: 'w8ben_confirmed' }),
  AU: Object.freeze({ code: 'AU', name: 'Australia', currency: 'AUD', railsLabel: 'BECS Direct Credit', formHint: 'w8ben_confirmed' }),
  DE: Object.freeze({ code: 'DE', name: 'Germany', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  FR: Object.freeze({ code: 'FR', name: 'France', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  IE: Object.freeze({ code: 'IE', name: 'Ireland', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  NL: Object.freeze({ code: 'NL', name: 'Netherlands', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  ES: Object.freeze({ code: 'ES', name: 'Spain', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  IT: Object.freeze({ code: 'IT', name: 'Italy', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  SE: Object.freeze({ code: 'SE', name: 'Sweden', currency: 'SEK', railsLabel: 'Bankgirot / SEPA', formHint: 'w8ben_confirmed' }),
  DK: Object.freeze({ code: 'DK', name: 'Denmark', currency: 'DKK', railsLabel: 'NemKonto / SEPA', formHint: 'w8ben_confirmed' }),
  NO: Object.freeze({ code: 'NO', name: 'Norway', currency: 'NOK', railsLabel: 'NICS Bank Transfer', formHint: 'w8ben_confirmed' }),
  CH: Object.freeze({ code: 'CH', name: 'Switzerland', currency: 'CHF', railsLabel: 'SIC Bank Transfer', formHint: 'w8ben_confirmed' }),
  AT: Object.freeze({ code: 'AT', name: 'Austria', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  BE: Object.freeze({ code: 'BE', name: 'Belgium', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  FI: Object.freeze({ code: 'FI', name: 'Finland', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  PT: Object.freeze({ code: 'PT', name: 'Portugal', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  PL: Object.freeze({ code: 'PL', name: 'Poland', currency: 'PLN', railsLabel: 'Elixir / SEPA', formHint: 'w8ben_confirmed' }),
  CZ: Object.freeze({ code: 'CZ', name: 'Czech Republic', currency: 'CZK', railsLabel: 'CERTIS Bank Transfer', formHint: 'w8ben_confirmed' }),
  LU: Object.freeze({ code: 'LU', name: 'Luxembourg', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  GR: Object.freeze({ code: 'GR', name: 'Greece', currency: 'EUR', railsLabel: 'SEPA Credit Transfer', formHint: 'w8ben_confirmed' }),
  SG: Object.freeze({ code: 'SG', name: 'Singapore', currency: 'SGD', railsLabel: 'FAST / GIRO', formHint: 'w8ben_confirmed' }),
  JP: Object.freeze({ code: 'JP', name: 'Japan', currency: 'JPY', railsLabel: 'Zengin Bank Transfer', formHint: 'w8ben_confirmed' }),
  NZ: Object.freeze({ code: 'NZ', name: 'New Zealand', currency: 'NZD', railsLabel: 'BECS Direct Credit', formHint: 'w8ben_confirmed' }),
  MX: Object.freeze({ code: 'MX', name: 'Mexico', currency: 'MXN', railsLabel: 'SPEI / CLABE', formHint: 'w8ben_confirmed' }),
  BR: Object.freeze({ code: 'BR', name: 'Brazil', currency: 'BRL', railsLabel: 'TED / PIX Bank Settlement', formHint: 'w8ben_confirmed' }),
  AE: Object.freeze({ code: 'AE', name: 'United Arab Emirates', currency: 'AED', railsLabel: 'UAEFTS Bank Transfer', formHint: 'w8ben_confirmed' }),
  HK: Object.freeze({ code: 'HK', name: 'Hong Kong', currency: 'HKD', railsLabel: 'HKICL / FPS', formHint: 'w8ben_confirmed' }),
  MY: Object.freeze({ code: 'MY', name: 'Malaysia', currency: 'MYR', railsLabel: 'IBG / DuitNow', formHint: 'w8ben_confirmed' }),
  TH: Object.freeze({ code: 'TH', name: 'Thailand', currency: 'THB', railsLabel: 'BAHTNET / Bank Transfer', formHint: 'w8ben_confirmed' }),
});

const PAYOUT_UNSUPPORTED_COUNTRIES = Object.freeze({
  NG: Object.freeze({
    code: 'NG',
    name: 'Nigeria',
    reason: 'Stripe Connect Express payouts are not currently supported for Nigeria.',
    guidance: 'You can purchase coins and sponsor creators using eligible international cards, while creator bank payouts in Nigeria require an approved local payout rail partner (pending integration).',
  }),
  GH: Object.freeze({
    code: 'GH',
    name: 'Ghana',
    reason: 'Stripe Connect Express payouts are not currently supported for Ghana.',
    guidance: 'Local bank payouts in Ghana are unavailable until a regional payout rail is enabled.',
  }),
  KE: Object.freeze({
    code: 'KE',
    name: 'Kenya',
    reason: 'Stripe Connect Express payouts are not currently supported for Kenya.',
    guidance: 'Local bank/mobile-money payouts in Kenya are unavailable until a regional payout rail is enabled.',
  }),
  ZA: Object.freeze({
    code: 'ZA',
    name: 'South Africa',
    reason: 'Stripe Connect Express payouts are not currently supported for South Africa on this merchant account.',
    guidance: 'Please check back when regional payout rails open.',
  }),
  IN: Object.freeze({
    code: 'IN',
    name: 'India',
    reason: 'Stripe Connect Express onboarding in India requires entity-level cross-border regulatory approval not yet active.',
    guidance: 'Creator earnings accrue safely in your ledger until local payout onboarding opens.',
  }),
  PK: Object.freeze({
    code: 'PK',
    name: 'Pakistan',
    reason: 'Stripe Connect Express payouts are not available in Pakistan.',
    guidance: 'Earnings stay safely reserved in your creator balance.',
  }),
  BD: Object.freeze({
    code: 'BD',
    name: 'Bangladesh',
    reason: 'Stripe Connect Express payouts are not available in Bangladesh.',
    guidance: 'Earnings stay safely reserved in your creator balance.',
  }),
  PH: Object.freeze({
    code: 'PH',
    name: 'Philippines',
    reason: 'Stripe Connect Express payouts are not enabled for the Philippines on this platform.',
    guidance: 'Earnings stay safely reserved in your creator balance.',
  }),
  ID: Object.freeze({
    code: 'ID',
    name: 'Indonesia',
    reason: 'Stripe Connect Express cross-border payouts require local entity onboarding.',
    guidance: 'Earnings stay safely reserved in your creator balance.',
  }),
});

const CREATOR_TAX_CLASSIFICATIONS = Object.freeze({
  individual_us: Object.freeze({
    id: 'individual_us',
    label: 'U.S. Individual / Sole Proprietor',
    recommendedForm: 'w9_confirmed',
    requiresUsResidency: true,
  }),
  business_us: Object.freeze({
    id: 'business_us',
    label: 'U.S. Registered Business / LLC / Corp',
    recommendedForm: 'w9_confirmed',
    requiresUsResidency: true,
  }),
  non_us_individual: Object.freeze({
    id: 'non_us_individual',
    label: 'Non-U.S. Individual Creator (W-8BEN)',
    recommendedForm: 'w8ben_confirmed',
    requiresUsResidency: false,
  }),
  non_us_entity: Object.freeze({
    id: 'non_us_entity',
    label: 'Non-U.S. Business / Entity (W-8BEN-E)',
    recommendedForm: 'w8ben_confirmed',
    requiresUsResidency: false,
  }),
});

const TAX_DECLARATION_STATUSES = Object.freeze([
  'unverified',
  'declared',
  'w9_confirmed',
  'w8ben_confirmed',
]);

function normalizeCountryCode(raw) {
  const cleaned = String(raw || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(cleaned) ? cleaned : '';
}

function validatePayoutJurisdiction(countryCode) {
  const code = normalizeCountryCode(countryCode);
  if (!code) {
    return {
      allowed: false,
      code: '',
      name: 'Unknown',
      currency: null,
      reason: 'A valid 2-letter ISO country code is required before creating a payout account.',
      guidance: 'Select your country of legal tax residence.',
    };
  }

  const supported = STRIPE_CONNECT_SUPPORTED_COUNTRIES[code];
  if (supported) {
    return {
      allowed: true,
      ...supported,
      reason: null,
      guidance: `Supported via Stripe Connect Express (${supported.currency} · ${supported.railsLabel}).`,
    };
  }

  const knownUnsupported = PAYOUT_UNSUPPORTED_COUNTRIES[code];
  if (knownUnsupported) {
    return {
      allowed: false,
      code,
      name: knownUnsupported.name,
      currency: null,
      reason: knownUnsupported.reason,
      guidance: knownUnsupported.guidance,
    };
  }

  return {
    allowed: false,
    code,
    name: code,
    currency: null,
    reason: `Stripe Connect Express payouts are not currently enabled for country code ${code}.`,
    guidance: 'Your creator earnings remain safe in your Arvdoul ledger until payouts launch in your jurisdiction or an eligible payout rail is selected.',
  };
}

function getPayoutCountriesCatalog() {
  const supported = Object.values(STRIPE_CONNECT_SUPPORTED_COUNTRIES).map((c) => ({
    ...c,
    supported: true,
  }));
  const restricted = Object.values(PAYOUT_UNSUPPORTED_COUNTRIES).map((c) => ({
    ...c,
    currency: null,
    railsLabel: 'Unavailable (waitlist)',
    supported: false,
  }));
  return {
    supported: supported.sort((a, b) => a.name.localeCompare(b.name)),
    restricted: restricted.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

module.exports = {
  STRIPE_CONNECT_SUPPORTED_COUNTRIES,
  PAYOUT_UNSUPPORTED_COUNTRIES,
  CREATOR_TAX_CLASSIFICATIONS,
  TAX_DECLARATION_STATUSES,
  normalizeCountryCode,
  validatePayoutJurisdiction,
  getPayoutCountriesCatalog,
};
