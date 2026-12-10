// functions/searchTokens.js
// CommonJS mirror of src/utils/searchTokens.js for Cloud Functions writers.

const DEFAULT_MAX_TOKENS = 60;
const MIN_PREFIX_LEN = 2;
const MAX_PREFIX_LEN = 14;

function collectTokensFromText(raw, outSet, maxTokens) {
  if (!raw || outSet.size >= maxTokens) return;
  const text = String(raw).trim().toLowerCase();
  if (!text) return;

  const rawParts = text.split(/[\s,;/|()[\]{}<>!?:"'“”‘’]+/);
  for (const part of rawParts) {
    if (outSet.size >= maxTokens) break;
    const stripped = part.replace(/^[#@]+/, '').replace(/[^a-z0-9._-]+/g, '');
    if (!stripped) continue;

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

function buildSearchTokens(values = [], maxTokens = DEFAULT_MAX_TOKENS) {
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

function buildUserSearchTokens(profile = {}, { includeIdentity = true, includeCreatorInfo = true } = {}) {
  if (!profile || typeof profile !== 'object') return [];
  const values = [profile.username, profile.displayName];
  if (includeCreatorInfo) values.push(profile.creatorCategory);
  if (includeIdentity) {
    values.push(
      profile.firstName,
      profile.lastName,
      profile.profession,
      profile.location,
      profile.bio,
    );
  }
  return buildSearchTokens(values);
}

function buildPostSearchTokens(post = {}) {
  if (!post || typeof post !== 'object') return [];
  return buildSearchTokens([
    post.title,
    post.content,
    post.description,
    post.authorName,
    post.authorUsername,
    post.hashtags,
    post.tags,
    post.poll?.question,
    post.question?.title,
    post.question?.body,
    post.event?.title,
    post.event?.location,
    post.audio?.title,
    post.audio?.artist,
    post.link?.title,
  ]);
}

module.exports = {
  buildSearchTokens,
  buildUserSearchTokens,
  buildPostSearchTokens,
};
