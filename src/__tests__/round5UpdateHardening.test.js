import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const rules = read('firestore.rules');
const block = (start, end) => {
  const from = rules.indexOf(start);
  const to = rules.indexOf(end, from + start.length);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  return rules.slice(from, to);
};

describe('Round 5 — update paths are as bounded as create paths', () => {
  test('post update bounds arrays and nested media/link payloads', () => {
    const posts = block('match /posts/{postId} {', '// View analytics are server-authoritative');
    expect(posts).toContain('Update is a second write path');
    expect(posts).toContain("request.resource.data.get('media', []).size() <= 10");
    expect(posts).toContain("request.resource.data.get('taggedUsers', []).size() <= 20");
    expect(posts).toContain("request.resource.data.get('hashtags', []).size() <= 30");
    expect(posts).toContain("request.resource.data.video.get('duration', 0) <= 86400");
  });

  test('comment edit bounds content and pins parent/author keys', () => {
    const comments = block('match /comments/{commentId} {', '// ==================== SOCIAL GRAPH');
    expect(comments).toContain("request.resource.data.get('userId', '') == resource.data.get('userId', '')");
    expect(comments).toContain("request.resource.data.get('postId', null) == resource.data.get('postId', null)");
    expect(comments).toContain("request.resource.data.get('content', '').size() <= 1000");
  });

  test('Vibe comment update bounds content and pins the Vibe', () => {
    const stories = block('match /stories/{storyId} {', '// Coins gifts sent on a Vibe');
    expect(stories).toContain("request.resource.data.get('vibeId', null) == resource.data.get('vibeId', null)");
    expect(stories).toContain("request.resource.data.get('content', '').size() <= 1000");
    expect(stories).not.toContain('allow update, delete: if isSignedIn() && resource.data.userId == uid();');
  });

  test('story replies bound create/update text and pin both parties', () => {
    const replies = block('match /story_replies/{replyId} {', '// ==================== TRENDING (server-computed)');
    expect(replies).toContain("request.resource.data.get('text', '').size() <= 1000");
    expect(replies).toContain("request.resource.data.get('toUserId', null) == resource.data.get('toUserId', null)");
    expect(replies).toContain("request.resource.data.get('storyId', null) == resource.data.get('storyId', null)");
  });

  test('message create and edit bound content/text', () => {
    expect(rules).toContain("request.resource.data.get('content', '').size() <= 5000");
    expect(rules).toContain("request.resource.data.get('text', '').size() <= 5000");
  });

  test('conversation metadata and preview are bounded', () => {
    expect(rules).toContain("request.resource.data.get('name', '').size() <= 100");
    expect(rules).toContain("request.resource.data.get('description', '').size() <= 500");
    expect(rules).toContain("request.resource.data.lastMessage.get('text', '').size() <= 200");
  });

  test('event update bounds copy, media and ticket tiers', () => {
    const events = block('match /events/{eventId} {', '// ==================== COLLABORATION');
    expect(events).toContain("request.resource.data.get('title', '').size() <= 160");
    expect(events).toContain("request.resource.data.get('description', '').size() <= 5000");
    expect(events).toContain("request.resource.data.get('media', []).size() <= 10");
    expect(events).toContain("request.resource.data.get('tickets', []).size() <= 20");
  });

  test('community subcollection edits pin the author and bound content', () => {
    const communities = block('match /communities/{communityId} {', '// ==================== EVENTS');
    expect(communities).toContain("request.resource.data.get('authorId', null) == resource.data.get('authorId', null)");
    expect(communities).toContain("request.resource.data.get('createdAt', null) == resource.data.get('createdAt', null)");
    expect(communities).toContain("request.resource.data.get('content', '').size() <= 1000");
  });

  test('live stream update bounds presentation fields', () => {
    const live = block('match /live_streams/{streamId} {', 'match /live_viewers/{viewerId}');
    expect(live).toContain("request.resource.data.get('title', '').size() <= 160");
    expect(live).toContain("request.resource.data.get('description', '').size() <= 2000");
    expect(live).toContain("request.resource.data.get('pinnedComment', '').size() <= 500");
  });

  test('sound update keeps the creator and a safe https URL', () => {
    const sounds = block('match /sounds/{soundId} {', 'match /marketplace_items/{itemId}');
    expect(sounds).toContain("request.resource.data.get('creatorId', null) == resource.data.get('creatorId', null)");
    expect(sounds).toContain("request.resource.data.get('audioUrl', '').matches('^https://.*')");
    expect(sounds).toContain("request.resource.data.get('title', '').size() <= 120");
  });

  test('marketplace update pins the seller and bounds price/copy', () => {
    const market = block('match /marketplace_items/{itemId} {', 'match /marketplace_orders/{orderId}');
    expect(market).toContain("request.resource.data.get('creatorId', '') == resource.data.get('creatorId', '')");
    expect(market).toContain("request.resource.data.get('priceCoins', 0) <= 1000000");
    expect(market).toContain("request.resource.data.get('description', '').size() <= 5000");
  });

  test('poll update keeps question and options bounded', () => {
    const polls = block('match /polls/{pollId} {', 'match /ai_creations/{creationId}');
    expect(polls).toContain("request.resource.data.get('question', '').size() <= 300");
    expect(polls).toContain("request.resource.data.get('options', []).size() <= 10");
  });

  test('draft create/update bounds the serialized payload', () => {
    const drafts = block('match /drafts/{draftId} {', '// ==================== VIDEOS');
    expect(drafts.match(/request.resource.data.get\('content', ''\).size\(\) <= 10000/g)).toHaveLength(2);
    expect(drafts.match(/request.resource.data.data.get\('mediaItems', \[\]\).size\(\) <= 10/g)).toHaveLength(2);
  });

  test('event feedback pins the event and bounds rating/comment', () => {
    const feedback = block('match /event_feedback/{feedbackId} {', '// ==================== GIFTS');
    expect(feedback).toContain("request.resource.data.get('eventId', null) == resource.data.get('eventId', null)");
    expect(feedback).toContain("request.resource.data.get('rating', 0) <= 5");
    expect(feedback).toContain("request.resource.data.get('comment', '').size() <= 1000");
  });

  test('user feedback pins the target and bounds text', () => {
    const feedback = block('match /user_feedback/{feedbackId} {', '// ==================== VIEW EVENTS');
    expect(feedback).toContain("request.resource.data.get('postId', null) == resource.data.get('postId', null)");
    expect(feedback).toContain("request.resource.data.get('details', '').size() <= 2000");
    expect(feedback).toContain("request.resource.data.get('topics', []).size() <= 20");
    expect(feedback).toContain("request.resource.data.get('authorId', '').size() <= 200");
  });

  test('AI creation update pins the owner and bounds prompt/result', () => {
    const ai = block('match /ai_creations/{creationId} {', 'match /badges/{badgeId}');
    expect(ai).toContain("request.resource.data.get('userId', '') == resource.data.get('userId', '')");
    expect(ai).toContain("request.resource.data.get('prompt', '').size() <= 5000");
    expect(ai).toContain("request.resource.data.get('result', '').size() <= 20000");
  });

  test('incident update pins the reporter and bounds narrative', () => {
    const incidents = block('match /incidents/{incidentId} {', '// ==================== LIVE TIPS');
    expect(incidents).toContain("request.resource.data.get('reporterId', null) == resource.data.get('reporterId', null)");
    expect(incidents).toContain("request.resource.data.get('description', '').size() <= 5000");
  });

  test('creator application update bounds bio/tagline/website/links', () => {
    const creators = block('match /creator_profiles/{userId} {', '// ==================== REPUTATION');
    expect(creators).toContain("request.resource.data.get('bio', '').size() <= 2000");
    expect(creators).toContain("request.resource.data.get('tagline', '').size() <= 200");
    expect(creators).toContain("request.resource.data.get('links', []).size() <= 10");
  });

  test('every report create shares reason/details/description bounds', () => {
    const shape = block('function reportCreateShape(reporterField)', '// A post poll is created by the client');
    expect(shape).toContain("request.resource.data.get('reason', '').size() <= 200");
    expect(shape).toContain("request.resource.data.get('details', '').size() <= 2000");
    expect(shape).toContain("request.resource.data.get('description', '').size() <= 2000");
  });

  test('client services do not rely on rules to reject oversized edits', () => {
    const firestore = read('src/services/firestoreService.js');
    const comments = read('src/services/commentService.js');
    expect(firestore).toContain('cleanUpdates.content = cleanUpdates.content.slice(0, 2200)');
    expect(firestore).toContain("cleanUpdates.media = cleanUpdates.media");
    expect(firestore).toContain("const safeRemote = (value) =>");
    expect(comments).toContain("const EDITABLE_FIELDS = new Set(['content', 'isEdited', 'mentions', 'hashtags', 'links'])");
    expect(comments).toContain('cleanUpdates.content = cleanUpdates.content.slice(0, COMMENTS_CONFIG.MAX_COMMENT_LENGTH)');
  });
});
