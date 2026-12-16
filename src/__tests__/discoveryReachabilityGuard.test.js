// src/__tests__/discoveryReachabilityGuard.test.js
//
// "I can't find users in another state, and they can't find me."
//
// The indexed user queries match `searchTokens`, `usernameLower` and
// `displayNameLower`. An account written before those fields existed is only
// reachable through the bounded directory sweep (3 pages × 50 by document id),
// so at any real scale it is invisible. These assertions keep the three index
// fields written on every path and keep the backfill honest.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from '@jest/globals';
import { createRequire } from 'node:module';

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), 'utf8');
const require = createRequire(import.meta.url);
const { buildUserSearchTokens, buildPostSearchTokens } = require('../../functions/searchTokens.js');

describe('every discovery field the search queries is written by a writer', () => {
  it('writes searchTokens, usernameLower and displayNameLower on profile create and update', () => {
    const service = read('src/services/userService.js');
    expect(service).toContain('searchTokens = buildUserSearchTokens');
    expect(service).toContain('usernameLower: username.toLowerCase()');
    expect(service).toContain('displayNameLower:');
    // The update path recomputes tokens from the merged profile, not a stale doc.
    expect(service).toContain('mergedForTokens');
  });

  it('indexes location for a public profile and withholds it when the scope is narrower', () => {
    const profile = {
      username: 'ada', displayName: 'Ada Obi',
      city: 'Enugu', state: 'Enugu', country: 'Nigeria',
      privacy: { profileInfo: 'EVERYONE' },
    };
    const publicTokens = buildUserSearchTokens(profile, { includeIdentity: true, includeCreatorInfo: true });
    expect(publicTokens).toContain('enugu');
    expect(publicTokens).toContain('nigeria');

    const privateTokens = buildUserSearchTokens(profile, { includeIdentity: false, includeCreatorInfo: false });
    expect(privateTokens).not.toContain('enugu');
    expect(privateTokens).not.toContain('nigeria');
    // The name is still searchable — the account is not hidden, only its location.
    expect(privateTokens).toContain('ada');
  });

  it('derives location tokens from a single location string too', () => {
    const tokens = buildUserSearchTokens(
      { username: 'k', location: 'Ikeja, Lagos, Nigeria', privacy: { profileInfo: 'EVERYONE' } },
      { includeIdentity: true, includeCreatorInfo: true }
    );
    expect(tokens).toContain('lagos');
    expect(tokens).toContain('ikeja');
  });

  it('indexes post text so a post is findable by its own words', () => {
    const tokens = buildPostSearchTokens({ content: 'Sunset over Enugu hills', hashtags: ['#enugu'] });
    expect(tokens).toContain('sunset');
    expect(tokens).toContain('enugu');
  });
});

describe('the backfill that makes legacy accounts reachable', () => {
  const scriptPath = 'scripts/backfill-search-tokens.mjs';

  it('exists and is dry-run by default', () => {
    expect(existsSync(join(root, scriptPath))).toBe(true);
    const src = read(scriptPath);
    expect(src).toContain("const dryRun = !args.includes('--apply')");
    expect(src).toContain('Dry run: nothing was written');
  });

  it('pages by document id with a bounded limit and no per-item read', () => {
    const src = read(scriptPath);
    expect(src).toContain('FieldPath.documentId()');
    expect(src).toContain('startAfter(cursor)');
    expect(src).toContain('.limit(pageSize)');
    // The identity subdocs are read in one batch, never one get per user.
    expect(src).toContain('db.getAll(...detailRefs)');
    expect(src).not.toMatch(/for \(const .*\) \{\s*await db\.doc\(/);
  });

  it('reuses the shared token builder instead of re-implementing it', () => {
    const src = read(scriptPath);
    expect(src).toContain("require('../functions/searchTokens.js')");
    expect(src).toContain('buildUserSearchTokens');
    expect(src).toContain('buildPostSearchTokens');
  });

  it('writes all three index fields', () => {
    const src = read(scriptPath);
    expect(src).toContain('next.searchTokens = tokens');
    expect(src).toContain('next.usernameLower');
    expect(src).toContain('next.displayNameLower');
  });

  it('honours the profile scope when backfilling identity tokens', () => {
    const src = read(scriptPath);
    expect(src).toContain('scopeIsPublic(data?.privacy?.profileInfo)');
    expect(src).toContain('scopeIsPublic(data?.privacy?.creatorInfo)');
  });
});

describe('search paging keeps deeper accounts reachable', () => {
  it('reports a cursor for the directory sweep so load-more continues past the first pages', () => {
    const src = read('src/services/searchService.js');
    expect(src).toContain('globalNextCursor = scan.size === scanPageSize ? scan.lastId : null');
    // The sweep must run on page 2+ as well, not only on the first page.
    expect(src).toContain('scanDirectoryPage(cursorSnapshot)');
    // A full indexed page still anchors the next page on the last served doc.
    expect(src).toContain('lastSnapshot = snapshotById.get(lastReturned.id) || lastSnapshot');
  });

  it('does not claim the directory is exhausted after a failed sweep', () => {
    const src = read('src/services/searchService.js');
    expect(src).toContain('size: -1');
    expect(src).toContain('do not let a failed sweep claim the directory');
  });
});
