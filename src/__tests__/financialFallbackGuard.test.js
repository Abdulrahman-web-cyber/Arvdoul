import { describe, expect, it } from '@jest/globals';
import {
  FUNCTIONS,
  canFallbackAfterEdgeFailure,
  isSingleAuthorityMutation,
} from '../services/callableService.js';

describe('financial fallback guard', () => {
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

  it('allows only explicit read-only callables to fall back', () => {
    expect(canFallbackAfterEdgeFailure(FUNCTIONS.GET_ADMIN_STATUS)).toBe(true);
    expect(canFallbackAfterEdgeFailure(FUNCTIONS.GET_USER_NOTIFICATIONS)).toBe(true);
    expect(canFallbackAfterEdgeFailure(FUNCTIONS.SEARCH_GLOBAL_USERS)).toBe(true);
    expect(canFallbackAfterEdgeFailure('anUnknownFutureCallable')).toBe(false);
  });
});
