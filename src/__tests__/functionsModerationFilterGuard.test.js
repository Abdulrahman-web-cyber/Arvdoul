/**
 * Server-side block/moderation filter guard.
 *
 * Several `functions/*.js` read paths served content from authors the viewer had
 * blocked, or who had blocked the viewer:
 *   - `functions/feed.js`'s three builders read only the outgoing block direction
 *     (`blocks.where('blockerId','==',uid)`), so a user who blocked the viewer
 *     still had their posts served into the viewer's feed (N227).
 *   - `functions/video.js#getVideoRecommendations` ("watch next") had **no** block
 *     filter at all, so blocked creators surfaced in the recommendation rail (N228).
 * A block is a mutual denial; every server content read must hide both the
 * viewer's blocks and the users who blocked the viewer.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const feed = fs.readFileSync(path.join(root, 'functions/feed.js'), 'utf8');
const video = fs.readFileSync(path.join(root, 'functions/video.js'), 'utf8');
const notifications = fs.readFileSync(path.join(root, 'functions/notifications.js'), 'utf8');
const graphHelpers = fs.readFileSync(path.join(root, 'functions/graphHelpers.js'), 'utf8');

describe('functions/feed.js block filter', () => {
  test('resolveHiddenAuthorIds delegates to the mutual block helper', () => {
    const helper = feed.slice(feed.indexOf('async function resolveHiddenAuthorIds'));
    const body = helper.slice(0, helper.indexOf('\n}\n'));
    expect(body).toContain('readMutualBlockIds(userId)');
  });

  test('the shared helper reads both block directions, paginated', () => {
    expect(graphHelpers).toContain("readAllEdgeIds('blocks', 'blockerId', 'blockedId'");
    expect(graphHelpers).toContain("readAllEdgeIds('blocks', 'blockedId', 'blockerId'");
    expect(graphHelpers).toContain('.limit(pageSize)');
    expect(graphHelpers).toContain('startAfter(cursor)');
  });
});

describe('functions/video.js recommendations block filter', () => {
  test('getVideoRecommendations reads both block directions', () => {
    const start = video.indexOf('exports.getVideoRecommendations');
    const body = video.slice(start, video.indexOf('//  14. watermarkVideo'));
    expect(body).toContain('readMutualBlockIds(uid)');
  });

  test('recommendations exclude hidden authors on both the same-creator and tag paths', () => {
    const start = video.indexOf('exports.getVideoRecommendations');
    const body = video.slice(start, video.indexOf('//  14. watermarkVideo'));
    // Same-creator path gates on the video owner; tag path gates per result.
    expect(body).toContain('!hiddenAuthors.has(video.userId)');
    expect(body).toContain('!hiddenAuthors.has(doc.data().userId)');
  });
});

describe('functions/notifications.js block filter', () => {
  test('sendNotification suppresses notifications across a block in either direction (N231)', () => {
    // A block must cut the harassment channel, not just the content feed: a
    // blocked user could still push in-app notifications + push messages.
    const start = notifications.indexOf('exports.sendNotification');
    const body = notifications.slice(start, notifications.indexOf('exports.markNotificationRead'));
    expect(body).toContain("db.collection('blocks').where('blockerId', '==', senderId).where('blockedId', '==', recipientId).limit(1).get()");
    expect(body).toContain("db.collection('blocks').where('blockerId', '==', recipientId).where('blockedId', '==', senderId).limit(1).get()");
    expect(body).toContain('if (!outgoingBlock.empty || !incomingBlock.empty)');
  });
});
