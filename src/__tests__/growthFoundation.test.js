import { beforeEach, describe, expect, test } from '@jest/globals';
import {
  buildUserEventPayload,
  normalizeTopics,
} from '../services/userEventService.js';
import {
  REFERRAL_ATTRIBUTION_TTL_MS,
  REFERRAL_STORAGE_KEY,
  buildReferralLink,
  captureReferralFromLocation,
  clearStoredReferral,
  getStoredReferral,
} from '../services/referralService.js';
import { getReferralUrl } from '../utils/shareUtils.js';
import { isEdgeReadOnlyRpc, resolveEdgeRoute } from '../services/supabaseEdgeClient.js';

describe('referral attribution', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('captures a valid ref once with a bounded TTL and source', () => {
    const entry = captureReferralFromLocation({ search: '?ref=referrer-1&utm_source=campus' });
    expect(entry).toMatchObject({ referrerId: 'referrer-1', source: 'campus' });
    expect(entry.expiresAt - entry.capturedAt).toBe(REFERRAL_ATTRIBUTION_TTL_MS);
    expect(JSON.parse(localStorage.getItem(REFERRAL_STORAGE_KEY))).toMatchObject({ referrerId: 'referrer-1' });
  });

  test('rejects malformed refs and expired entries', () => {
    expect(captureReferralFromLocation({ search: '?ref=../../etc/passwd' })).toBeNull();
    localStorage.setItem(REFERRAL_STORAGE_KEY, JSON.stringify({
      referrerId: 'referrer-1',
      source: 'link',
      capturedAt: Date.now() - REFERRAL_ATTRIBUTION_TTL_MS - 1,
      expiresAt: Date.now() - 1,
    }));
    expect(getStoredReferral()).toBeNull();
    expect(localStorage.getItem(REFERRAL_STORAGE_KEY)).toBeNull();
  });

  test('builds a signup link that preserves the referrer id', () => {
    expect(getReferralUrl({ uid: 'user/with?chars' })).toContain('/signup/step1?ref=user%2Fwith%3Fchars');
    expect(buildReferralLink('referrer-1')).toContain('/signup/step1?ref=referrer-1&utm_source=referral');
    clearStoredReferral();
  });
});

describe('engagement event payloads', () => {
  test('keeps only bounded, non-sensitive fields', () => {
    const payload = buildUserEventPayload('viewer-1', 'like', {
      postId: 'post_1',
      authorId: 'author-1',
      topics: ['#Naija', 'tech', 'tech', 'a'.repeat(100), 'x', 'y', 'z'],
      content: 'private message text',
      email: 'person@example.com',
    });
    expect(payload).toEqual({
      userId: 'viewer-1',
      type: 'like',
      source: 'client',
      targetId: 'post_1',
      postId: 'post_1',
      authorId: 'author-1',
      topics: ['naija', 'tech', 'a'.repeat(32), 'x', 'y'],
    });
  });

  test('rejects foreign users, malformed ids and unknown event types', () => {
    expect(buildUserEventPayload('viewer-1', 'like', { userId: 'other', postId: 'post_1' })).toBeNull();
    expect(buildUserEventPayload('viewer-1', 'like', { postId: '../post' })).not.toHaveProperty('postId');
    expect(buildUserEventPayload('viewer-1', 'made_up', { postId: 'post_1' })).toBeNull();
    expect(normalizeTopics(null)).toEqual([]);
  });
});

describe('personalizeFeed edge contract', () => {
  test('uses the real social-gateway route and treats the feed read as coalescible', () => {
    expect(resolveEdgeRoute('personalizeFeed')).toEqual({
      fn: 'social-gateway',
      path: '/rpc/personalizeFeed',
    });
    expect(isEdgeReadOnlyRpc('personalizeFeed')).toBe(true);
    expect(resolveEdgeRoute('recordReferral')).toEqual({
      fn: 'social-gateway',
      path: '/rpc/recordReferral',
    });
  });
});
