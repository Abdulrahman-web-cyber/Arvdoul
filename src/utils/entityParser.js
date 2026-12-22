import { logIgnored } from './logIgnored.js';
// src/utils/entityParser.js
// Single source of truth for parsing, normalizing, tokenizing, and resolving
// @mentions, #hashtags, and http(s) URLs across posts, bio, comments, vibes,
// reels, messages, and search.

const URL_RE = /https?:\/\/[^\s<>]+/gi;
const ENTITY_RE = /(https?:\/\/[^\s<>]+)|(?:(^|[\s([{"'.,!?;:\n\r])@([a-zA-Z0-9_][a-zA-Z0-9_.]*))|(?:(^|[\s([{"'.,!?;:\n\r])#([a-zA-Z0-9_]{1,50}))/g;

export const MAX_HASHTAGS = 30;
export const MAX_MENTIONS = 20;
export const MAX_TAGGED_USERS = 20;

export function normalizeHashtag(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^#+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  return cleaned.slice(0, 50);
}

export function normalizeHandle(raw) {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  cleaned = cleaned.replace(/\.+$/, '');
  if (!cleaned || cleaned.length > 30) return '';
  if (!/^[a-z0-9_.]+$/.test(cleaned)) return '';
  return cleaned;
}

function splitTrailingUrlPunctuation(rawUrl) {
  let url = rawUrl;
  let trailing = '';
  while (url.length > 0 && /[.,!?;:'"\]]$/.test(url)) {
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }
  while (url.endsWith(')')) {
    const opens = (url.match(/\(/g) || []).length;
    const closes = (url.match(/\)/g) || []).length;
    if (closes > opens) {
      trailing = ')' + trailing;
      url = url.slice(0, -1);
    } else {
      break;
    }
  }
  return { url, trailing };
}

function isSafeHttpUrl(candidate) {
  if (typeof candidate !== 'string' || !candidate) return false;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Tokenizes plain text into ordered segments:
 *   { type: 'text' | 'url' | 'mention' | 'hashtag', raw, value, display? }
 * Safe for React rendering with zero HTML injection / dangerouslySetInnerHTML.
 */
export function tokenizeRichText(input) {
  if (typeof input !== 'string' || input.length === 0) return [];

  const tokens = [];
  let lastIndex = 0;
  ENTITY_RE.lastIndex = 0;

  const pushText = (chunk) => {
    if (!chunk) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text') {
      prev.raw += chunk;
      prev.value += chunk;
    } else {
      tokens.push({ type: 'text', raw: chunk, value: chunk });
    }
  };

  let match;
  while ((match = ENTITY_RE.exec(input)) !== null) {
    const matchStart = match.index;
    const fullMatch = match[0];

    if (match[1]) {
      if (matchStart > lastIndex) {
        pushText(input.slice(lastIndex, matchStart));
      }
      const { url, trailing } = splitTrailingUrlPunctuation(match[1]);
      if (isSafeHttpUrl(url)) {
        tokens.push({
          type: 'url',
          raw: url,
          value: url,
          display: url,
        });
        if (trailing) pushText(trailing);
      } else {
        pushText(fullMatch);
      }
      lastIndex = matchStart + fullMatch.length;
      continue;
    }

    if (match[3]) {
      const prefix = match[2] || '';
      const rawHandle = match[3];
      let handle = rawHandle;
      let trailingDots = '';
      while (handle.endsWith('.')) {
        trailingDots = '.' + trailingDots;
        handle = handle.slice(0, -1);
      }
      const normalized = normalizeHandle(handle);

      if (matchStart > lastIndex) {
        pushText(input.slice(lastIndex, matchStart));
      }
      if (prefix) pushText(prefix);

      if (normalized && normalized.length >= 2) {
        tokens.push({
          type: 'mention',
          raw: `@${handle}`,
          value: normalized,
          handle,
        });
        if (trailingDots) pushText(trailingDots);
      } else {
        pushText(`@${rawHandle}`);
      }
      lastIndex = matchStart + fullMatch.length;
      continue;
    }

    if (match[5]) {
      const prefix = match[4] || '';
      const rawTag = match[5];
      const normalized = normalizeHashtag(rawTag);

      if (matchStart > lastIndex) {
        pushText(input.slice(lastIndex, matchStart));
      }
      if (prefix) pushText(prefix);

      if (normalized) {
        tokens.push({
          type: 'hashtag',
          raw: `#${rawTag}`,
          value: normalized,
          tag: rawTag,
        });
      } else {
        pushText(`#${rawTag}`);
      }
      lastIndex = matchStart + fullMatch.length;
    }
  }

  if (lastIndex < input.length) {
    pushText(input.slice(lastIndex));
  }

  return tokens;
}

/**
 * Extracts unique lowercase hashtags (without `#`) from free text plus optional explicit tags.
 */
export function extractHashtags(text = '', explicitTags = [], max = MAX_HASHTAGS) {
  const out = [];
  const seen = new Set();

  const add = (candidate) => {
    const clean = normalizeHashtag(candidate);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  if (Array.isArray(explicitTags)) {
    for (const tag of explicitTags) {
      add(tag);
      if (out.length >= max) return out;
    }
  }

  for (const token of tokenizeRichText(typeof text === 'string' ? text : '')) {
    if (token.type === 'hashtag') {
      add(token.value);
      if (out.length >= max) return out;
    }
  }

  return out;
}

/**
 * Extracts unique lowercase @handles (without `@`) from free text plus optional explicit handles.
 */
export function extractMentions(text = '', explicitMentions = [], max = MAX_MENTIONS) {
  const out = [];
  const seen = new Set();

  const add = (candidate) => {
    const clean = normalizeHandle(candidate);
    if (!clean || clean.length < 2 || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  if (Array.isArray(explicitMentions)) {
    for (const handle of explicitMentions) {
      add(handle);
      if (out.length >= max) return out;
    }
  }

  for (const token of tokenizeRichText(typeof text === 'string' ? text : '')) {
    if (token.type === 'mention') {
      add(token.value);
      if (out.length >= max) return out;
    }
  }

  return out;
}

export function extractUrls(text = '', max = 20) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  const seen = new Set();
  for (const token of tokenizeRichText(text)) {
    if (token.type === 'url' && !seen.has(token.value)) {
      seen.add(token.value);
      out.push(token.value);
      if (out.length >= max) break;
    }
  }
  return out;
}

/**
 * Resolves @handles to canonical user UIDs via `usernames/{handle}` point reads
 * (with fallback to userService.getUserByUsername). Never scans `usernames`.
 */
export async function resolveHandlesToUsers(handles = [], options = {}) {
  const cleaned = [];
  const seenHandles = new Set();
  for (const raw of Array.isArray(handles) ? handles : []) {
    const h = normalizeHandle(raw);
    if (h && !seenHandles.has(h)) {
      seenHandles.add(h);
      cleaned.push(h);
      if (cleaned.length >= MAX_MENTIONS) break;
    }
  }
  if (cleaned.length === 0) return [];

  const excludeUid = options.excludeUid || null;
  let db = options.firestore || null;
  let docFn = options.docFn || null;
  let getDocFn = options.getDocFn || null;

  if (!db || !docFn || !getDocFn) {
    try {
      const [{ getFirestoreInstance }, fsMod] = await Promise.all([
        import('../firebase/firebase.js'),
        import('firebase/firestore'),
      ]);
      db = db || (await getFirestoreInstance().catch(() => null));
      docFn = docFn || fsMod.doc;
      getDocFn = getDocFn || fsMod.getDoc;
    } catch (error) { logIgnored('src/utils/entityParser.js:275')(error);
      // Fallback handled below
    }
  }

  let userServiceMod = null;
  const loadUserService = async () => {
    if (!userServiceMod) {
      userServiceMod = await import('../services/userService.js').catch(() => null);
    }
    return userServiceMod?.getUserService?.() || userServiceMod?.default || null;
  };

  const results = [];
  const seenUids = new Set();

  await Promise.all(
    cleaned.map(async (handle) => {
      let uid = null;
      let displayName = null;
      let photoURL = null;

      if (db && docFn && getDocFn) {
        try {
          const usernameSnap = await getDocFn(docFn(db, 'usernames', handle));
          if (usernameSnap.exists()) {
            const data = usernameSnap.data() || {};
            uid = data.uid || data.userId || null;
            displayName = data.displayName || null;
            photoURL = data.photoURL || null;
          }
        } catch (error) { logIgnored('src/utils/entityParser.js:306')(error);
          // Point read failed or unreachable; fall through to userService lookup
        }
      }

      if (!uid) {
        try {
          const svc = options.userService || (await loadUserService());
          if (svc && typeof svc.getUserByUsername === 'function') {
            const profile = await svc.getUserByUsername(handle);
            if (profile?.uid || profile?.id) {
              uid = profile.uid || profile.id;
              displayName = profile.displayName || displayName;
              photoURL = profile.photoURL || photoURL;
            }
          }
        } catch (error) { logIgnored('src/utils/entityParser.js:322')(error);
          // Ignore single unresolved handle
        }
      }

      if (!uid || (excludeUid && uid === excludeUid) || seenUids.has(uid)) return;
      seenUids.add(uid);
      results.push({
        uid,
        handle,
        username: handle,
        displayName,
        photoURL,
      });
    })
  );

  return results;
}

export async function resolveHandleToUser(handle, options = {}) {
  const clean = normalizeHandle(handle);
  if (!clean) return null;
  const resolved = await resolveHandlesToUsers([clean], options);
  return resolved[0] || null;
}

export function mergeTaggedUsers(resolvedUsers = [], collaborators = [], explicitUids = [], excludeUid = null) {
  const out = [];
  const seen = new Set();
  const addUid = (uid) => {
    if (typeof uid !== 'string') return;
    const clean = uid.trim();
    if (!clean || clean === excludeUid || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  for (const uid of Array.isArray(explicitUids) ? explicitUids : []) addUid(uid);
  for (const user of Array.isArray(resolvedUsers) ? resolvedUsers : []) addUid(user?.uid || user?.id);
  for (const collab of Array.isArray(collaborators) ? collaborators : []) {
    if (typeof collab === 'string') addUid(collab);
    else addUid(collab?.uid || collab?.id);
  }
  return out.slice(0, MAX_TAGGED_USERS);
}

export { URL_RE };
