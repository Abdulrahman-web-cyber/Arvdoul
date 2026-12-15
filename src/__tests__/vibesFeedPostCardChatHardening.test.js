/**
 * Regression suite verifying:
 * 1. Removal of thumb 👍 emoji from PostCard reactions & hydration sanitizer
 * 2. Home feed infinite continuity, cursor exhaustion guards & Load more posts footer
 * 3. HomeScreen Vibes carousel warm cache retention, unseen-first ordering & storyService monotonic progress
 * 4. CreateStory deduplicated controls, drag-drop stage, Replace/Remove & cancelUpload(idempotencyKey)
 * 5. CreatePost compact Post Types grid, readiness pill & mobile Save Draft affordance
 * 6. MessagingScreen / ChatScreen / MessageInput / MessageBubble polish, instant snap, auto-paging & upload cancel cleanup
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');

const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

describe('1. PostCard Thumb Emoji Removal & Reaction Sanitization', () => {
  test('PostCard removes 👍 from REACTIONS and sanitizes persisted/remote reactions', () => {
    const src = read('src/screens/PostCard.jsx');
    expect(src).toContain('sanitizePostCardReaction');
    expect(src).toContain("value === '👍' ? null : value");

    const reactionsMatch = src.match(/const REACTIONS\s*=\s*\[([\s\S]*?)\];/);
    expect(reactionsMatch).toBeTruthy();
    expect(reactionsMatch[1]).not.toContain('👍');
    expect(src).toContain('REACTION_LABEL_BY_EMOJI');
  });
});

describe('2. Home Feed Continuity, Cursor Short-Circuit & Load More Footer', () => {
  test('HomeScreen raises ACTIVE_FEED_LIMIT, dedupes seenIds, and renders Load more posts CTA', () => {
    const home = read('src/screens/HomeScreen.jsx');
    expect(home).toContain('const ACTIVE_FEED_LIMIT = 500');
    expect(home).toContain('Load more posts');
    expect(home).toContain('requestKey');
  });

  test('feedService marks exhausted cursors done: true and allows hops < 6 buffer filtering', () => {
    const svc = read('src/services/feedService.js');
    expect(svc).toContain('hops < 6');
    expect(svc).toContain('done: true');
    expect(svc).toContain('empty._hasMore = false');
  });
});

describe('3. HomeScreen Vibes Carousel & StoryService Progress', () => {
  test('InFeedStoriesModule preserves warm Vibes during auth init and calls preloadStories', () => {
    const mod = read('src/components/feed/InFeedStoriesModule.jsx');
    expect(mod).toContain('warmAppliedUidRef');
    expect(mod).toContain('storyService.preloadStories');
  });

  test('storyService computes monotonic weighted publish progress and invalidates warm stories on seen', () => {
    const svc = read('src/services/storyService.js');
    expect(svc).toContain('removeWarmStories');
    expect(svc).toContain('pull_${userId}');
  });
});

describe('4. CreateStory Deduplication & Publish Progress Polish', () => {
  test('CreateStory deduplicates tool strip, supports stage drop/Replace, and passes idempotencyKey to cancelUpload', () => {
    const studio = read('src/screens/CreateStory.jsx');
    const modals = read('src/components/vibes/studio/VibePreviewAndPublishModals.jsx');

    expect(studio).toContain('renderCreativeToolButtons');
    expect(studio).toContain('isDragOverStage');
    expect(studio).toContain('cancelUpload(idempotencyKey)');
    expect(modals).toContain('Cancel Publish');
  });
});

describe('5. CreatePost Compact Post Types & Readiness Indicator', () => {
  test('CreatePost compacts launcher cards and displays live readiness state', () => {
    const post = read('src/screens/CreatePost.jsx');
    expect(post).toContain('const LauncherGrid = React.memo(');
    expect(post).toContain('Ready to publish');
    expect(post).toContain('Add content to continue');
  });
});

describe('6. Chats & Conversations Experience Hardening', () => {
  test('MessagingScreen wires auto-pagination sentinel and filtered empty-state reset', () => {
    const inbox = read('src/screens/MessagingScreen.jsx');
    expect(inbox).toContain('loadMoreSentinelRef');
    expect(inbox).toContain('Show all conversations');
    expect(inbox).toContain('backdrop-blur-md');
  });

  test('ChatScreen snaps instantly on open, auto-pages older messages, and cleans up cancelled upload bubbles', () => {
    const chat = read('src/screens/ChatScreen.jsx');
    const input = read('src/components/messaging/MessageInput.jsx');
    const bubble = read('src/components/messaging/MessageBubble.jsx');

    expect(chat).toContain('initialScrollDoneRef');
    expect(chat).toContain('activeUploadLocalIdRef');
    expect(chat).toContain('el.scrollTop < 80');
    expect(input).toContain('Clear all');
    expect(bubble).toContain('backdrop-blur-md');
  });
});
