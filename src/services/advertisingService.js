// src/services/advertisingService.js
// Dedicated client service for the Arvdoul Advertising Center.
// Strictly separated from Virtual Coins Wallet and Creator Earnings.

import { callFunction, FUNCTIONS, isCallableUnavailableError } from './callableService.js';

function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ad_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const AD_FEED_CACHE_TTL_MS = 60_000;
const adFeedCache = new Map();
const adFeedInflight = new Map();

class AdvertisingService {
  async getOrCreateAdAccount(currency = 'USD') {
    return callFunction(FUNCTIONS.GET_OR_CREATE_AD_ACCOUNT, { currency });
  }

  async fundAdAccount({
    amountCents,
    currency = 'USD',
    paymentReference = '',
    paymentMethodId,
    idempotencyKey = null,
    confirmCardPayment = null,
  }) {
    const key = idempotencyKey || newIdempotencyKey();
    const payload = {
      amountCents,
      currency,
      paymentReference,
      idempotencyKey: key,
    };
    if (typeof confirmCardPayment === 'function') {
      payload.allow3ds = true;
    }
    if (paymentMethodId) {
      payload.paymentMethodId = paymentMethodId;
    }
    const res = await callFunction(FUNCTIONS.FUND_AD_ACCOUNT, payload);
    if (res?.requiresAction && res?.clientSecret) {
      if (typeof confirmCardPayment !== 'function') {
        throw new Error('Additional card authentication (3D Secure) is required.');
      }
      const { error, paymentIntent } = await confirmCardPayment(res.clientSecret);
      if (error) {
        throw new Error(error.message || '3D Secure authentication failed.');
      }
      return callFunction(FUNCTIONS.FUND_AD_ACCOUNT, {
        amountCents,
        currency,
        paymentReference,
        idempotencyKey: res.idempotencyKey || key,
        paymentIntentId: paymentIntent?.id || res.paymentIntentId,
      });
    }
    return res;
  }

  async createAdCampaign(payload) {
    const res = await callFunction(FUNCTIONS.CREATE_AD_CAMPAIGN, payload);
    this.clearFeedAdsCache();
    return res;
  }

  async updateAdCampaign(campaignId, updates) {
    const res = await callFunction(FUNCTIONS.UPDATE_AD_CAMPAIGN, { campaignId, updates });
    this.clearFeedAdsCache();
    return res;
  }

  async setAdCampaignStatus(campaignId, status) {
    const res = await callFunction(FUNCTIONS.SET_AD_CAMPAIGN_STATUS, { campaignId, status });
    this.clearFeedAdsCache();
    return res;
  }

  async submitAdCampaignForReview(campaignId, complianceNotes = '') {
    return callFunction(FUNCTIONS.SUBMIT_AD_CAMPAIGN_FOR_REVIEW, { campaignId, complianceNotes });
  }

  async listAdCampaigns(limit = 50) {
    return callFunction(FUNCTIONS.LIST_AD_CAMPAIGNS, { limit });
  }

  async listAdModerationQueue(status = 'pending_review') {
    return callFunction(FUNCTIONS.LIST_AD_MODERATION_QUEUE, { status });
  }

  async reviewAdCampaign({ campaignId, reviewId = null, decision, notes = '' }) {
    const res = await callFunction(FUNCTIONS.REVIEW_AD_CAMPAIGN, { campaignId, reviewId, decision, notes });
    this.clearFeedAdsCache();
    return res;
  }

  async getAdCampaignAnalytics(campaignId) {
    return callFunction(FUNCTIONS.GET_AD_CAMPAIGN_ANALYTICS, { campaignId });
  }

  async getAdBillingLedger(limit = 50) {
    return callFunction(FUNCTIONS.GET_AD_BILLING_LEDGER, { limit });
  }

  async listAdInvoices(limit = 50) {
    return callFunction(FUNCTIONS.LIST_AD_INVOICES, { limit });
  }

  async requestAdRefundOrDispute({ campaignId = null, reason, requestedAmountCents }) {
    return callFunction(FUNCTIONS.REQUEST_AD_REFUND_OR_DISPUTE, {
      campaignId,
      reason,
      requestedAmountCents,
    });
  }

  async adminResolveAdDispute({ disputeId, decision, resolutionNotes = '' }) {
    return callFunction(FUNCTIONS.ADMIN_RESOLVE_AD_DISPUTE, {
      disputeId,
      decision,
      resolutionNotes,
    });
  }

  async recordAdDeliveryEvent({ campaignId, eventType = 'impression', placement = 'home', idempotencyKey = null }) {
    const key = idempotencyKey || newIdempotencyKey();
    return callFunction(FUNCTIONS.RECORD_AD_DELIVERY_EVENT, {
      campaignId,
      eventType,
      placement,
      idempotencyKey: key,
    });
  }

  async trackAdConversion({ campaignId, eventType = 'click', valueCents = 0 }) {
    return callFunction(FUNCTIONS.TRACK_AD_CONVERSION, { campaignId, eventType, valueCents });
  }

  clearFeedAdsCache(placement = null) {
    if (placement) {
      for (const k of adFeedCache.keys()) {
        if (k.includes(`:${placement}:`)) adFeedCache.delete(k);
      }
      return;
    }
    adFeedCache.clear();
  }

  async getEligibleFeedAds(placement = 'home', limit = 5, { forceRefresh = false, query = '' } = {}) {
    const cleanQuery = String(query || '').trim().toLowerCase();
    // Targeting is viewer-specific; a cache key without the account would serve
    // the previous user's ad set after an account switch.
    const viewerUid = typeof window !== 'undefined'
      ? window._arvdoul_auth?.currentUser?.uid || 'anon'
      : 'anon';
    const cacheKey = `${viewerUid}:${placement}:${limit}:${cleanQuery}`;
    if (!forceRefresh) {
      const hit = adFeedCache.get(cacheKey);
      if (hit && Date.now() - hit.ts < AD_FEED_CACHE_TTL_MS) {
        return hit.data;
      }
      const inflight = adFeedInflight.get(cacheKey);
      if (inflight) return inflight;
    }

    const req = callFunction(FUNCTIONS.GET_ELIGIBLE_FEED_ADS, {
      placement,
      limit,
      ...(cleanQuery ? { query: cleanQuery } : {}),
    })
      .then((res) => {
        adFeedCache.set(cacheKey, { ts: Date.now(), data: res, ttl: AD_FEED_CACHE_TTL_MS });
        return res;
      })
      .catch((err) => {
        if (isCallableUnavailableError(err)) {
          const fallback = { ads: [], unavailable: true };
          adFeedCache.set(cacheKey, { ts: Date.now(), data: fallback, ttl: AD_FEED_CACHE_TTL_MS });
          return fallback;
        }
        throw err;
      })
      .finally(() => {
        if (adFeedInflight.get(cacheKey) === req) {
          adFeedInflight.delete(cacheKey);
        }
      });

    adFeedInflight.set(cacheKey, req);
    return req;
  }
}

export const advertisingService = new AdvertisingService();
export default advertisingService;
