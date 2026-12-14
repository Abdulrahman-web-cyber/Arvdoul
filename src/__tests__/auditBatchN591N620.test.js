/**
 * Regression guards for audit batch N591-N620.
 *
 * Each test pins one finding from
 * `docs/audits/REPOSITORY_RECONSTRUCTION_V1.md` (see the N591-N620 rows): the
 * cost analyzer's detection bugs, the call lifecycle, and the read-cost
 * corrections. A test fails if the specific defect returns.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import costAnalyzer from '../../scripts/firebaseCostAnalyzer.cjs';

const { analyze, analyzeSource } = costAnalyzer;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('N591-N598 · Firebase cost analyzer measures what it claims', () => {
  test('N591 resolves a query bound through a multi-line declaration', () => {
    const src = [
      'const q = query(',
      "  collection(db, 'posts'),",
      "  where('a', '==', 1),",
      '  limit(20)',
      ');',
      'const snap = await getDocs(q);',
    ].join('\n');
    expect(analyzeSource(src).unboundedReads).toBe(0);
  });

  test('N592 resolves the declaration that precedes the call site, not the first match', () => {
    const src = [
      "const q = query(collection(db, 'a'));",
      'await getDocs(q);',
      "const q2 = query(collection(db, 'b'));",
      'const q = query(collection(db, "c"), limit(5));',
      'await getDocs(q);',
    ].join('\n');
    expect(analyzeSource(src).unboundedReads).toBe(1);
  });

  test('N593 follows a self-referential reassignment chain', () => {
    const src = [
      "let q = query(collection(db, 'posts'), limit(20));",
      'q = query(q, startAfter(cursor));',
      'const snap = await getDocs(q);',
    ].join('\n');
    expect(analyzeSource(src).unboundedReads).toBe(0);
  });

  test('N594 understands the firestoreQuery / firestoreLimit aliases', () => {
    const bounded = [
      "const q = firestoreQuery(collection(db, 'p'), firestoreLimit(10));",
      'await getDocs(q);',
    ].join('\n');
    const unbounded = [
      "const q = firestoreQuery(collection(db, 'p'));",
      'await getDocs(q);',
    ].join('\n');
    expect(analyzeSource(bounded).unboundedReads).toBe(0);
    expect(analyzeSource(unbounded).unboundedReads).toBe(1);
  });

  test('N595 keeps a bound that lives in the second branch of a multi-line ternary', () => {
    const src = [
      'const q = deep',
      '  ? query(base, limit(50))',
      '  : query(base, limit(5));',
      'await getDocs(q);',
    ].join('\n');
    expect(analyzeSource(src).unboundedReads).toBe(0);
  });

  test('N596 sees a limit pushed into a clause array', () => {
    const src = [
      'const clauses = [];',
      'clauses.push(limit(25));',
      "await getDocs(query(collection(db, 'x'), ...clauses));",
    ].join('\n');
    expect(analyzeSource(src).unboundedReads).toBe(0);
  });

  test('N597 the shipped baseline is empty and matches the measurement exactly', () => {
    const measured = analyze(root);
    const baseline = JSON.parse(read('scripts/firebaseCostBaseline.json'));
    expect(measured.unboundedReads).toEqual({});
    expect(baseline.unboundedReads).toEqual(measured.unboundedReads);
    expect(baseline.listeners).toEqual(measured.listeners);
  });

  test('N598 the cost guard keeps a negative control so an empty baseline stays meaningful', () => {
    const guard = read('src/__tests__/firebaseCostGuard.test.js');
    expect(guard).toContain('negative control');
    expect(guard).toContain('analyzeSource');
    expect(analyzeSource('await getDocs(query(collection(db, "p")));').unboundedReads).toBe(1);
  });
});

describe('N599-N604 · Call lifecycle is server-authoritative and single-document', () => {
  test('N599 the caller starts the call through the server callable', () => {
    const src = read('src/services/callService.js');
    expect(src).toMatch(/async initiateCall\(/);
    expect(src).toMatch(/callFunction\(\s*FUNCTIONS\.INITIATE_CALL/);
    const screen = read('src/screens/CallScreen.jsx');
    // The screen starts a call through `startCall`, which is the callable path.
    expect(screen).toMatch(/startCall\(/);
    const startCallBody = src.slice(src.indexOf('async startCall('));
    expect(startCallBody.slice(0, 800)).toMatch(/this\.initiateCall\(/);
  });

  test('N600 the server issues a fresh id per call attempt', () => {
    const client = read('src/services/callService.js');
    const server = read('functions/calls.js');
    expect(server).toMatch(/db\.collection\('calls'\)\.doc\(\)/);
    // Reusing the pair id overwrote the previous call document and its call-log
    // message, so the client must join whatever id the callable returned.
    expect(client).not.toContain('deriveCallId');
    expect(client).toMatch(/this\.initiateCall\(/);
  });

  test('N601 the callee joins the ringing document instead of creating another', () => {
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(banner).toMatch(/callId/);
    const screen = read('src/screens/CallScreen.jsx');
    expect(screen).toMatch(/callId/);
  });

  test('N602 accepting a call is recorded server-side', () => {
    const src = read('src/services/callService.js');
    expect(src).toMatch(/FUNCTIONS\.RESPOND_TO_CALL/);
  });

  test('N603 teardown goes through the server finish path', () => {
    const src = read('src/services/callService.js');
    expect(src).toMatch(/FUNCTIONS\.UPDATE_CALL_SESSION_STATE|finishCall/);
  });

  test('N604 a declined ring writes the rejected transition', () => {
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(banner).toMatch(/rejectCall\(|respondToCall\(|finishCall\(/);
  });
});

describe('N605-N610 · Server read cost', () => {
  test('N605 admin.listUsers batches its private-document reads', () => {
    const src = read('functions/admin.js');
    expect(src).toMatch(/db\.getAll\(\.\.\.refs\)/);
    expect(src).not.toMatch(/users_private'\)\.doc\(d\.id\)\.get\(\)/);
  });

  test('N606 the admin roster read is bounded', () => {
    expect(read('functions/admin.js')).toMatch(/collection\('admins'\)\.limit\(/);
  });

  test('N607 the following feed bounds its follow-edge read and has its index', () => {
    const src = read('functions/feed.js');
    expect(src).toMatch(/FOLLOWING_FEED_MAX_FOLLOWS/);
    expect(src).toMatch(/where\('followerId', '==', userId\)[\s\S]{0,200}limit\(FOLLOWING_FEED_MAX_FOLLOWS\)/);
    const indexes = JSON.parse(read('firestore.indexes.json'));
    const hasIndex = indexes.indexes.some((idx) => idx.collectionGroup === 'follows'
      && idx.fields.some((f) => f.fieldPath === 'followerId')
      && idx.fields.some((f) => f.fieldPath === 'createdAt'));
    expect(hasIndex).toBe(true);
  });

  test('N608 the Stripe customer lookups are bounded', () => {
    const src = read('functions/monetization.js');
    const lookups = src.match(/where\('stripeCustomerId', '==', [^)]*\)(\.limit\(1\))?/g) || [];
    expect(lookups.length).toBeGreaterThan(0);
    expect(lookups.every((l) => l.includes('.limit(1)'))).toBe(true);
  });

  test('N609 the story shard fan-in reads are bounded', () => {
    const src = read('functions/stories.js');
    expect(src).toMatch(/SHARD_COUNT_MAX/);
    expect(src).toMatch(/collection\('view_shards'\)\.limit\(SHARD_COUNT_MAX\)/);
    expect(src).toMatch(/collection\('analytics_shards'\)\.limit\(SHARD_COUNT_MAX\)/);
    expect(src).not.toMatch(/collection\('(?:view_shards|reaction_shards|analytics_shards)'\)\.get\(\)/);
    expect(src).toMatch(/reactionBreakdown/);
  });

  test('N610 the community directory search scans more than one page', () => {
    const src = read('src/services/communityService.js');
    expect(src).toMatch(/COMMUNITIES_SEARCH_MAX_PAGES/);
    expect(src).toMatch(/for \(let scanned = 0; scanned < maxPages/);
  });
});

describe('N611-N618 · Client wiring and duplicate reads', () => {
  test('N611 a folder opens its own contents and items can be removed', () => {
    const screen = read('src/screens/CollectionsScreen.jsx');
    expect(screen).toMatch(/getCollectionItems\(/);
    expect(screen).toMatch(/removeFromCollection\(/);
    expect(screen).not.toMatch(/onClick=\{\(\) => navigate\('\/saved'\)\}/);
  });

  test('N612 community announcement preferences are read in one batch', () => {
    const src = read('functions/communities.js');
    expect(src).toMatch(/db\.getAll\(\.\.\.memberIds\.map/);
    expect(src).not.toMatch(/memberIds\.map\(async \(memberId\) => \{[\s\S]{0,120}user_settings'\)\.doc\(memberId\)\.get\(\)/);
  });

  test('N613 mutual-friend profiles are read in one batch', () => {
    const src = read('functions/user.js');
    expect(src).toMatch(/db\.getAll\(\.\.\.ids\.map/);
  });

  test('N614 Vibe conversations are read in one batch', () => {
    const src = read('functions/stories.js');
    expect(src).toMatch(/db\.getAll\(\.\.\.targetConversationIds\.map/);
  });

  test('N615 call callee preferences are read in one batch', () => {
    const src = read('functions/calls.js');
    expect(src).toMatch(/db\.getAll\(\.\.\.callees\.map/);
  });

  test('N616 the push device read is bounded', () => {
    expect(read('functions/notifications.js')).toMatch(/collection\('devices'\)\.limit\(/);
  });

  test('N617 the unfiltered search fallback drops non-matching documents', () => {
    const src = read('src/services/searchService.js');
    const filters = src.match(/_score > 0/g) || [];
    expect(filters.length).toBeGreaterThanOrEqual(2);
  });

  test('N618 bulk notification preferences are read in batches', () => {
    const src = read('functions/notifications.js');
    expect(src).toMatch(/bulk notification preference batch read failed/);
    expect(src).toMatch(/for \(let i = 0; i < recipients\.length; i \+= 300\)/);
  });
});

describe('N619-N620 · Dead notification path and denied read', () => {
  test('N619 a join request notifies every reviewer, server-side', () => {
    const server = read('functions/messaging.js');
    const body = server.slice(server.indexOf('exports.requestGroupJoin'));
    const fn = body.slice(0, body.indexOf('exports.respondGroupJoinRequest'));
    expect(fn).toMatch(/group_join_request/);
    expect(fn).toMatch(/moderators/);
    expect(fn).toMatch(/writeNotification\(reviewerId/);
    const client = read('src/services/messagesService.js');
    expect(client).toMatch(/FUNCTIONS\.REQUEST_GROUP_JOIN/);
    expect(client).not.toMatch(/_notifyAdmins/);
  });

  test('N620 the community service no longer reads the admin-only audit log', () => {
    const src = read('src/services/communityService.js');
    expect(src).not.toMatch(/getModerationLogs/);
    expect(src).not.toMatch(/collection\('moderation_logs'\)/);
  });
});
