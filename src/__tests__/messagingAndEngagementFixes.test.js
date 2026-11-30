/**
 * src/__tests__/messagingAndEngagementFixes.test.js
 * Regression coverage for DM conversation creation/rules, push token upsert,
 * Vibe conversation visibility, Vibe relationship policy keys, and Post Poll /
 * Event / Q&A interactions.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Messaging DM creation & push token regressions', () => {
  test('startDirectConversation proceeds when pre-check getDoc throws permission-denied on missing doc', async () => {
    const { getMessagingService } = await import('../services/messagesService.js');
    const svc = getMessagingService();
    const origGetDoc = svc.fs?.getDoc;
    const origCreate = svc.createConversation;
    const origInitialized = svc.initialized;
    const origFs = svc.fs;
    const origFirestore = svc.firestore;

    try {
      svc.initialized = true;
      svc.firestore = {};
      svc.fs = {
        doc: (_db, _col, id) => ({ id }),
        getDoc: async () => {
          const err = new Error('Missing or insufficient permissions');
          err.code = 'permission-denied';
          throw err;
        },
      };
      svc.createConversation = async () => ({
        success: true,
        conversation: { id: 'direct_alice_bob' },
      });

      const res = await svc.startDirectConversation('bob', 'alice');
      expect(res).toEqual({ status: 'conversation', conversationId: 'direct_alice_bob' });
    } finally {
      if (origFs) svc.fs = origFs;
      if (origGetDoc && svc.fs) svc.fs.getDoc = origGetDoc;
      svc.createConversation = origCreate;
      svc.initialized = origInitialized;
      svc.firestore = origFirestore;
    }
  });

  test('registerPushToken uses setDoc with merge:true rather than failing updateDoc', async () => {
    const { getMessagingService } = await import('../services/messagesService.js');
    const svc = getMessagingService();
    const origInitialized = svc.initialized;
    const origFs = svc.fs;
    const origFirestore = svc.firestore;
    const setCalls = [];

    try {
      svc.initialized = true;
      svc.firestore = {};
      svc.fs = {
        doc: (_db, col, id) => ({ path: `${col}/${id}` }),
        setDoc: async (ref, data, opts) => {
          setCalls.push({ ref, data, opts });
        },
        serverTimestamp: () => 'SERVER_TS',
      };

      const res = await svc.registerPushToken('u_123', 'fcm_tok_abc');
      expect(res).toEqual({ success: true });
      expect(setCalls).toHaveLength(1);
      expect(setCalls[0].ref.path).toBe('user_settings/u_123');
      expect(setCalls[0].data.fcmToken).toBe('fcm_tok_abc');
      expect(setCalls[0].opts).toEqual({ merge: true });
    } finally {
      svc.fs = origFs;
      svc.initialized = origInitialized;
      svc.firestore = origFirestore;
    }
  });

  test('firestore.rules safely checks missing/null privacy maps in dmAllowedTo and allows missing direct_* doc get', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain('let userData = exists(userPath) ? get(userPath).data : {};');
    expect(rules).toContain("(settings is map && settings.get('privacy', {}) is map)");
    expect(rules).toContain("conversationId.matches('^direct_' + uid() + '_.*$')");
    expect(rules).toContain("conversationId.matches('^direct_.*_' + uid() + '$')");
    expect(rules).toContain('allow list: if isSignedIn() && uid() in resource.data.participants;');
  });

  test('Profile audio call actions route through startDirectConversation', () => {
    const hero = read('src/components/profile/ProfileHeroSection.jsx');
    const menu = read('src/components/profile/ProfileOptionsMenu.jsx');
    expect(hero).toContain('startDirectConversation(profileUid, authUser.uid)');
    expect(menu).toContain('startDirectConversation(userId, user.uid)');
  });
});

describe('Vibes & Post Poll / Event / Q&A wiring regressions', () => {
  test('functions/stories.js replyToVibe and shareVibe mark conversations isActive: true', () => {
    const storiesFn = read('functions/stories.js');
    const replyBlock = storiesFn.slice(storiesFn.indexOf('exports.replyToVibe'), storiesFn.indexOf('exports.shareVibe'));
    const shareBlock = storiesFn.slice(storiesFn.indexOf('exports.shareVibe'), storiesFn.indexOf('exports.getVibeInsights'));
    expect(replyBlock).toContain('isActive: true');
    expect(shareBlock).toContain('isActive: true');
  });

  test('StoriesScreen viewerSatisfiesPolicy uses socialGraphService canonical isFollowing/isFollower/isMutualFriend', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    const fnBlock = src.slice(src.indexOf('const viewerSatisfiesPolicy'), src.indexOf('const canReactToCurrent'));
    expect(fnBlock).toContain('activeCreatorRel?.isFollowing');
    expect(fnBlock).toContain('activeCreatorRel?.isMutualFriend');
    expect(fnBlock).toContain('activeCreatorRel?.isFollower');
    expect(fnBlock).not.toContain('activeCreatorRel?.following');
    expect(fnBlock).not.toContain('activeCreatorRel?.followedBy');
  });

  test('firestoreService exported getUserPollVote forwards options argument', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).toContain('getUserPollVote: (pid, uid, opts) => getFirestoreService().getUserPollVote(pid, uid, opts)');
  });

  test('PostCard persists livePoll results and distinguishes Going, Waitlisted, and Interested', () => {
    const src = read('src/screens/PostCard.jsx');
    expect(src).toContain('setLivePoll');
    expect(src).toContain("regStatus === 'checked_in'");
    expect(src).toContain("res?.status === 'waitlisted'");
    expect(src).toContain("newStatus === 'interested'");
  });

  test('EventDetailScreen includes checked_in as registered and allows Join Waitlist when full', () => {
    const src = read('src/screens/Event/EventDetailScreen.jsx');
    expect(src).toContain("['registered', 'checked_in'].includes");
    expect(src).toContain("stats?.isFull ? 'Join Waitlist'");
  });
});
