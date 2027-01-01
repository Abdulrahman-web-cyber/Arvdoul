/**
 * Regression guards for the twenty-item hardening round.
 *
 * These are intentionally static where the defect was a wiring/shape bug:
 * the previous code looked plausible but could never behave correctly (an
 * effect that re-fired on its own state, a read failure rendered as an empty
 * result, or a client-writable field the server owns).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function methodBlock(source, signature, nextSignature = '\n  async ') {
  const start = source.indexOf(signature);
  if (start === -1) return '';
  const end = source.indexOf(nextSignature, start + signature.length);
  return source.slice(start, end === -1 ? source.length : end);
}

function rulesBlock(name) {
  const rules = read('firestore.rules');
  const start = rules.search(new RegExp(`match\\s+/${name}/`));
  if (start === -1) return '';
  const lineEnd = rules.indexOf('\n', start);
  const open = rules.lastIndexOf('{', lineEnd === -1 ? rules.length : lineEnd);
  let depth = 0;
  for (let i = open; i < rules.length; i++) {
    if (rules[i] === '{') depth += 1;
    else if (rules[i] === '}') {
      depth -= 1;
      if (depth === 0) return rules.slice(open, i + 1);
    }
  }
  return '';
}

describe('community directory cannot fetch forever or double-fetch on mount', () => {
  const src = read('src/screens/Community/CommunityDirectoryScreen.jsx');

  test('pagination uses a ref, not render state, in the loader dependency list', () => {
    expect(src).toContain('const pageRef = useRef(1)');
    expect(src).toContain('pageRef.current = currentPage + 1');
    expect(src).not.toMatch(/setPage\(/);
    expect(src).not.toMatch(/\}, \[communityService, page,/);
  });

  test('search debounce skips the first mount and the initial effect does not depend on the search callback', () => {
    expect(src).toContain('const mountedSearchRef = useRef(false)');
    expect(src).toMatch(/if \(!mountedSearchRef\.current\)/);
    expect(src).toContain('loadCommunitiesRef.current(true)');
    expect(src).toMatch(/\}, \[sortBy, filter\]\)/);
  });

  test('stale responses cannot replace a newer filter/search page', () => {
    expect(src).toContain('const requestId = ++requestIdRef.current');
    expect(src).toContain('if (requestId !== requestIdRef.current) return');
  });
});

describe('spaces discovery and roster refresh are bounded', () => {
  const screen = read('src/screens/Spaces/SpacesScreen.jsx');
  const service = read('src/services/spacesService.js');

  test('the loader does not depend on the list length it writes', () => {
    expect(screen).toContain('const spacesRef = useRef([])');
    expect(screen).toContain('spacesRef.current = spaces');
    expect(screen).toMatch(/\}, \[selectedCategory, user\?\.uid\]\)/);
    expect(screen).not.toMatch(/selectedCategory, spaces\.length/);
  });

  test('stale category/user responses are ignored', () => {
    expect(screen).toContain('const loadRequestRef = useRef(0)');
    expect(screen).toContain('if (requestId !== loadRequestRef.current) return');
  });

  test('joining is idempotent and deduplicates the listener roster', () => {
    const join = methodBlock(service, 'async joinSpace(');
    expect(join).toContain('alreadyListener');
    expect(join).toContain('nextListeners');
    expect(join).toContain('GROUP_MAX_PARTICIPANTS');
    expect(join).toContain('This space is full');
  });

  test('a detail read failure propagates instead of becoming "not found"', () => {
    const detail = methodBlock(service, 'async getSpaceById(');
    expect(detail).toContain('await getDoc');
    expect(detail).not.toContain('catch (err)');
  });

  test('host roster changes refresh the active room through the service', () => {
    expect(screen).toContain('refreshActiveSpace');
    expect(screen).toContain('spacesService.getSpaceById');
    expect(screen).toMatch(/await refreshActiveSpace\(\)/);
  });
});

describe('live service reads and eligibility are honest', () => {
  const src = read('src/services/liveService.js');

  test('an unknown level is never cached', () => {
    const block = methodBlock(src, 'async _getUserLevel(');
    expect(block).toContain('if (level != null) this._userLevelCache.set(userId, level)');
    expect(block).not.toMatch(/\n\s+this\._userLevelCache\.set\(userId, level\);/);
  });

  test('the cooldown query asks for the newest ended stream, not a 200-row sample', () => {
    const block = methodBlock(src, 'async canStartLive(');
    expect(block).toContain("orderBy('createdAt', 'desc')");
    expect(block).toContain('limit(1)');
    expect(block).not.toContain('endedSnapshot.docs\n          .map');
  });

  for (const [label, signature] of [
    ['history', 'async getLiveHistory('],
    ['comments', 'async getLiveComments('],
    ['viewers', 'async getLiveViewers('],
  ]) {
    test(`${label} read failures throw instead of rendering an empty result`, () => {
      const block = methodBlock(src, signature);
      expect(block).toContain('throw enhanceError');
      expect(block).not.toMatch(/return \[\];/);
    });
  }
});

describe('call document client fields match the server contract', () => {
  const calls = rulesBlock('calls');

  test('durationSeconds is accepted but bounded', () => {
    expect(calls).toContain("'durationSeconds'");
    expect(calls).toContain("request.resource.data.get('durationSeconds', 0) <= 86400");
  });

  test('the ring clock is not client-writable', () => {
    expect(calls).not.toMatch(/'expiresAt', 'ringTimeoutMs'/);
    expect(calls).not.toContain("'expiresAt',");
    expect(calls).not.toContain("'ringTimeoutMs',");
  });
});

describe('creator-suite documents are size-bounded at create', () => {
  const spaces = rulesBlock('spaces');
  const live = rulesBlock('live_streams');
  const market = rulesBlock('marketplace_items');

  test('spaces bounds category and the initial roster', () => {
    expect(spaces).toContain("request.resource.data.get('category', '').size() <= 60");
    expect(spaces).toContain("request.resource.data.get('host', {}).get('name', '') == null");
    expect(spaces).toContain("request.resource.data.get('listeners', []).size() <= 1");
    expect(spaces).toContain("request.resource.data.get('speakers', []).size() == 0");
  });

  test('spaces caps roster growth on update', () => {
    expect(spaces).toContain("request.resource.data.get('listeners', []).size() <= 250");
    expect(spaces).toContain("request.resource.data.get('participants', []).size() <= 250");
  });

  test('live host settings bound nested pinned/monetization payloads', () => {
    expect(live).toContain("request.resource.data.pinnedComment.get('content', '').size() <= 300");
    expect(live).toContain("request.resource.data.monetization.get('coinGoal', 0) <= 100000");
  });

  test('marketplace create bounds title, description and stock', () => {
    expect(market).toContain("request.resource.data.get('title', '').size() <= 160");
    expect(market).toContain("request.resource.data.get('description', '').size() <= 5000");
    expect(market).toContain("request.resource.data.get('stock', 1) <= 100000");
  });
});

describe('community channel mutations drop the warm community cache', () => {
  const src = read('src/services/communityService.js');

  for (const signature of [
    'async createCommunityChannel(',
    'async updateCommunityChannel(',
    'async deleteCommunityChannel(',
    'async sendChannelMessage(',
    'async moderateChannelMessage(',
  ]) {
    test(`${signature} invalidates the community`, () => {
      const block = methodBlock(src, signature);
      expect(block).toContain('this._invalidateCommunity(communityId)');
    });
  }
});
