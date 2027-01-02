import { beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import {
  REFERRAL_STORAGE_KEY,
  buildReferralLink,
  captureReferralFromLocation,
  clearStoredReferral,
  getStoredReferral,
} from '../services/referralService.js';
import { getReferralUrl } from '../utils/shareUtils.js';
import { isEdgeReadOnlyRpc, resolveEdgeRoute } from '../services/supabaseEdgeClient.js';
import { PRODUCT_EVENT_TYPES, recordProductEvent } from '../services/productAnalyticsService.js';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

describe('stable referral codes', () => {
  beforeEach(() => {
    localStorage.clear();
    clearStoredReferral();
  });

  test('captures a stable code and builds a code-based invite link', () => {
    const entry = captureReferralFromLocation({ search: '?ref=AB12CD34&utm_source=campus' });
    expect(entry).toMatchObject({
      referrerId: 'AB12CD34',
      referralCode: 'AB12CD34',
      source: 'campus',
    });
    expect(getStoredReferral()?.referralCode).toBe('AB12CD34');
    expect(buildReferralLink({ uid: 'referrer-1' }, { code: 'AB12CD34' }))
      .toContain('/signup/step1?ref=AB12CD34&utm_source=referral');
    expect(getReferralUrl({ uid: 'referrer-1' }, { code: 'AB12CD34' }))
      .toContain('ref=AB12CD34');
  });

  test('keeps old uid links working and does not turn a uid into a code', () => {
    const entry = captureReferralFromLocation({ search: '?ref=legacy-user-1' });
    expect(entry?.referralCode).toBeNull();
    expect(buildReferralLink('legacy-user-1')).toContain('ref=legacy-user-1');
    expect(JSON.parse(localStorage.getItem(REFERRAL_STORAGE_KEY))?.referralCode).toBeNull();
  });

  test('rejects malformed referral codes before storage', () => {
    expect(captureReferralFromLocation({ search: '?ref=../../etc/passwd' })).toBeNull();
    expect(captureReferralFromLocation({ search: '?ref=AB12$' })).toBeNull();
  });
});

describe('product event request contract', () => {
  test('does not attempt a client event without an authenticated session', async () => {
    const previous = window._arvdoul_auth;
    window._arvdoul_auth = null;
    await expect(recordProductEvent('post_created', { targetId: 'post-1' })).resolves.toBeNull();
    window._arvdoul_auth = previous;
  });

  test('never lets a client name a server-owned event', async () => {
    window._arvdoul_auth = { currentUser: { uid: 'user-1' } };
    await expect(recordProductEvent('vibe_created', { targetId: 'story-1' })).resolves.toBeNull();
    await expect(recordProductEvent('live_session_attended', { targetId: 'live-1' })).resolves.toBeNull();
    window._arvdoul_auth = null;
  });

  test('declares the canonical event names', () => {
    expect(PRODUCT_EVENT_TYPES).toEqual(expect.arrayContaining([
      'registration_completed',
      'profile_completed',
      'referral_attributed',
      'referral_received',
      'post_created',
      'vibe_created',
      'comment_created',
      'conversation_started',
      'meaningful_message_sent',
      'community_joined',
      'live_session_attended',
      'creator_followed',
      'content_saved',
      'creator_interaction',
    ]));
  });
});

describe('analytics edge routing and database contract', () => {
  test('new report/referral reads are coalescible and mutations are not', () => {
    expect(resolveEdgeRoute('getGrowthReport')).toEqual({
      fn: 'social-gateway',
      path: '/rpc/getGrowthReport',
    });
    expect(resolveEdgeRoute('recordProductEvent')).toEqual({
      fn: 'social-gateway',
      path: '/rpc/recordProductEvent',
    });
    expect(isEdgeReadOnlyRpc('getGrowthReport')).toBe(true);
    expect(isEdgeReadOnlyRpc('getReferralSummary')).toBe(true);
    expect(isEdgeReadOnlyRpc('getReferralCode')).toBe(false);
    expect(isEdgeReadOnlyRpc('recordProductEvent')).toBe(false);
  });

  test('the migration keeps analytics service-role only and schedules aggregation', () => {
    const sql = read('supabase/migrations/20261229000001_product_analytics.sql');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.product_events');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE public.product_events');
    expect(sql).toContain('TO service_role');
    expect(sql).toContain('arvdoul_get_growth_report');
    expect(sql).toContain('arvdoul_get_referral_summary');
    expect(sql).toContain("'product_analytics_aggregation'");
    expect(sql).toContain("'user_event_retention'");
  });
});
