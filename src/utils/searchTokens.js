// src/utils/searchTokens.js
//
// Builds compact, normalized prefix & word search tokens (`searchTokens`) for
// Firestore `array-contains` matching across users, posts, and videos.

const DEFAULT_MAX_TOKENS = 60;
const MIN_PREFIX_LEN = 2;
const MAX_PREFIX_LEN = 14;

/**
 * Normalize a single string value and append full words + prefixes to `outSet`.
 */
function collectWordsFromText(raw, wordSet) {
  if (!raw) return;
  const text = String(raw).trim().toLowerCase();
  if (!text) return;

  // Split on whitespace & common separators while keeping compact handle segments
  const rawParts = text.split(/[\s,;/|()[\]{}<>!?:"'“”‘’]+/);
  for (const part of rawParts) {
    const stripped = part.replace(/^[#@]+/, '').replace(/[^a-z0-9._-]+/g, '');
    if (!stripped) continue;

    // Split dotted/underscored/hyphenated handles & compound identifiers
    const subParts = stripped.split(/[._-]+/).filter(Boolean);
    const compact = subParts.join('');

    const candidates = new Set([stripped]);
    if (compact && compact !== stripped) candidates.add(compact);
    for (const sp of subParts) candidates.add(sp);

    for (const word of candidates) {
      const cleanWord = word.replace(/[^a-z0-9]/g, '');
      if (!cleanWord) continue;
      wordSet.add(cleanWord);
    }
  }
}

export function buildSearchTokens(values = [], { maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  const words = new Set();
  for (const val of values) {
    if (Array.isArray(val)) {
      for (const item of val) collectWordsFromText(item, words);
    } else if (val !== null && val !== undefined) {
      collectWordsFromText(val, words);
    }
  }

  // Pass 1: preserve every full normalized word (so location terms at the end
  // like country/state/city are never pushed out by name/bio prefixes).
  const tokens = new Set();
  for (const cleanWord of words) {
    if (tokens.size >= maxTokens) break;
    tokens.add(cleanWord);
  }

  // Pass 2: expand prefixes up to maxTokens.
  for (const cleanWord of words) {
    if (tokens.size >= maxTokens) break;
    const maxLen = Math.min(cleanWord.length, MAX_PREFIX_LEN);
    for (let len = MIN_PREFIX_LEN; len <= maxLen; len++) {
      if (tokens.size >= maxTokens) break;
      tokens.add(cleanWord.slice(0, len));
    }
  }
  return Array.from(tokens).slice(0, maxTokens);
}

const USER_MAX_TOKENS = 160;

function extractLocationTokens(profile = {}) {
  const privacyMode = String(profile?.locationPrivacy || 'public').toLowerCase();
  if (privacyMode === 'hidden') return [];

  const rawLocation = typeof profile.location === 'string' ? profile.location.trim() : '';
  const commaParts = rawLocation
    ? rawLocation.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  if (privacyMode === 'country_only') {
    const country = profile.country || (commaParts.length > 0 ? commaParts[commaParts.length - 1] : '');
    return country ? [country] : [];
  }

  const base = [
    profile.country,
    profile.state,
    profile.city,
    ...commaParts,
    rawLocation,
  ].filter(Boolean);

  const lowerJoin = base.join(' ').toLowerCase();
  if (lowerJoin.includes('abuja') || lowerJoin.includes('federal capital territory')) {
    base.push('abuja', 'fct');
  } else if (/\bfct\b/.test(lowerJoin)) {
    base.push('abuja');
  }
  return base;
}

export function buildUserSearchTokens(profile = {}, { includeIdentity = true, includeCreatorInfo = true } = {}) {
  if (!profile || typeof profile !== 'object') return [];
  const values = [
    profile.username,
    profile.displayName,
  ];
  if (includeCreatorInfo) values.push(profile.creatorCategory);
  // The descriptive identity fields live in the scope-gated profile_info
  // subdocument. Their tokens must not be copied onto the public users doc
  // when `profile.privacy.profileInfo` is narrower than EVERYONE (N640).
  if (includeIdentity) {
    const locationValues = extractLocationTokens(profile);
    values.push(
      profile.firstName,
      profile.lastName,
      ...locationValues,
      profile.profession,
      profile.bio,
    );
  }
  return buildSearchTokens(values, { maxTokens: USER_MAX_TOKENS });
}

export function buildPostSearchTokens(post = {}) {
  if (!post || typeof post !== 'object') return [];
  const loc = post.location;
  const locValues = typeof loc === 'string'
    ? [loc]
    : loc && typeof loc === 'object'
      ? [loc.displayName, loc.name, loc.label, loc.address, loc.city, loc.state, loc.country]
      : [];
  const evLoc = post.event?.locationData;
  const evLocValues = evLoc && typeof evLoc === 'object'
    ? [evLoc.displayName, evLoc.name, evLoc.city, evLoc.state, evLoc.country]
    : [];

  return buildSearchTokens([
    post.title,
    post.content,
    post.description,
    post.authorName,
    post.authorUsername,
    post.hashtags,
    post.tags,
    post.country,
    post.state,
    post.city,
    ...locValues,
    post.question?.title,
    post.question?.body,
    post.poll?.question,
    post.event?.title,
    post.event?.location,
    ...evLocValues,
    post.audio?.title,
    post.audio?.artist,
    post.link?.title,
  ]);
}

export default buildSearchTokens;
