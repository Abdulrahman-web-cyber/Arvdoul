/**
 * src/__tests__/runtimeFixesEndToEnd.test.js
 *
 * End-to-end verification tests for runtime reliability fixes across:
 *   - Notifications (server allowlist, sender avatar/username metadata, COLLECTION indexes,
 *     reply routing vs story_reply, follow_request search/render/actions, unread refresh)
 *   - Posts Q&A answer_votes voter read rule
 *   - Stories / Vibes owner get rule, cross-user feed query, and close_circle check
 *   - Messages & Vibe reply/share hiddenFor DM revival
 *   - Comments targetType persistence & deleteComment options forwarding
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Notifications completeness & routing', () => {
  const fnNotifications = read('functions/notifications.js');
  const fnWriter = read('functions/notificationWriter.js');
  const notifScreen = read('src/screens/NotificationsScreen.jsx');
  const indexes = JSON.parse(read('firestore.indexes.json'));
  const rules = read('firestore.rules');

  test('sendNotification allows all client social notification types', () => {
    for (const type of [
      'share',
      'repost',
      'quote',
      'message_request',
      'vibe_reaction',
      'vibe_reply',
      'vibe_share',
      'story_reply',
    ]) {
      expect(fnNotifications).toContain(`'${type}'`);
    }
    // These are server-produced: a client must not be able to mint an event,
    // poll-ending or milestone notice into another inbox (allowlist guard).
    expect(fnNotifications).not.toContain("'event_invite'");
    expect(fnNotifications).not.toContain("'event_rsvp'");
    expect(fnNotifications).not.toContain("'poll_ending'");
    expect(fnNotifications).not.toContain("'vibe_milestone'");
    // Call notifications are server-produced from the call document. Allowing a
    // client to mint `voice_call`/`video_call` let any account forge a call
    // record into another inbox.
    expect(fnNotifications).not.toContain("'voice_call'");
    expect(fnNotifications).not.toContain("'video_call'");
    expect(fnNotifications).not.toContain("'incoming_call'");
    expect(fnNotifications).not.toContain("'missed_call'");
  });

  test('sendNotification passes and writeNotification persists senderAvatar, senderUsername, and senderVerified', () => {
    expect(fnNotifications).toContain('senderUsername,');
    expect(fnNotifications).toContain('senderAvatar,');
    expect(fnNotifications).toContain('senderVerified,');
    expect(fnWriter).toContain('senderUsername: notificationDoc.senderUsername || null');
    expect(fnWriter).toContain('senderAvatar: notificationDoc.senderAvatar || null');
    expect(fnWriter).toContain('senderVerified: Boolean(notificationDoc.senderVerified)');
  });

  test('firestore.indexes.json provides COLLECTION-scoped indexes for notifications alongside COLLECTION_GROUP', () => {
    const notifCollectionIndexes = indexes.indexes.filter(
      (idx) => idx.collectionGroup === 'notifications' && idx.queryScope === 'COLLECTION'
    );
    expect(notifCollectionIndexes.length).toBeGreaterThanOrEqual(3);
    const hasSenderCreated = notifCollectionIndexes.some(
      (idx) => idx.fields.map((f) => f.fieldPath).join(',') === 'senderId,createdAt'
    );
    const hasRecipientCreated = notifCollectionIndexes.some(
      (idx) => idx.fields.map((f) => f.fieldPath).join(',') === 'recipientId,createdAt'
    );
    const hasRecipientReadCreated = notifCollectionIndexes.some(
      (idx) => idx.fields.map((f) => f.fieldPath).join(',') === 'recipientId,read,createdAt'
    );
    expect(hasSenderCreated).toBe(true);
    expect(hasRecipientCreated).toBe(true);
    expect(hasRecipientReadCreated).toBe(true);
  });

  test('firestore.rules explicitly blocks direct client notification creation under users/{userId}/notifications', () => {
    expect(rules).toMatch(/match \/users\/\{userId\}\/notifications\/\{notificationId\}[\s\S]*?allow create: if false;/);
  });

  test('NotificationsScreen keeps comment replies distinct from story_reply and syncs unread & follow requests', () => {
    expect(notifScreen).not.toMatch(/reply:\s*'story_reply'/);
    expect(notifScreen).toMatch(/isStoryOrConversationReply/);
    expect(notifScreen).toContain("window.addEventListener('arvdoul:notification-deleted', refresh)");
    expect(notifScreen).toContain("window.addEventListener('arvdoul:notification-incoming', refresh)");
    expect(notifScreen).toContain('req.peerProfile || req.fromUser || req.sender');
    expect(notifScreen).toContain('handleFollowRequestFromAlert');
  });
});

describe('Posts Q&A answer_votes & Stories rules/queries', () => {
  const rules = read('firestore.rules');
  const storyService = read('src/services/storyService.js');
  const storiesScreen = read('src/screens/StoriesScreen.jsx');

  test('firestore.rules permits voters to read their own answer_votes while keeping client writes blocked', () => {
    expect(rules).toMatch(/subcollection != 'answer_votes' \|\|[\s\S]*?resource\.data\.userId == uid\(\)/);
    expect(rules).toMatch(/allow write: if isSignedIn\(\) &&[\s\S]*?subcollection != 'answer_votes'/);
  });

  test('firestore.rules lets story owner and admins get expired/deleted stories, and lists only own or public-active', () => {
    expect(rules).toMatch(/allow get: if isSignedIn\(\) && \(\s*resource\.data\.userId == uid\(\) \|\|\s*isAdmin\(\)/);
    // N644/N989: the discovery strip must be able to list public vibes, but a
    // list must prove the same active / visibility / author-privacy / block
    // conditions as a point read so an expired or rejected story is not
    // enumerable.
    expect(rules).toMatch(/allow list: if isSignedIn\(\) && \([\s\S]*?resource\.data\.userId == uid\(\) \|\|[\s\S]*?vibeIsActive\(resource\.data\) &&[\s\S]*?vibeVisibleToViewer\(resource\.data, uid\(\)\) &&[\s\S]*?vibeNotBlocked\(resource\.data, uid\(\)\)/);
  });

  test('storyService resolves cross-user getUserStories via viewer feed and supports isInCloseCircle', () => {
    expect(storyService).toMatch(/async isInCloseCircle\(ownerId, memberId\)/);
    expect(storyService).toMatch(/if \(viewerUid && viewerUid !== userId\)[\s\S]*?collection\(this\.firestore, 'users', viewerUid, 'feeds'\)[\s\S]*?where\('ownerId', '==', userId\)/);
    expect(storiesScreen).toContain('storySvc?.isInCloseCircle');
    expect(storiesScreen).toMatch(/if \(p === 'close_circle'\)\s*\{\s*return Boolean\(inCloseCircle\);/);
  });
});

describe('Messaging hiddenFor revival & commentService targetType/delete forwarding', () => {
  const messagesService = read('src/services/messagesService.js');
  const fnStories = read('functions/stories.js');
  const commentService = read('src/services/commentService.js');

  test('createConversation, startDirectConversation, and replyToVibe/shareVibe clear hiddenFor when reviving DMs', () => {
    expect(messagesService).toMatch(/isHidden = Array\.isArray\(existingData\.hiddenFor\) && existingData\.hiddenFor\.includes\(currentUser\.uid\)[\s\S]*?unhideConversation/);
    expect(messagesService).toMatch(/isHidden = Array\.isArray\(hiddenFor\) && hiddenFor\.includes\(senderId\)[\s\S]*?unhideConversation\(directId, senderId\)/);
    expect(fnStories).toContain('hiddenFor: FieldValue.arrayRemove(uid, story.userId)');
    expect(fnStories).toContain('hiddenFor: FieldValue.arrayRemove(...unhideTargets)');
  });

  test('commentService stores targetType/targetId and forwards options in deleteComment facade', () => {
    expect(commentService).toContain("targetType: options.targetType || 'post'");
    expect(commentService).toContain('targetId: postId');
    expect(commentService).toContain(
      'deleteComment: (commentId, userId, isAdmin, options) =>\n    getCommentService().deleteComment(commentId, userId, isAdmin, options)'
    );
  });
});

describe('Events RSVP Interested, Poll user isolation, Q&A, and Tags/Mentions integration', () => {
  test('Events RSVP supports server-persisted Interested status without PostCard localStorage fallback', () => {
    const fnEvents = read('functions/events.js');
    const eventService = read('src/services/eventService.js');
    const postCard = read('src/screens/PostCard.jsx');
    const eventDetail = read('src/screens/Event/EventDetailScreen.jsx');
    const reducer = read('src/screens/CreatePost/createPostReducer.js');

    expect(fnEvents).toContain("'interested'");
    expect(fnEvents).toContain('interestedCount');
    expect(eventService).toContain("status = 'going'");
    expect(postCard).not.toContain('arvdoul_event_interest_');
    expect(postCard).toContain("regStatus === 'interested'");
    expect(eventDetail).toContain('handleToggleInterested');
    expect(reducer).toContain('draft.typeData.event.rsvpEnabled = true');
  });

  test('PollService isolates vote history per userId and reconciles already-exists via GET_MY_POLL_VOTES', () => {
    const pollSvc = read('src/services/pollService.js');
    expect(pollSvc).toContain('this.votedByUser = new Map()');
    expect(pollSvc).toContain('arvdoul_polls_voted_history_${userId ||');
    expect(pollSvc).toContain('FUNCTIONS.GET_MY_POLL_VOTES');
  });

  test('QuestionCard handles mark-best feedback safely and CreatePost/Story/Vibes wire mentions end-to-end', () => {
    const qCard = read('src/screens/PostCard/QuestionCard.jsx');
    const createVideo = read('src/screens/CreatePost/CreateVideo.jsx');
    const createImage = read('src/screens/CreatePost/CreateImage.jsx');
    const storyService = read('src/services/storyService.js');
    const fnStories = read('functions/stories.js');
    const vibeRenderer = read('src/components/vibes/VibeRenderer.jsx');

    expect(qCard).toContain('handleMarkBest');
    expect(qCard).toContain('RichText');
    expect(createVideo).toContain('UserMention');
    expect(createVideo).toContain('HashtagMention');
    expect(createImage).toContain('mentionMatches');
    expect(storyService).toContain('resolveHandlesToUsers');
    expect(fnStories).toContain('explicitMentions');
    expect(vibeRenderer).toContain('<RichText');
  });
});
