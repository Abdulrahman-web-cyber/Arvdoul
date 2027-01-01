// src/config/profileContracts.js
//
// Authoritative definitions for profile identity, visibility scopes, validation rules,
// and privacy models adhering to Blueprint Specification Version 1.0.

/**
 * Profile Classification Types
 * Extensible categorization of user accounts in Arvdoul.
 */
export const PROFILE_TYPES = {
  PERSONAL: 'PERSONAL',
  CREATOR: 'CREATOR',
  BUSINESS: 'BUSINESS',
  ORGANIZATION: 'ORGANIZATION',
  COMMUNITY: 'COMMUNITY'
};

/**
 * Privacy Visibility Scopes
 * Granular access control levels for profile sections and sensitive metadata.
 */
export const VISIBILITY_SCOPES = {
  EVERYONE: 'EVERYONE',
  FOLLOWERS: 'FOLLOWERS',
  CONNECTIONS: 'CONNECTIONS', // Mutual follows / friends
  ONLY_ME: 'ONLY_ME'
};

/**
 * The tabs a profile can open on. `profile.defaultTab` is validated against this
 * list in `validateProfileUpdate`, chosen in Edit Profile ("The tab visitors see
 * first"), and consumed by the profile screens — a tab id added here must render
 * in ProfileTabsBar/ProfileFeedGrid.
 */
export const PROFILE_TABS = Object.freeze(['posts', 'videos', 'reels', 'photos', 'stories', 'audio', 'saved', 'tagged']);

/**
 * Private profile fields.
 *
 * `users/{uid}` is readable by every signed-in user (it is the public profile
 * projection consumed by search, feeds and follower lists). Firestore rules
 * cannot field-mask a readable document, so any field that must not be public
 * lives in `users_private/{uid}` instead, which only the owner and admins may
 * read. These fields must never be written to the public document.
 *
 * Mirrors `touchesPrivateProfileFields()` in firestore.rules; a parity test in
 * firestoreRulesCoverage.test.js keeps the two lists in step.
 */
export const PRIVATE_PROFILE_FIELDS = [
  'email',
  'phoneNumber',
  'emailVerified',
  'phoneVerified',
  'stripeCustomerId',
  'stripeAccountId',
  'stripeSubscriptionId',
  // Financial figures (N324). `users/{uid}` is world-signed-in readable, so a
  // balance there let any signed-in user read anyone's wallet regardless of the
  // owner's `economicStatus` scope. The authoritative balance now lives on
  // `users_private/{uid}` (owner/admin only), written by `functions/coinBalance.js`.
  'coins',
  'lockedCoins',
];

export const PRIVATE_PROFILE_COLLECTION = 'users_private';

/**
 * Split a raw profile payload into the public document fields and the private
 * document fields. Single source of truth for the users/users_private split so
 * a new private field only has to be added to PRIVATE_PROFILE_FIELDS.
 */
export function splitProfileFields(raw = {}) {
  const publicFields = {};
  const privateFields = {};
  for (const [key, value] of Object.entries(raw)) {
    if (PRIVATE_PROFILE_FIELDS.includes(key)) privateFields[key] = value;
    else publicFields[key] = value;
  }
  return { publicFields, privateFields };
}

/**
 * Default Privacy Configuration for new and existing profiles
 */
export const DEFAULT_PROFILE_PRIVACY = {
  profileInfo: VISIBILITY_SCOPES.EVERYONE,
  activity: VISIBILITY_SCOPES.EVERYONE,
  achievements: VISIBILITY_SCOPES.EVERYONE,
  titles: VISIBILITY_SCOPES.EVERYONE,
  communities: VISIBILITY_SCOPES.EVERYONE,
  collections: VISIBILITY_SCOPES.EVERYONE,
  links: VISIBILITY_SCOPES.EVERYONE,
  economicStatus: VISIBILITY_SCOPES.ONLY_ME, // Financial & earnings are private by default
  creatorInfo: VISIBILITY_SCOPES.EVERYONE,
  followersList: VISIBILITY_SCOPES.EVERYONE,
  followingList: VISIBILITY_SCOPES.EVERYONE,
  presence: VISIBILITY_SCOPES.FOLLOWERS // Online status visible to followers by default
};

/**
 * Server-Authoritative Fields
 * Clients must NEVER directly write or mutate these fields.
 * Any attempt to pass them in client update calls is stripped and blocked.
 */
export const SERVER_AUTHORITATIVE_FIELDS = [
  'xp',
  'experience',
  'experienceToNextLevel',
  'level',
  'levelBand',
  // Follower/following counts are maintained by the sharded counters and
  // mirrored onto the document by `functions/userCounters.js` (N431); a client
  // write would let an owner mint standing they do not have.
  'followerCount',
  'followingCount',
  'friendCount',
  // The published-post count is maintained by the server-side
  // `functions/userCounters.js#onPostWrite` trigger (net delta per post
  // create/publish/delete) and reconciled by `reconcileUserPostCounts`; a
  // client write would let an owner mint a post count they do not have (N438).
  'postCount',
  'activeDays',
  'activeDaysCount',
  'activeStreak',
  'longestStreak',
  'lastActiveDate',
  'lastActiveDay',
  'reputation',
  'reputationScore',
  'reputationTier',
  'influence',
  'influenceScore',
  'contribution',
  'contributionScore',
  'titles',
  'activeTitle',
  'achievements',
  'creatorStatus',
  'creatorTier',
  'isCreator',
  'monetizationEligible',
  'coins',
  'coinBalance',
  // `lockedCoins` is the server's withdrawal hold. It is written only by
  // `functions/monetization.js requestWithdrawal` (and released by
  // `withdrawalSettlement`). It is server-authoritative because
  // `getAvailableBalance = coins - lockedCoins`: a client that could lower it
  // would raise its own spendable balance and could request two withdrawals
  // against one balance (the second would settle from the same coins).
  'lockedCoins',
  'earnings',
  'totalEarned',
  'isVerified',
  'accountStatus',
  'roles',
  'role',
  'policyStanding',
  // Live presence is scope-gated in user_presence/{uid} (N321); it is not a
  // client-writable field on users/{uid}.
  'isOnline',
  'lastActive',
  // Engagement metrics computed by functions/userMetrics.js and persisted by
  // evaluateAchievementsForUser; server-write only.
  'metrics',
  'metricsUpdatedAt',
  // Verification category and audit metadata written only by applyVerificationDecision.
  'verifiedType',
  'verifiedCategory',
  'verifiedAt',
  'verifiedBy',
  'verificationRevokedAt',
  'verificationRevokedBy',
  // Subscription entitlement is derived from the Stripe-backed
  // `subscriptions/{uid}` document. A client write would let an owner mint a
  // premium badge or a higher upload tier without paying (N797).
  'isPremium',
  'subscriptionTier',
  'subscriptionStatus',
  'subscription',
  'subscriptionUpdatedAt',
];

/**
 * Validation constraints for user-editable profile fields
 */
export const PROFILE_CONSTRAINTS = {
  DISPLAY_NAME: {
    MIN_LENGTH: 1,
    MAX_LENGTH: 60,
    PATTERN: /^[\p{L}\p{N}\s._'-]+$/u
  },
  USERNAME: {
    MIN_LENGTH: 3,
    MAX_LENGTH: 30,
    PATTERN: /^[a-zA-Z0-9._]+$/
  },
  BIO: {
    MAX_LENGTH: 500
  },
  STATUS: {
    MAX_LENGTH: 100
  },
  PRONOUNS: {
    MAX_LENGTH: 30
  },
  LOCATION: {
    MAX_LENGTH: 100
  },
  PROFESSION: {
    MAX_LENGTH: 100
  },
  EDUCATION: {
    MAX_LENGTH: 100
  },
  GENDER: {
    MAX_LENGTH: 50
  },
  WEBSITE: {
    MAX_LENGTH: 200
  },
  LINKS: {
    MAX_COUNT: 10,
    TITLE_MAX_LENGTH: 50,
    URL_MAX_LENGTH: 500
  }
};

/**
 * Displayed eligibility checklist for a creator verification badge. The badge
 * decision itself is server-authoritative (`applyVerificationDecision`); these
 * thresholds only drive the reviewer's standing checklist in the admin UI.
 */
export const CREATOR_VERIFICATION_REQUIREMENTS = {
  MIN_FOLLOWERS: 1000,
  MAX_STRIKES: 0,
  REQUIRE_EMAIL_VERIFIED: true,
  REQUIRE_PHONE_VERIFIED: true
};

/**
 * Canonical Verification Classification (§17)
 * Preserves backward compatibility with `isVerified: true` while allowing
 * clear distinction between Creator, Business, Organization, and Public Figure accounts.
 */
export const VERIFICATION_BADGE_TYPES = Object.freeze({
  creator: Object.freeze({
    id: 'creator',
    label: 'Verified Creator',
    shortLabel: 'Creator',
    description: 'Verified original creator, artist, musician, or technologist on Arvdoul.',
  }),
  business: Object.freeze({
    id: 'business',
    label: 'Verified Business',
    shortLabel: 'Business',
    description: 'Verified commercial brand, merchant, or entrepreneur account on Arvdoul.',
  }),
  organization: Object.freeze({
    id: 'organization',
    label: 'Verified Organization',
    shortLabel: 'Organization',
    description: 'Verified civic, community, nonprofit, or institutional organization.',
  }),
  public_figure: Object.freeze({
    id: 'public_figure',
    label: 'Verified Public Figure',
    shortLabel: 'Public Figure',
    description: 'Verified journalist, notable public figure, or cultural voice.',
  }),
});

export function resolveVerificationCategoryType(category = '', profileType = '') {
  const cat = String(category || '').toLowerCase();
  const pType = String(profileType || '').toUpperCase();
  if (cat.includes('business') || cat.includes('entrepreneur') || cat.includes('brand') || pType === 'BUSINESS') {
    return 'business';
  }
  if (cat.includes('organization') || cat.includes('civic') || cat.includes('community') || pType === 'ORGANIZATION' || pType === 'COMMUNITY') {
    return 'organization';
  }
  if (cat.includes('public figure') || cat.includes('journalist') || cat.includes('notable')) {
    return 'public_figure';
  }
  return 'creator';
}

export function getVerificationBadgeMeta(profile = {}) {
  const explicit = String(profile?.verifiedType || '').trim().toLowerCase();
  if (explicit && VERIFICATION_BADGE_TYPES[explicit]) {
    return VERIFICATION_BADGE_TYPES[explicit];
  }
  const derived = resolveVerificationCategoryType(
    profile?.verifiedCategory || profile?.creatorCategory || '',
    profile?.profileType || ''
  );
  return VERIFICATION_BADGE_TYPES[derived] || VERIFICATION_BADGE_TYPES.creator;
}

/**
 * Allowed URL protocols for profile links to guard against XSS and javascript: injections
 */
const SAFE_URL_PROTOCOLS = ['https:', 'http:'];

/**
 * Validates a web URL safely
 * @param {string} urlString
 * @returns {boolean}
 */
export function isValidWebUrl(urlString) {
  if (!urlString || typeof urlString !== 'string') return false;
  const trimmed = urlString.trim();
  if (trimmed.length === 0 || trimmed.length > PROFILE_CONSTRAINTS.WEBSITE.MAX_LENGTH) return false;

  try {
    const parsed = new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`);
    return SAFE_URL_PROTOCOLS.includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Normalizes and sanitizes a profile link URL
 * @param {string} urlString
 * @returns {string|null}
 */
export function sanitizeProfileUrl(urlString) {
  if (!urlString || typeof urlString !== 'string') return null;
  const trimmed = urlString.trim();
  if (trimmed.length === 0) return null;

  try {
    const withProto = trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (!SAFE_URL_PROTOCOLS.includes(parsed.protocol)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validates and sanitizes a complete user profile update payload
 * Strips all server-authoritative and disallowed keys.
 * 
 * @param {Object} rawUpdates
 * @returns {{ valid: boolean, sanitized: Object, errors: string[] }}
 */
export function validateProfileUpdate(rawUpdates = {}, options = {}) {
  const errors = [];
  const sanitized = {};
  // A profile *update* must only carry the scopes the caller supplied;
  // seeding defaults here made a one-scope change reset every other scope to
  // its default (widening privacy). Creation keeps the full default map.
  const partialPrivacy = options.partialPrivacy === true;

  if (!rawUpdates || typeof rawUpdates !== 'object') {
    return { valid: false, sanitized: {}, errors: ['Invalid update payload'] };
  }

  // 1. Strip server-authoritative keys
  const keysToProcess = Object.keys(rawUpdates).filter(
    (k) => !SERVER_AUTHORITATIVE_FIELDS.includes(k)
  );

  for (const key of keysToProcess) {
    const val = rawUpdates[key];

    switch (key) {
      case 'displayName': {
        if (typeof val === 'string') {
          const trimmed = val.trim();
          if (trimmed.length < PROFILE_CONSTRAINTS.DISPLAY_NAME.MIN_LENGTH || trimmed.length > PROFILE_CONSTRAINTS.DISPLAY_NAME.MAX_LENGTH) {
            errors.push(`Display name must be between ${PROFILE_CONSTRAINTS.DISPLAY_NAME.MIN_LENGTH} and ${PROFILE_CONSTRAINTS.DISPLAY_NAME.MAX_LENGTH} characters`);
          } else {
            sanitized.displayName = trimmed;
          }
        }
        break;
      }

      case 'firstName': {
        if (typeof val === 'string') sanitized.firstName = val.trim().slice(0, 50);
        break;
      }

      case 'lastName': {
        if (typeof val === 'string') sanitized.lastName = val.trim().slice(0, 50);
        break;
      }

      case 'bio': {
        if (typeof val === 'string') {
          sanitized.bio = val.trim().slice(0, PROFILE_CONSTRAINTS.BIO.MAX_LENGTH);
        } else if (val === null) {
          sanitized.bio = '';
        }
        break;
      }

      case 'status':
      case 'tagline': {
        if (typeof val === 'string') {
          const cleanStatus = val.trim().slice(0, PROFILE_CONSTRAINTS.STATUS.MAX_LENGTH);
          sanitized.status = cleanStatus;
          sanitized.tagline = cleanStatus;
        } else if (val === null) {
          sanitized.status = '';
          sanitized.tagline = '';
        }
        break;
      }

      case 'pronouns': {
        if (typeof val === 'string') {
          sanitized.pronouns = val.trim().slice(0, PROFILE_CONSTRAINTS.PRONOUNS.MAX_LENGTH);
        } else if (val === null) {
          sanitized.pronouns = '';
        }
        break;
      }

      case 'location': {
        if (typeof val === 'string') {
          sanitized.location = val.trim().slice(0, PROFILE_CONSTRAINTS.LOCATION.MAX_LENGTH);
        } else if (val === null) {
          sanitized.location = '';
        }
        break;
      }

      case 'country':
      case 'state':
      case 'city': {
        if (typeof val === 'string') {
          sanitized[key] = val.trim().slice(0, 80);
        } else if (val === null) {
          sanitized[key] = '';
        }
        break;
      }

      case 'profession': {
        if (typeof val === 'string') {
          sanitized.profession = val.trim().slice(0, PROFILE_CONSTRAINTS.PROFESSION.MAX_LENGTH);
        } else if (val === null) {
          sanitized.profession = '';
        }
        break;
      }

      case 'education': {
        if (typeof val === 'string') {
          sanitized.education = val.trim().slice(0, PROFILE_CONSTRAINTS.EDUCATION.MAX_LENGTH);
        } else if (val === null) {
          sanitized.education = '';
        }
        break;
      }

      case 'gender': {
        if (typeof val === 'string') {
          sanitized.gender = val.trim().slice(0, PROFILE_CONSTRAINTS.GENDER.MAX_LENGTH);
        } else if (val === null) {
          sanitized.gender = '';
        }
        break;
      }

      case 'website': {
        if (typeof val === 'string' && val.trim().length > 0) {
          const cleanUrl = sanitizeProfileUrl(val);
          if (cleanUrl) {
            sanitized.website = cleanUrl;
          } else {
            errors.push('Website URL is invalid');
          }
        } else if (val === '' || val === null) {
          sanitized.website = '';
        }
        break;
      }

      case 'links': {
        if (Array.isArray(val)) {
          const cleanLinks = [];
          for (const item of val.slice(0, PROFILE_CONSTRAINTS.LINKS.MAX_COUNT)) {
            if (item && typeof item === 'object') {
              const itemTitle = typeof item.title === 'string' ? item.title.trim().slice(0, PROFILE_CONSTRAINTS.LINKS.TITLE_MAX_LENGTH) : 'Link';
              const cleanUrl = sanitizeProfileUrl(item.url);
              if (cleanUrl) {
                cleanLinks.push({
                  id: item.id || `link_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                  title: itemTitle,
                  url: cleanUrl,
                  icon: typeof item.icon === 'string' ? item.icon.slice(0, 30) : 'globe',
                  ...(typeof item.platform === 'string' && item.platform.trim()
                    ? { platform: item.platform.trim().slice(0, 30) }
                    : {}),
                  ...(typeof item.isPrimary === 'boolean' ? { isPrimary: item.isPrimary } : {}),
                });
              }
            }
          }
          sanitized.links = cleanLinks;
        }
        break;
      }

      case 'profileType': {
        if (Object.values(PROFILE_TYPES).includes(val)) {
          sanitized.profileType = val;
        } else {
          errors.push(`Invalid profile type: ${val}`);
        }
        break;
      }

      case 'privacy': {
        if (val && typeof val === 'object') {
          const mergedPrivacy = partialPrivacy ? {} : { ...DEFAULT_PROFILE_PRIVACY };
          const keyMappings = {
            profileVisibility: 'profileInfo',
            onlinePresence: 'presence',
            followersVisibility: 'followersList',
            activityVisibility: 'activity',
          };
          const valueMappings = {
            public: VISIBILITY_SCOPES.EVERYONE,
            everyone: VISIBILITY_SCOPES.EVERYONE,
            followers: VISIBILITY_SCOPES.FOLLOWERS,
            connections: VISIBILITY_SCOPES.CONNECTIONS,
            private: VISIBILITY_SCOPES.ONLY_ME,
            only_me: VISIBILITY_SCOPES.ONLY_ME,
          };
          const normalizeScope = (v) => {
            if (!v) return null;
            if (Object.values(VISIBILITY_SCOPES).includes(v)) return v;
            return valueMappings[String(v).toLowerCase()] || null;
          };

          for (const [k, v] of Object.entries(val)) {
            const canonicalKey = keyMappings[k] || k;
            const normalizedVal = normalizeScope(v);
            if (canonicalKey in DEFAULT_PROFILE_PRIVACY && normalizedVal) {
              mergedPrivacy[canonicalKey] = normalizedVal;
              if (k === 'activityVisibility' && !val.achievements) {
                mergedPrivacy.achievements = normalizedVal;
              }
            }
          }
          sanitized.privacy = mergedPrivacy;
        }
        break;
      }

      case 'isPrivate': {
        if (typeof val === 'boolean') {
          sanitized.isPrivate = val;
        }
        break;
      }

      case 'photoURL':
      case 'profilePicture': {
        if (typeof val === 'string' && val.trim().length > 0) {
          sanitized.photoURL = val.trim();
        } else if (val === null || val === '') {
          sanitized.photoURL = '';
        }
        break;
      }

      case 'customBadgeColor': {
        if (typeof val === 'string' && /^#[0-9A-Fa-f]{6}$/.test(val)) {
          sanitized.customBadgeColor = val;
        }
        break;
      }

      case 'username': {
        if (typeof val === 'string') {
          const trimmed = val.trim().toLowerCase();
          const { MIN_LENGTH, MAX_LENGTH, PATTERN } = PROFILE_CONSTRAINTS.USERNAME;
          if (trimmed.length < MIN_LENGTH || trimmed.length > MAX_LENGTH) {
            errors.push(`Username must be between ${MIN_LENGTH} and ${MAX_LENGTH} characters`);
          } else if (!PATTERN.test(trimmed)) {
            errors.push('Username may only contain letters, numbers, periods, and underscores');
          } else {
            sanitized.username = trimmed;
          }
        }
        break;
      }

      case 'locationPrivacy': {
        if (typeof val === 'string' && ['public', 'country_only', 'hidden'].includes(val)) {
          sanitized.locationPrivacy = val;
        }
        break;
      }

      case 'locationCoordinates': {
        if (val === null) {
          // Explicit clear (privacy switched to hidden/country-only): the writer
          // turns null into a field deletion.
          sanitized.locationCoordinates = null;
        } else if (val && typeof val === 'object' && typeof val.lat === 'number' && typeof val.lng === 'number') {
          // Never persist full-precision GPS. `users/{uid}` is world-readable to
          // any signed-in user, so coordinates are rounded to ~1 km (2 decimals)
          // here at the contract boundary — a caller cannot bypass it.
          sanitized.locationCoordinates = {
            lat: Math.round(Math.max(-90, Math.min(90, val.lat)) * 100) / 100,
            lng: Math.round(Math.max(-180, Math.min(180, val.lng)) * 100) / 100,
          };
        }
        break;
      }

      case 'creatorCategory': {
        if (typeof val === 'string') {
          sanitized.creatorCategory = val.trim().slice(0, 50);
        } else if (val === null) {
          sanitized.creatorCategory = '';
        }
        break;
      }

      case 'inquiriesEmail': {
        if (typeof val === 'string' && val.trim().length > 0) {
          const trimmed = val.trim();
          if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
            sanitized.inquiriesEmail = trimmed.slice(0, 100);
          } else {
            errors.push('Inquiries email format is invalid');
          }
        } else if (val === '' || val === null) {
          sanitized.inquiriesEmail = '';
        }
        break;
      }

      case 'tipMessage': {
        if (typeof val === 'string') {
          sanitized.tipMessage = val.trim().slice(0, 200);
        } else if (val === null) {
          sanitized.tipMessage = '';
        }
        break;
      }

      case 'heraldicMotto': {
        if (typeof val === 'string') {
          sanitized.heraldicMotto = val.trim().slice(0, 120);
        } else if (val === null) {
          sanitized.heraldicMotto = '';
        }
        break;
      }

      case 'showLevel':
      case 'showReputation':
      case 'showStreak': {
        if (typeof val === 'boolean') {
          sanitized[key] = val;
        }
        break;
      }

      case 'isProfileComplete': {
        if (typeof val === 'boolean') {
          sanitized.isProfileComplete = val;
        }
        break;
      }

      case 'profileCompletedAt': {
        if (typeof val === 'string' || typeof val === 'number') {
          sanitized.profileCompletedAt = val;
        }
        break;
      }

      case 'defaultTab': {
        if (typeof val === 'string' && PROFILE_TABS.includes(val)) {
          sanitized.defaultTab = val;
        }
        break;
      }

      case 'preferences': {
        if (val && typeof val === 'object') {
          sanitized.preferences = val;
        }
        break;
      }

      default:
        // Pass through harmless non-authoritative scalar fields (e.g. timezone, lang)
        if (['language', 'theme', 'timezone'].includes(key) && typeof val === 'string') {
          sanitized[key] = val.slice(0, 50);
        }
        break;
    }
  }

  applyLocationPrivacy(sanitized);

  return {
    valid: errors.length === 0,
    sanitized,
    errors
  };
}

/**
 * Enforce the location-privacy choice at the contract boundary.
 *
 * `users/{uid}` is world-readable to any signed-in user, so a `hidden` /
 * `country_only` selection must not leave the precise city or GPS coordinates
 * behind in the public document. The UI blanks the display string, but the raw
 * `locationCoordinates` used to persist regardless — this closes that leak for
 * every caller, not just the modal.
 */
function applyLocationPrivacy(sanitized) {
  if (!sanitized.locationPrivacy) return;
  if (sanitized.locationPrivacy === 'hidden') {
    sanitized.location = '';
    sanitized.locationCoordinates = null;
  } else if (sanitized.locationPrivacy === 'country_only') {
    // A privacy-only write must also clear a previously stored precise city.
    // Leaving it in place would keep the city readable on the identity card
    // while the user believes only their country is shared.
    if (typeof sanitized.location === 'string' && sanitized.location) {
      sanitized.location = sanitized.location.includes(',')
        ? sanitized.location.split(',').pop().trim()
        : sanitized.location;
    } else {
      sanitized.location = '';
    }
    sanitized.locationCoordinates = null;
  }
}

/**
 * Checks if a viewer has permission to view a specific profile section
 * 
 * @param {string} section - Key from DEFAULT_PROFILE_PRIVACY
 * @param {Object} profilePrivacy - Profile's privacy object
 * @param {string} viewerRelation - 'OWNER' | 'CONNECTION' | 'FOLLOWER' | 'PUBLIC'
 * @returns {boolean}
 */
export function canViewProfileSection(section, profilePrivacy = {}, viewerRelation = 'PUBLIC') {
  if (viewerRelation === 'OWNER') return true;

  // Fail CLOSED: an unknown section, an unrecognized scope, or a missing
  // default must deny. The previous fallbacks (`|| EVERYONE` and
  // `default: return true`) turned a typo, a migration artifact, or an
  // attacker-supplied privacy map into public access.
  const scope = profilePrivacy[section] || DEFAULT_PROFILE_PRIVACY[section];
  if (!scope) return false;

  switch (scope) {
    case VISIBILITY_SCOPES.EVERYONE:
      return true;
    case VISIBILITY_SCOPES.FOLLOWERS:
      return viewerRelation === 'FOLLOWER' || viewerRelation === 'CONNECTION';
    case VISIBILITY_SCOPES.CONNECTIONS:
      return viewerRelation === 'CONNECTION';
    case VISIBILITY_SCOPES.ONLY_ME:
      return false;
    default:
      return false;
  }
}

export default {
  PROFILE_TYPES,
  VISIBILITY_SCOPES,
  DEFAULT_PROFILE_PRIVACY,
  SERVER_AUTHORITATIVE_FIELDS,
  PRIVATE_PROFILE_FIELDS,
  PRIVATE_PROFILE_COLLECTION,
  splitProfileFields,
  PROFILE_CONSTRAINTS,
  CREATOR_VERIFICATION_REQUIREMENTS,
  VERIFICATION_BADGE_TYPES,
  resolveVerificationCategoryType,
  getVerificationBadgeMeta,
  isValidWebUrl,
  sanitizeProfileUrl,
  validateProfileUpdate,
  canViewProfileSection
};
