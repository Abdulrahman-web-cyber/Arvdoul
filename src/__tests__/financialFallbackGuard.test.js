import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import {
  FUNCTIONS,
  canFallbackAfterEdgeFailure,
  isSingleAuthorityMutation,
} from '../services/callableService.js';

describe('financial fallback guard', () => {
  it('keeps the canonical callable service independent of Firebase Functions', () => {
    const source = read('src/services/callableService.js');
    expect(source).not.toMatch(/firebase\\/functions/);
    expect(source).not.toContain('getFunctionsInstance');
    expect(source).toContain('Firebase Cloud Functions fallback is disabled');
  });

  it('never allows a financial mutation to fall back to Firebase', () => {
    const financialMutations = [
      FUNCTIONS.PURCHASE_COINS,
      FUNCTIONS.SEND_GIFT,
      FUNCTIONS.SEND_CREATOR_TIP,
      FUNCTIONS.BOOST_POST,
      FUNCTIONS.PAY_PER_VIEW,
      FUNCTIONS.PURCHASE_MARKETPLACE_ITEM,
      FUNCTIONS.FUND_AD_ACCOUNT,
      FUNCTIONS.REQUEST_CREATOR_PAYOUT,
      FUNCTIONS.APPROVE_CREATOR_PAYOUT,
      FUNCTIONS.RECORD_AD_DELIVERY_EVENT,
      FUNCTIONS.REFUND_EVENT_TICKET,
    ];
    for (const name of financialMutations) {
      expect(canFallbackAfterEdgeFailure(name)).toBe(false);
      expect(isSingleAuthorityMutation(name)).toBe(true);
    }
  });

  it('does not allow non-financial mutations to be replayed on Firebase either', () => {
    for (const name of [
      FUNCTIONS.SEND_NOTIFICATION,
      FUNCTIONS.VOTE_POLL,
      FUNCTIONS.CREATE_COMMUNITY,
      FUNCTIONS.SEND_CHANNEL_MESSAGE,
      FUNCTIONS.INITIATE_CALL,
      FUNCTIONS.PUBLISH_VIBE,
    ]) {
      expect(canFallbackAfterEdgeFailure(name)).toBe(false);
    }
  });

  it('never falls back to Firebase Functions, including for read-only calls', () => {
    for (const name of [
      FUNCTIONS.GET_ADMIN_STATUS,
      FUNCTIONS.GET_USER_NOTIFICATIONS,
      FUNCTIONS.SEARCH_GLOBAL_USERS,
      'anUnknownFutureCallable',
    ]) {
      expect(canFallbackAfterEdgeFailure(name)).toBe(false);
      expect(isSingleAuthorityMutation(name)).toBe(true);
    }
  });
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('financial Firestore projection replay', () => {
  it('replays a missing purchase projection after the PostgreSQL ledger committed', () => {
    const src = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(src).toContain('projectionMarker = await firestoreGetDoc(');
    expect(src).toContain('const needsProjectionReplay = !projectionMarker;');
    expect(src).not.toMatch(/if \(applied\) \{\s*\/\/ Never re-seed/);
  });

  it('enforces the recipient gift policy from both settings copies', () => {
    const src = read('supabase/functions/_shared/giftPolicyServer.ts');
    expect(src).toContain('user_settings/${recipientUid}');
    expect(src).toContain('users/${recipientUid}');
    expect(src).toContain('profilePrivacy');
  });

  it('sends a received tip to the recipient wallet, not the sender profile', () => {
    const src = read('functions/creatorFinance.js');
    expect(src).toContain("contextType === 'profile') actionUrl = `/profile/${recipientUid}`");
    expect(src).toContain("contextType === 'coin_send' || contextType === 'gift') actionUrl = '/wallet'");
    const edge = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(edge).toContain("contextType === 'profile'");
    expect(edge).toContain('`/profile/${recipientUid}`');
  });

  it('moves a Space tip total once and validates the recipient', () => {
    const src = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(src).toContain('creator_tip_effects/${tipId}');
    expect(src).toContain('tipsTotalCoins');
    expect(src).toContain("contextId && contextType === 'space'");
    expect(src).toContain('The tip recipient is not in this Space.');
  });

  it('replays gift spend projections and does not swallow allocation sync failures', () => {
    const src = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(src).toContain('const needsProjectionReplay = !projectionMarker;');
    expect(src).not.toContain('.catch(() => [])');
  });
});
