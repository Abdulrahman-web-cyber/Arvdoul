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
function collectTokensFromText(raw, outSet, maxTokens) {
  if (!raw || outSet.size >= maxTokens) return;
  const text = String(raw).trim().toLowerCase();
  if (!text) return;

  // Split on whitespace & common separators while keeping compact handle segments
  const rawParts = text.split(/[\s,;/|()[\]{}<>!?:"'“”‘’]+/);
  for (const part of rawParts) {
    if (outSet.size >= maxTokens) break;
    const stripped = part.replace(/^[#@]+/, '').replace(/[^a-z0-9._-]+/g, '');
    if (!stripped) continue;

    // Split dotted/underscored/hyphenated handles & compound identifiers
    const subParts = stripped.split(/[._-]+/).filter(Boolean);
    const compact = subParts.join('');

    const candidates = new Set([stripped]);
    if (compact && compact !== stripped) candidates.add(compact);
    for (const sp of subParts) candidates.add(sp);

    for (const word of candidates) {
      if (outSet.size >= maxTokens) break;
      const cleanWord = word.replace(/[^a-z0-9]/g, '');
      if (!cleanWord) continue;
      outSet.add(cleanWord);
      const maxLen = Math.min(cleanWord.length, MAX_PREFIX_LEN);
      for (let len = MIN_PREFIX_LEN; len <= maxLen; len++) {
        if (outSet.size >= maxTokens) break;
        outSet.add(cleanWord.slice(0, len));
      }
    }
  }
}

export function buildSearchTokens(values = [], { maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  const tokens = new Set();
  for (const val of values) {
    if (tokens.size >= maxTokens) break;
    if (Array.isArray(val)) {
      for (const item of val) {
        if (tokens.size >= maxTokens) break;
        collectTokensFromText(item, tokens, maxTokens);
      }
    } else if (val !== null && val !== undefined) {
      collectTokensFromText(val, tokens, maxTokens);
    }
  }
  return Array.from(tokens).slice(0, maxTokens);
}

const USER_MAX_TOKENS = 100;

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

  return [
    profile.country,
    profile.state,
    profile.city,
    ...commaParts,
    rawLocation,
  ].filter(Boolean);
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
  return buildSearchTokens([
    post.title,
    post.content,
    post.description,
    post.authorName,
    post.authorUsername,
    post.hashtags,
    post.tags,
    post.question?.title,
    post.question?.body,
    post.poll?.question,
    post.event?.title,
    post.event?.location,
    post.audio?.title,
    post.audio?.artist,
    post.link?.title,
  ]);
}

export default buildSearchTokens;
