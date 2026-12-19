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
      expect(target.path).toBe(`/rpc/${rpcName}`);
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

  test('pollService no longer tells users to deploy Firebase Cloud Functions', () => {
    const src = read('src/services/pollService.js');
    expect(src).not.toMatch(/votePoll Cloud Function to be deployed/i);
  });
});
