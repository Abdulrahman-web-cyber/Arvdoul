// src/services/creatorEarningsService.js
// Dedicated service for the Creator Earnings Ledger, Affiliate Links, and Promo Codes.
// Strictly separated from Virtual Coins Wallet and Advertiser Ad Spend.

import { callFunction, FUNCTIONS } from './callableService.js';

class CreatorEarningsService {
  async getEarningsLedger(limit = 50) {
    return callFunction(FUNCTIONS.GET_CREATOR_EARNINGS_LEDGER, { limit });
  }

  async sendTip({ recipientUid, amount, contextType = 'profile', contextId = null, message = '', idempotencyKey = null }) {
    const result = await callFunction(FUNCTIONS.SEND_CREATOR_TIP, {
      recipientUid,
      amount,
      contextType,
      contextId,
      message,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    // The callable debits the sender's coin ledger outside monetizationService,
    // so clear its short-lived balance cache before any screen re-reads it.
    const { getMonetizationService } = await import('./monetizationService.js');
    getMonetizationService().invalidateBalanceCache();
    return result;
  }

  async getCashBalance() {
    return callFunction(FUNCTIONS.GET_CREATOR_CASH_BALANCE, {});
  }

  async requestPayout({ amountMinor, currency = 'USD', idempotencyKey = null }) {
    return callFunction(FUNCTIONS.REQUEST_CREATOR_PAYOUT, {
      amountMinor,
      currency,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async getPayouts(limit = 25) {
    return callFunction(FUNCTIONS.GET_CREATOR_PAYOUTS, { limit });
  }

  async approvePayout(payoutId) {
    return callFunction(FUNCTIONS.APPROVE_CREATOR_PAYOUT, { payoutId });
  }

  async rejectPayout(payoutId, reason = '') {
    return callFunction(FUNCTIONS.REJECT_CREATOR_PAYOUT, { payoutId, reason });
  }

  async createAffiliateLink({ postId = null, label, destinationUrl, commissionRatePct = 10 }) {
    return callFunction(FUNCTIONS.CREATE_AFFILIATE_LINK, {
      postId,
      label,
      destinationUrl,
      commissionRatePct,
    });
  }

  async createPromoCode({ code, discountText = '', expiresAt = null }) {
    return callFunction(FUNCTIONS.CREATE_PROMO_CODE, {
      code,
      discountText,
      expiresAt,
    });
  }

  async listAffiliateAssets() {
    return callFunction(FUNCTIONS.LIST_CREATOR_AFFILIATE_ASSETS, {});
  }

  async trackAffiliateConversion(linkId, eventType = 'click') {
    return callFunction(FUNCTIONS.TRACK_AFFILIATE_CONVERSION, { linkId, eventType });
  }
}

export const creatorEarningsService = new CreatorEarningsService();
export default creatorEarningsService;
