import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('messaging UX, unread sync, and offline queue invariants', () => {
  test('MessageInput handles touch enterKeyHint and IME composition cleanly alongside Shift+Enter', () => {
    const input = read('src/components/messaging/MessageInput.jsx');
    expect(input).toMatch(/enterKeyHint=\{isTouchDevice \? 'enter' : \(enterToSend \? 'send' : 'enter'\)\}/);
    expect(input).toMatch(/e\.nativeEvent\?\.isComposing \|\| e\.keyCode === 229/);
    expect(input).toMatch(/!e\.shiftKey/);
  });

  test('MessagingScreen prevents stuck unread on disableReadReceipts and tracks locally read watermarks', () => {
    const screen = read('src/screens/MessagingScreen.jsx');
    expect(screen).toMatch(/!c\.disableReadReceipts/);
    expect(screen).toMatch(/recentlyReadWatermarksRef/);
    expect(screen).toMatch(/reconcileTotalUnread/);
  });

  test('messagesService queues transient preflight errors, batches all conversations read, and reconciles unread totals', () => {
    const svc = read('src/services/messagesService.js');
    expect(svc).toMatch(/_scheduleRetrySync/);
    expect(svc).toMatch(/_isTransientNetworkError/);
    expect(svc).toMatch(/_queueOfflineMessage/);
    expect(svc).toMatch(/reconcileTotalUnread/);
    expect(svc).toMatch(/arvdoul:conversation_deleted/);
    const markAllStart = svc.indexOf('async markAllConversationsAsRead');
    const markAllBody = svc.slice(markAllStart, markAllStart + 2500);
    expect(markAllBody).not.toMatch(/\.slice\(0,\s*25\)/);
  });

  test('useNavBadges listens for conversation deletion events to keep bottom nav badge current', () => {
    const hook = read('src/hooks/useNavBadges.js');
    expect(hook).toMatch(/arvdoul:conversation_deleted/);
    expect(hook).toMatch(/arvdoul:conversation-deleted/);
  });
});

describe('push notification, Vibes visibility, feed ranking, likes, and missed call fixes', () => {
  test('service worker never sets literal null tag that overwrites notifications', () => {
    const sw = read('public/sw.js');
    expect(sw).not.toMatch(/tag:\s*data\.tag\s*\|\|\s*null/);
    expect(sw).toContain('data.tag\n    ? String(data.tag)');
    expect(sw).toMatch(/\.\.\.\(resolvedTag \? \{ tag: resolvedTag \} : \{\}\)/);
  });

  test('feedService For You and Discover use engagement ranking instead of collapsing to _score: 0', () => {
    const feed = read('src/services/feedService.js');
    expect(feed).toMatch(/baseScore <= 0 && \(source === 'for_you' \|\| source === 'discover'\)/);
    expect(feed).toMatch(/baseScore = this\._calculateFallbackScore\(p\);/);
  });

  test('storyService and StoriesScreen reliably surface own Vibes and immediate ?user= deep links', () => {
    const storySvc = read('src/services/storyService.js');
    const storiesScreen = read('src/screens/StoriesScreen.jsx');

    expect(storySvc).toMatch(/this\.getUserStories\(userId,\s*\{\s*viewerId:\s*userId,\s*limit:\s*20\s*\}\)/);
    expect(storySvc).toMatch(/publicFallbackQ/);
    expect(storiesScreen).toMatch(/const deepLinkKey = `\$\{deepLinkUserId\}:\$\{user\?\.uid \|\| 'anon'\}`/);
    expect(storiesScreen).not.toMatch(/if \(!initialFeedSettled \|\| storiesLoading\) return undefined;\s*\n\s*if \(resolvedDeepLinkUserRef\.current/);
  });

  test('firestoreService and profileStore prioritize sharded post.stats.likes over legacy post.likes', () => {
    const fsSvc = read('src/services/firestoreService.js');
    const profileStore = read('src/store/profileStore.js');

    const likesStart = fsSvc.indexOf('async getUserTotalPostLikes');
    const likesBody = fsSvc.slice(likesStart, likesStart + 6000);
    expect(likesBody).toMatch(/const statsLikes = Number\(post\?\.stats\?\.likes\);/);
    expect(likesBody).toMatch(/snap\.size >= effectiveLimit/);
    expect(likesBody).toMatch(/return null;/);
    expect(profileStore).toMatch(/const statsLikes = Number\(p\?\.stats\?\.likes\);/);
  });

  test('NotificationsScreen renders a direct Call back button for missed_call rows', () => {
    const notifScreen = read('src/screens/NotificationsScreen.jsx');
    expect(notifScreen).toMatch(/item\.type === 'missed_call' && item\.conversationId/);
    expect(notifScreen).toMatch(/Call back/);
  });
});
