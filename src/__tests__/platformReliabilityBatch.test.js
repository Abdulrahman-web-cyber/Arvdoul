/**
 * Platform reliability batch: Search / Home + Sparks / Create Vibes.
 *
 * Pins the writer/reader contracts fixed in this batch so a future change
 * cannot silently reintroduce the same empty-surface failures.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('Sparks feed reads every published video', () => {
  const videoService = read('src/services/videoService.js');

  test('does not order the feed on a field some video writers never stamp', () => {
    expect(videoService).not.toMatch(/orderBy\('rankingScore'/);
    expect(videoService).toMatch(/orderBy\('createdAt', 'desc'\)/);
  });

  test('still ranks an unscored video as 0, not a fabricated mid score', () => {
    expect(videoService).toMatch(/Number\(item\.rankingScore \?\? 0\)/);
    expect(videoService).not.toMatch(/rankingScore \|\| 0\.5/);
  });
});

describe('Home feed does not fabricate a personalization score', () => {
  const feedService = read('src/services/feedService.js');

  test('an unscored post keeps its real 0', () => {
    expect(feedService).toMatch(/personalizationScore \?\? 0/);
    expect(feedService).not.toMatch(/personalizationScore \|\| 0\.5/);
  });
});

describe('Vibes discovery has a public fallback', () => {
  const storyService = read('src/services/storyService.js');
  const indexes = JSON.parse(read('firestore.indexes.json'));

  test('the fallback is bounded to public stories and filters expiry in memory', () => {
    expect(storyService).toContain('_fetchPublicVibesFallback');
    expect(storyService).toMatch(/visibility', '==', STORY_CONFIG\.VISIBILITY\.PUBLIC/);
    expect(storyService).toMatch(/isDeleted', '==', false/);
    // A range on `expiresAt` would force the first orderBy onto that field and
    // exclude legacy Vibes without it, silently emptying discovery.
    expect(storyService).not.toMatch(/expiresAt', '>', new Date\(\)/);
    expect(storyService).toMatch(/orderBy\('createdAt', 'desc'\)/);
    expect(storyService).toMatch(/_isStoryExpired\(story\)/);
  });

  test('the fallback query is backed by a composite index', () => {
    const hasIndex = (indexes.indexes || []).some((index) => {
      if (index.collectionGroup !== 'stories') return false;
      const fields = (index.fields || []).map((field) => field.fieldPath);
      return ['visibility', 'isDeleted', 'createdAt'].every((field) => fields.includes(field));
    });
    expect(hasIndex).toBe(true);
  });
});

describe('Create Vibe publish is single-flight', () => {
  const createStory = read('src/screens/CreateStory.jsx');

  test('a double tap cannot start two uploads', () => {
    expect(createStory).toContain('publishLockRef');
    expect(createStory).toMatch(/if \(publishLockRef\.current/);
    expect(createStory).toMatch(/publishLockRef\.current = false/);
  });
});

describe('PostCard author navigation uses the real author identity', () => {
  const postCard = read('src/screens/PostCard.jsx');

  test('falls back to userId and stops the card click handler', () => {
    expect(postCard).toMatch(/post\.authorId \|\| post\.userId/);
    expect(postCard).toContain('handleAuthorClick');
    expect(postCard).toMatch(/event\?\.stopPropagation\?\.\(\)/);
  });
});

describe('Search tabs match the categories the service can answer', () => {
  const results = read('src/components/search/SearchResults.jsx');

  test('audio and place results are reachable from the result tabs', () => {
    expect(results).toMatch(/id: 'audio'/);
    expect(results).toMatch(/id: 'places'/);
  });
});

describe('Event editing keeps the local calendar date', () => {
  const createEvent = read('src/screens/Event/CreateEventScreen.jsx');

  test('date prefill uses local date fields, matching the local time input', () => {
    expect(createEvent).toMatch(/d\.getFullYear\(\)/);
    expect(createEvent).toMatch(/d\.getMonth\(\) \+ 1/);
    expect(createEvent).not.toMatch(/d\.toISOString\(\)\.slice\(0, 10\)/);
  });
});

describe('Notification sounds are a real cue', () => {
  const sound = read('src/hooks/useSound.js');
  const notifications = read('src/services/notificationsService.js');

  test('the hook defines a notification tone and honours soundFx', () => {
    expect(sound).toContain('notification:');
    expect(sound).toMatch(/if \(!soundFxEnabled\) return/);
    expect(sound).toContain('playUiSound');
  });

  test('the notification service plays it on delivery, not on first snapshot', () => {
    expect(notifications).toContain("playUiSound('notification')");
    expect(notifications).toMatch(/!isFirstSnapshot && visibleAdded\.some/);
  });
});

describe('Conversation unread marking is a real state change', () => {
  const messaging = read('src/services/messagesService.js');
  const screen = read('src/screens/MessagingScreen.jsx');

  test('the service exposes an owner-scoped markConversationAsUnread', () => {
    expect(messaging).toMatch(/async markConversationAsUnread\(/);
    expect(messaging).toMatch(/lastRead/);
  });

  test('the inbox offers a per-conversation unread action', () => {
    expect(screen).toContain('handleMarkSingleUnread');
    expect(screen).toMatch(/markConversationAsUnread/);
  });
});

describe('Saved videos resolve the canonical document id', () => {
  const video = read('src/services/videoService.js');

  test('save/unsave clean the legacy id and honour canonicalPostId', () => {
    expect(video).toMatch(/canonicalPostId/);
    expect(video).toMatch(/canonicalId !== videoId/);
  });

  test('isSaved checks every id a saved row can carry', () => {
    expect(video).toMatch(/savedIds\.has\(v\.id\) \|\| savedIds\.has\(v\.canonicalPostId\) \|\| savedIds\.has\(v\.postId\)/);
  });
});

describe('Saved posts are hydrated in bounded batches', () => {
  const firestore = read('src/services/firestoreService.js');

  test('getSavedPosts uses documentId in-query batches instead of per-item reads', () => {
    expect(firestore).toMatch(/async getSavedPosts\(/);
    expect(firestore).toMatch(/documentId\(\)/);
    expect(firestore).toMatch(/where\(documentId\(\)/);
  });

  test('saved and liked rows are revalidated against the live post, not trusted as a snapshot', () => {
    expect(firestore).toMatch(/async _revalidateViewerListPosts\(/);
    expect(firestore).toMatch(/_canViewerReadPost\(merged, viewerId(?:, edges\.get\([^)]*\))?\)/);
    expect(firestore).toMatch(/getSavedPosts[\s\S]*?_revalidateViewerListPosts\(result\.posts/);
    expect(firestore).toMatch(/getLikedPosts[\s\S]*?_revalidateViewerListPosts\(result\.posts/);
  });
});

describe('Notification taps carry a destination', () => {
  const screen = read('src/screens/NotificationsScreen.jsx');

  test('incoming calls open the call screen and metadata ids are forwarded', () => {
    expect(screen).toMatch(/incoming_call/);
    expect(screen).toContain('callId');
    expect(screen).toContain('conversationId');
    expect(screen).toContain('actionUrl');
  });
});

describe('Server progression triggers share the client idempotency key', () => {
  const triggers = read('functions/progressionTriggers.js');
  const userService = read('src/services/userService.js');

  test('follow XP uses the follower id on both paths so it cannot double-pay', () => {
    expect(triggers).toMatch(/awardXpSafe\(following, 'follow_received', \{ source: follower \}\)/);
    expect(userService).toMatch(/action: 'follow_received', source: followerId/);
  });

  test('post, comment and story triggers key on the persisted document id', () => {
    expect(triggers).toMatch(/'post_created', \{ source: change\.after\.id \}/);
    expect(triggers).toMatch(/'comment_created', \{ source: snap\.id \}/);
    expect(triggers).toMatch(/'story_created', \{ source: change\.after\.id \}/);
  });
});
