// src/__tests__/interactiveFeaturesParity.test.js
import fs from 'fs';
import path from 'path';
import { jest } from '@jest/globals';
import { SUPABASE_EDGE_ROUTES } from '../services/supabaseEdgeClient.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: jest.fn(async () => ({})),
  getFunctionsInstance: jest.fn(async () => ({})),
  getAuthInstance: jest.fn(async () => ({ currentUser: null })),
}));

jest.unstable_mockModule('firebase/firestore', () => ({
  collection: jest.fn(() => ({})),
  addDoc: jest.fn(async (_ref, data) => ({ id: 'poll_test_1', ...data })),
}));

describe('Interactive features parity (Polls, Q&A, Events, Communities, Reports)', () => {
  test('every SUPABASE_EDGE_ROUTES entry resolves to a real Edge Function handler', () => {
    const configToml = read('supabase/config.toml');
    const deploySh = read('scripts/deploy-supabase.sh');
    const socialGateway = read('supabase/functions/social-gateway/index.ts');
    const interactiveHandlers = read('supabase/functions/_shared/interactiveHandlers.ts');
    const communityEventsGateway = read('supabase/functions/community-events-gateway/index.ts');
    const notifyGateway = read('supabase/functions/notify-gateway/index.ts');
    const commerceGateway = read('supabase/functions/commerce-gateway/index.ts');

    const sourceByFn = {
      'notify-gateway': notifyGateway,
      'social-gateway': `${socialGateway}\n${interactiveHandlers}`,
      'commerce-gateway': commerceGateway,
      'community-events-gateway': communityEventsGateway,
    };

    const usedFns = new Set();
    for (const [rpcName, target] of Object.entries(SUPABASE_EDGE_ROUTES)) {
      usedFns.add(target.fn);
      const expectedPath = rpcName === 'sendTestPush' ? '/rpc/push/test' : `/rpc/${rpcName}`;
      expect(target.path).toBe(expectedPath);
      const fnSrc = sourceByFn[target.fn];
      expect(fnSrc).toBeDefined();
      expect(fnSrc.includes(rpcName)).toBe(true);
    }

    for (const fn of usedFns) {
      expect(configToml).toContain(`[functions.${fn}]`);
      expect(deploySh).toContain(fn);
    }
  });

  test('interactiveHandlers enforces CAS preconditions, dedupe, and authoritative notifications', () => {
    const src = read('supabase/functions/_shared/interactiveHandlers.ts');
    expect(src).toContain('currentDocument: { updateTime }');
    expect(src).toContain('currentDocument: { exists: false }');
    expect(src).toContain('updateTransforms');
    expect(src).toContain('checkBlockedPairServer');
    expect(src).toContain('dispatchAuthoritativeNotification');
    expect(src).toContain("type: 'question_answer'");
    expect(src).toContain("type: 'answer_accepted'");
    expect(src).toContain("type: 'poll_vote'");
    expect(src).toContain('answer_idempotency');
    expect(src).toContain('computePercentages');
  });

  test('close-circle and connection Vibes fan out to every recipient page', () => {
    const src = read('functions/stories.js');
    expect(src).toContain('circleQuery.startAfter(circleCursor)');
    expect(src).toContain('pairQuery.startAfter(pairCursor)');
    expect(src).not.toContain(".collection('close_circle').limit(500).get()");
    expect(src).toContain('async function deleteSubcollection(subRef, pageSize = 500)');
    expect(src).toContain('query = query.startAfter(last)');
  });

  test('a GDPR export never claims completeness over a truncated or failed section', () => {
    const src = read('supabase/functions/_shared/sessionAndPrivacyHandlers.ts');
    const ui = read('src/screens/DataUsageScreen.jsx');
    expect(src).toContain("status: warnings.length > 0 ? 'export_partial' : 'export_complete'");
    expect(src).not.toContain('conversations.slice(0, 20)');
    expect(src).toContain('truncated at ${MAX_EXPORT_DOCS_PER_COLLECTION}');
    expect(ui).toContain("data.status === 'export_partial'");
    const firebase = read('functions/userExport.js');
    expect(firebase).toContain("status: warnings.length > 0 ? 'export_partial' : 'export_complete'");
    expect(firebase).toContain("'array-contains'");
    expect(firebase).toContain("collect('coinTransactions'");
    expect(firebase).toContain('const messages = []');
    expect(firebase).not.toContain('.catch(() => null);\n  return snap');
  });

  test('a report target id cannot be a document path and duplicate reports are atomic', () => {
    const src = read('functions/moderation.js');
    expect(src).toContain("targetId.includes('/')");
    expect(src).toContain('await reportRef.create(');
    expect(src).not.toMatch(/if \(\(await reportRef\.get\(\)\)\.exists\)/);
  });

  test('ad selection pages the block graph instead of stopping at 500', () => {
    const monetization = read('functions/monetization.js');
    const advertising = read('functions/advertising.js');
    expect(monetization).toContain('readMutualBlockIds(uid)');
    expect(monetization).not.toMatch(/where\('blockerId', '==', uid\)\.limit\(500\)/);
    expect(advertising).toContain('return readMutualBlockIds(uid)');
  });

  test('standalone poll voting refuses a blocked creator', () => {
    const src = read('functions/polls.js');
    expect(src).toMatch(/const creatorId = String\(poll\.creatorId \|\| poll\.authorId \|\| ''\)/);
    expect(src).toMatch(/db\.collection\('blocks'\)\.where\('blockerId', '==', uid\)\.where\('blockedId', '==', creatorId\)/);
    expect(src).toMatch(/db\.collection\('blocks'\)\.where\('blockerId', '==', creatorId\)\.where\('blockedId', '==', uid\)/);
    expect(src).toMatch(/db\.collection\('mutes'\)\.where\('muterId', '==', uid\)\.where\('mutedId', '==', creatorId\)/);
  });

  test('event capacity is counted from the attendee map, not a drifted stats field', () => {
    const src = read('supabase/functions/community-events-gateway/index.ts');
    expect(src).toMatch(/const currentRegistered = Object\.values\(attendees\)/);
    expect(src).toMatch(/const currentWaitlist = Object\.values\(attendees\)/);
    expect(src).not.toMatch(/const currentRegistered = Math\.max\(0, Number\(stats\.attendeeCount\)/);

    const firebase = read('functions/events.js');
    expect(firebase).toContain('function countRegisteredSeats(event)');
    expect(firebase).toMatch(/const registered = countRegisteredSeats\(event\)/);
    expect(firebase).not.toMatch(/const registered = Number\(event\.stats\?\.attendeeCount\)/);
  });

  test('cancelling an event refunds every ticket page, not the first 500', () => {
    const src = read('functions/events.js');
    expect(src).toContain('ticketsQuery.startAfter(lastTicket)');
    expect(src).toContain('if (ticketsSnap.size < 500) break;');
  });

  test('community admin cannot remove the owner and approval requires a pending request', () => {
    const src = read('supabase/functions/community-events-gateway/index.ts');
    expect(src).toMatch(/members\[targetUserId\]\?\.role === 'owner'/);
    expect(src).toMatch(/The owner cannot be removed/);
    expect(src).toMatch(/rpc === 'approveJoinRequest' && !pending\[requesterId\]/);
  });

  test('community-events-gateway enforces role checks, capacity/waitlist, and paid ticket fail-closed guard', () => {
    const src = read('supabase/functions/community-events-gateway/index.ts');
    expect(src).toContain('Paid ticket checkout requires payment gateway activation');
    expect(src).toContain('assertCommunityRole');
    expect(src).toContain('checkBlockedPairServer');
    expect(src).toContain('promoteEventWaitlist');
    expect(src).toContain('currentDocument: { updateTime }');
    expect(src).toContain("type: 'event_rsvp'");
    expect(src).toContain("type: 'community_join_approved'");
  });

  test('pollService.createPoll rejects duplicate options and applies durationHours', async () => {
    const { pollService } = await import('../services/pollService.js');
    const creator = { uid: 'user_1', displayName: 'Tester' };

    await expect(
      pollService.createPoll({
        question: 'Best runtime?',
        options: ['React', 'react'],
        creator,
      })
    ).rejects.toThrow(/unique/i);

    const created = await pollService.createPoll({
      question: 'Best runtime?',
      options: ['Option A', 'Option B', 'Option C'],
      creator,
      durationHours: 72,
    });
    expect(created.status).toBe('open');
    expect(created.options).toHaveLength(3);
    const diffHours = (new Date(created.endsAt).getTime() - new Date(created.createdAt).getTime()) / 3600000;
    expect(Math.round(diffHours)).toBe(72);
  });

  test('a Supabase report increments a distinct-reporter count and auto-hides', () => {
    const src = read('supabase/functions/_shared/interactiveHandlers.ts');
    expect(src).toMatch(/AUTO_HIDE_REPORT_THRESHOLD = 3/);
    expect(src).toMatch(/report_counts\//);
    expect(src).toMatch(/fieldPath: 'reportCount', increment/);
    expect(src).toMatch(/status: 'under_review', moderationStatus: 'under_review'/);
    expect(src).toMatch(/isHidden: true, moderationStatus: 'under_review'/);
    // The reported id is used to build a document path, so it must not traverse.
    expect(src).toMatch(/targetId\.includes\('\/'\) \|\| targetId\.includes\('\.\.'\)/);
  });

  test('pollService no longer tells users to deploy Firebase Cloud Functions', () => {
    const src = read('src/services/pollService.js');
    expect(src).not.toMatch(/votePoll Cloud Function to be deployed/i);
  });
});
