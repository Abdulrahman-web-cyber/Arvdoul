// src/__tests__/platformScalePassV3.test.js
//
// Guards the "run it like a platform" pass: notification aggregation, push
// collapse, group read receipts, callable payload bounds, ledger reconciliation,
// App Check adoption on money/admin callables, feed author cap and i18n key
// integrity. Each assertion pins behaviour that was either missing or wrong.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, it, expect } from '@jest/globals';

import {
  resolveGroupReceipts,
  resolveMessageDeliveryState,
  MESSAGE_DELIVERY_STATES,
} from '../config/messagingContracts.js';
import { formatNotificationActors } from '../utils/notificationText.js';

const require = createRequire(import.meta.url);
const root = join(process.cwd());
const read = (p) => readFileSync(join(root, p), 'utf8');

const notificationWriter = require('../../functions/notificationWriter.js');
const validation = require('../../functions/validation.js');
const { compareLedgerToWallets } = require('../../functions/ledgerMath.js');

describe('notification aggregation (Facebook-style collapse)', () => {
  it('aggregates only social activity that names a target', () => {
    expect(notificationWriter.aggregateTarget({ postId: 'p1' })).toBe('p1');
    expect(notificationWriter.aggregateTarget({ conversationId: 'c1', postId: 'p1' })).toBe('p1');
    expect(notificationWriter.aggregateTarget({})).toBeNull();
    expect(notificationWriter.AGGREGATABLE_TYPES.has('like')).toBe(true);
    expect(notificationWriter.AGGREGATABLE_TYPES.has('follow')).toBe(true);
    // A financial/security notice must never collapse into a social row.
    expect(notificationWriter.AGGREGATABLE_TYPES.has('payout')).toBe(false);
    expect(notificationWriter.AGGREGATABLE_TYPES.has('security_alert')).toBe(false);
  });

  it('uses a deterministic per-(type,target) id and stores the actor set', () => {
    const src = read('functions/notificationWriter.js');
    expect(src).toContain('agg_${type}_${target}');
    expect(src).toContain('actorCount');
    expect(src).toContain('lastActorName');
    expect(src).toContain('MAX_AGGREGATED_ACTORS');
    // A retried write must not double-count the same actor.
    expect(src).toContain('alreadyCounted');
  });

  it('composes the inbox sentence from the stored actors', () => {
    expect(formatNotificationActors({
      type: 'like', actorCount: 4, lastActorName: 'Alice',
      actors: [{ id: 'a', name: 'Alice' }],
    })).toBe('Alice and 3 others liked your post');
    expect(formatNotificationActors({
      type: 'follow', actorCount: 2, lastActorName: 'Bob',
    })).toBe('Bob and 1 other started following you');
    // Not aggregated → the server message stands.
    expect(formatNotificationActors({ type: 'like', actorCount: 1 })).toBeNull();
    expect(formatNotificationActors(null)).toBeNull();
  });

  it('derives a bounded, platform-safe push collapse key', () => {
    expect(notificationWriter.deriveCollapseKey({ type: 'message', conversationId: 'c1' }))
      .toBe('message_c1');
    expect(notificationWriter.deriveCollapseKey({ type: 'like', data: { postId: 'p 1/x' } }))
      .toBe('like_p_1_x');
    expect(notificationWriter.deriveCollapseKey({ type: 'x'.repeat(200), targetId: 'y'.repeat(200) }).length)
      .toBeLessThanOrEqual(64);
    const fcm = read('functions/notifications.js');
    expect(fcm).toContain('android: {');
    expect(fcm).toContain('collapseKey');
    expect(fcm).toContain("'apns-collapse-id'");
    expect(fcm).toContain('Topic: collapseKey.slice(0, 32)');
  });

  it('computes DND hours on a 0-23 clock (midnight is 0, not 24)', () => {
    const dnd = { enabled: true, start: 22, end: 6, timezone: 'UTC' };
    expect(notificationWriter.isDNDActive(dnd, new Date('2026-01-01T00:30:00Z'))).toBe(true);
    expect(notificationWriter.isDNDActive(dnd, new Date('2026-01-01T12:00:00Z'))).toBe(false);
  });
});

describe('group read receipts (WhatsApp semantics)', () => {
  const base = {
    senderId: 'me',
    participants: ['me', 'a', 'b'],
    createdAt: { toMillis: () => 1000, seconds: 1 },
  };

  it('counts readers per message instead of taking the latest watermark', () => {
    const receipts = resolveGroupReceipts(base, {
      lastRead: { me: 5000, a: 2000, b: 0 },
      lastDelivered: { a: 2000, b: 2000 },
      participants: base.participants,
    });
    expect(receipts).toEqual({ readCount: 1, deliveredCount: 2, totalOthers: 2 });
    // One of two others read it → double grey, not blue.
    expect(resolveMessageDeliveryState(base, {
      isOwn: true, readCount: 1, deliveredCount: 2, totalOthers: 2,
    })).toBe(MESSAGE_DELIVERY_STATES.DELIVERED);
  });

  it('is READ only when every other participant read it', () => {
    const receipts = resolveGroupReceipts(base, {
      lastRead: { me: 5000, a: 2000, b: 2000 },
      lastDelivered: {},
      participants: base.participants,
    });
    expect(receipts.readCount).toBe(2);
    expect(resolveMessageDeliveryState(base, {
      isOwn: true, readCount: 2, deliveredCount: 2, totalOthers: 2,
    })).toBe(MESSAGE_DELIVERY_STATES.READ);
  });

  it('keeps the direct-chat watermark path', () => {
    expect(resolveMessageDeliveryState(
      { createdAt: { toMillis: () => 1000 }, senderId: 'me' },
      { isOwn: true, peerLastReadAt: 2000 }
    )).toBe(MESSAGE_DELIVERY_STATES.READ);
    // A local (not yet server-stamped) message cannot be reported as read.
    expect(resolveMessageDeliveryState(
      { _local: true, createdAt: { toMillis: () => 1000 } },
      { isOwn: true, peerLastReadAt: 2000 }
    )).toBe(MESSAGE_DELIVERY_STATES.PERSISTED);
  });

  it('ChatScreen no longer applies the group max to direct receipts', () => {
    const src = read('src/screens/ChatScreen.jsx');
    expect(src).toContain('isDirectConversation');
    expect(src).toContain('resolveGroupReceipts');
    expect(src).toContain('groupReceipts={groupReceiptsByMessageId?.[msg.id] || null}');
  });
});

describe('callable payload bounds (callables bypass Firestore rules)', () => {
  it('rejects an over-limit string with invalid-argument', () => {
    expect(() => validation.assertString('x'.repeat(101), { field: 'bio', max: 100 }))
      .toThrow(/bio must be at most 100/);
    expect(validation.assertString('  hi  ', { field: 'bio', max: 100 })).toBe('hi');
    expect(validation.assertString(undefined, { field: 'bio' })).toBe('');
    expect(() => validation.assertString('', { field: 'name', required: true })).toThrow(/required/);
  });

  it('rejects non-finite numbers and non-https media URLs', () => {
    expect(() => validation.assertNumber('abc', { field: 'coins' })).toThrow(/number/);
    expect(validation.assertNumber('5', { field: 'coins', min: 1, max: 10 })).toBe(5);
    expect(() => validation.assertNumber(11, { field: 'coins', max: 10 })).toThrow(/between/);
    expect(() => validation.assertHttpsUrl('blob:http://x/y', { field: 'audioUrl' })).toThrow(/https/);
    expect(validation.assertHttpsUrl('https://cdn/x.mp3', { field: 'audioUrl' })).toBe('https://cdn/x.mp3');
  });

  it('bounds arrays and their elements', () => {
    expect(() => validation.assertArray(['a', 'b', 'c'], { field: 'options', max: 2 })).toThrow(/at most 2/);
    expect(() => validation.assertArray(['x'.repeat(11)], { field: 'options', elementMax: 10 })).toThrow(/10 characters/);
    expect(validation.assertArray(['a'], { field: 'options', min: 1, max: 2 })).toEqual(['a']);
  });

  it('has one cleanText definition, shared by the callables that use it', () => {
    const files = readdirSync(join(root, 'functions')).filter((f) => f.endsWith('.js'));
    const definers = files.filter((f) => read(`functions/${f}`).includes('function cleanText('));
    expect(definers).toEqual(['validation.js']);
    expect(read('functions/communities.js')).toContain("require('./validation')");
    expect(read('functions/collaboration.js')).toContain("require('./validation')");
  });
});

describe('App Check is enforceable on money and admin callables', () => {
  it('routes every monetization/admin callable through the shared options', () => {
    for (const file of ['functions/monetization.js', 'functions/admin.js']) {
      const src = read(file);
      expect(src).toContain("require('./callableOptions')");
      expect(src).toContain('onCall(callableOptions(), async (data, context)');
      // No raw `onCall(async …` left in either money/admin module.
      expect(src).not.toContain('https.onCall(async (data, context)');
    }
  });

  it('defaults enforcement OFF so an environment without a site key keeps working', () => {
    const src = read('functions/callableOptions.js');
    expect(src).toContain("process.env.ENFORCE_APP_CHECK === 'true'");
    expect(src).toContain('enforceAppCheck');
  });
});

describe('coin ledger reconciliation', () => {
  it('flags a wallet that disagrees with its newest ledger row', () => {
    const { checked, drifts } = compareLedgerToWallets(
      [
        { id: 't2', userId: 'u1', balanceAfter: 90 },
        { id: 't1', userId: 'u1', balanceAfter: 100 },
        { id: 't3', userId: 'u2', balanceAfter: 5 },
      ],
      new Map([['u1', { coins: 100 }], ['u2', { coins: 5 }]])
    );
    expect(checked).toBe(2);
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({ userId: 'u1', ledgerBalance: 90, walletBalance: 100, difference: 10 });
  });

  it('does not report drift for a wallet it could not read', () => {
    const { drifts } = compareLedgerToWallets(
      [{ id: 't', userId: 'missing', balanceAfter: 1 }],
      new Map()
    );
    expect(drifts).toEqual([]);
  });

  it('is registered as a scheduled job and never mutates balances', () => {
    expect(read('functions/index.js')).toContain("merge(require('./ledgerReconciliation.js'))");
    const src = read('functions/ledgerReconciliation.js');
    expect(src).toContain('platform_alerts');
    expect(src).toContain('coin_balance_drift');
    expect(src).not.toMatch(/\.update\(\s*\{[^}]*coins/);
  });
});

describe('feed author cap and i18n key integrity', () => {
  it('caps how many posts one author can take on a page', () => {
    const src = read('src/services/feedService.js');
    expect(src).toMatch(/MAX_SAME_AUTHOR_PER_PAGE:\s*2/);
    expect(src).toContain('authorCounts.get(post.authorId)');
    expect(src).toContain('authorCounts.set(post.authorId');
  });

  it('every literal t() key exists in en.json', () => {
    const en = JSON.parse(read('src/i18n/locales/en.json'));
    const hasKey = (key) => key.split('.').reduce(
      (cur, part) => (cur && typeof cur === 'object' && part in cur ? cur[part] : undefined),
      en
    ) !== undefined;
    const walk = (dir) => readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) return entry === '__tests__' ? [] : walk(full);
      return full.endsWith('.js') || full.endsWith('.jsx') ? [full] : [];
    });
    const missing = [];
    for (const file of walk(join(root, 'src'))) {
      const src = readFileSync(file, 'utf8');
      for (const match of src.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) {
        if (!hasKey(match[1])) missing.push(`${file.replace(root + '/', '')}: ${match[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
