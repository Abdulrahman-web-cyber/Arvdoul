/**
 * Regression guards for the 50-bug hardening round (2026-12-28).
 *
 * These are static where the defect was a failure-honesty or wiring contract:
 * a failed read rendered as an empty result, a realtime listener dropped an
 * update without telling the consumer, or a client wrote a state transition the
 * server rules reject. Behaviour that can be exercised without a live backend is
 * asserted directly.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function methodBlock(source, signature) {
  const start = source.indexOf(signature);
  if (start === -1) return '';
  const end = source.indexOf('\n  async ', start + signature.length);
  const fallback = source.indexOf('\n  [a-zA-Z_$]', start + signature.length);
  const stop = end === -1 ? fallback : end;
  return source.slice(start, stop === -1 ? source.length : stop);
}

describe('analytics read failures are not empty answers', () => {
  const svc = read('src/services/analyticsService.js');

  test.each([
    ['Get follower growth failed', 'getFollowerGrowth'],
    ['Get engagement trends failed', 'getEngagementTrends'],
    ['Get coin earning history page failed', 'getCoinEarningHistoryPage'],
    ['Get coin spending history failed', 'getCoinSpendingHistory'],
    ['Get coin spending history page failed', 'getCoinSpendingHistoryPage'],
    ['Get audience demographics failed', 'getAudienceDemographics'],
  ])('%s rethrows', (message, method) => {
    const block = methodBlock(svc, `  async ${method}(`);
    expect(block).toContain(message);
    expect(block).toContain('throw error;');
    const catchTail = block.slice(block.indexOf(message));
    expect(catchTail).not.toMatch(/return \[\]|return \{ items: \[\]|return \{\s*ageGroups: \{\}/);
  });
});

describe('event service validates what it persists', () => {
  const svc = read('src/services/eventService.js');

  test('createEvent validates title, start date and capacity', () => {
    const block = methodBlock(svc, '  async createEvent(');
    expect(block).toContain("An event needs a title of 1-160 characters.");
    expect(block).toContain('data?.startDate?.toMillis?.()');
    expect(block).toContain('Event capacity must be zero or a positive number.');
    expect(block).toContain('data.tickets.tiers.slice(0, 10)');
    expect(block).toContain('data.media.slice(0, 10)');
    expect(block).toContain('data.schedule.slice(0, 30)');
  });

  test('updateEvent rejects invalid status and start date', () => {
    const block = methodBlock(svc, '  async updateEvent(');
    expect(block).toContain("const validStatuses = new Set(['draft', 'published', 'open', 'live', 'ended', 'archived', 'cancelled']);");
    expect(block).toContain("throw new Error('Invalid event status');");
    expect(block).toContain("throw new Error('An event needs a valid start date.');");
  });

  test('publishEvent requires a valid start date', () => {
    const block = methodBlock(svc, '  async publishEvent(');
    expect(block).toContain("Set a valid start date before publishing this event.");
  });

  test('getMyEventTicket rethrows a failed read', () => {
    const block = methodBlock(svc, '  async getMyEventTicket(');
    expect(block).toContain('[Event] ticket read failed');
    expect(block).toContain('throw err;');
    expect(block).not.toMatch(/catch \{\s*return null;/);
  });

  test('getEventStats treats absent capacity as unknown', () => {
    const block = methodBlock(svc, '  async getEventStats(');
    expect(block).toContain("const capacity = event.capacity == null || event.capacity === '' ? null : Number(event.capacity);");
    expect(block).toContain('capacity: Number.isFinite(capacity) ? capacity : null');
    expect(block).not.toContain('event.capacity > 0 &&');
  });

  test('getEventAttendees does not coerce a real total to the page length', () => {
    const block = methodBlock(svc, '  async getEventAttendees(');
    expect(block).toContain('Number.isFinite(reportedTotal) ? Math.max(0, reportedTotal) : attendees.length');
  });
});

describe('community channel writes and reads are bounded and honest', () => {
  const svc = read('src/services/communityService.js');

  test('createCommunityChannel throws when the server returns no channel', () => {
    const block = methodBlock(svc, '  async createCommunityChannel(');
    expect(block).toContain("throw new Error('The channel was not created.')");
  });

  test('sendChannelMessage throws when the server returns no message', () => {
    const block = methodBlock(svc, '  async sendChannelMessage(');
    expect(block).toContain("throw new Error('Message was not sent.')");
  });

  test('channel history, subscription and join-request pages are clamped', () => {
    expect(svc).toContain('Math.min(100, Math.max(1, Number(options.limit) || 40))');
    expect(svc).toContain('Math.min(100, Math.max(1, Number(pageSize) || 40))');
    expect(svc).toContain('Math.min(200, Math.max(1, Number(pageSize) || 100))');
  });

  test('search and recommendation limits are clamped', () => {
    expect(svc).toContain('limitNum = Math.min(50, Math.max(1, Number(limitNum) || 10));');
    expect(svc).toContain('limitNum = Math.min(50, Math.max(1, Number(limitNum) || 5));');
  });

  test('channel subscription reports a hidden-author lookup failure', () => {
    const block = methodBlock(svc, '  async subscribeToChannelMessages(');
    expect(block).toContain('onError?.(error);');
  });
});

describe('notification counters fail honestly', () => {
  const svc = read('src/services/notificationsService.js');

  test('the shard fallback propagates an unread read failure', () => {
    const block = methodBlock(svc, '  async _readNotificationStatsFromShards(');
    expect(block).not.toContain('.catch(() => 0)');
    expect(block).toContain('await this._getTotalUnreadCount(userId, options);');
  });

  test('all unread shards failing is an error, not zero', () => {
    expect(svc).toContain('failedShards += 1');
    expect(svc).toContain("throw new Error('Notification unread total is unavailable')");
  });

  test('mark-read fallback does not assume a failed pre-read was unread', () => {
    const block = methodBlock(svc, '  async _fallbackMarkNotificationAsRead(');
    expect(block).toContain('let wasUnread = null;');
    expect(block).toContain('if (wasUnread === true)');
  });
});

describe('call signaling transitions and cleanup are valid', () => {
  const svc = read('src/services/callService.js');

  test('endCall picks cancelled/rejected for a ringing call', () => {
    const block = methodBlock(svc, '  async endCall(');
    expect(block).toContain("new Set(['accepted', 'connecting', 'connected', 'active', 'reconnecting'])");
    expect(block).toContain('CALL_STATUS.CANCELLED : CALL_STATUS.REJECTED');
  });

  test('clearIceCandidates pages every candidate', () => {
    const block = methodBlock(svc, '  async clearIceCandidates(');
    expect(block).toContain('for (let page = 0; page < 20; page += 1)');
    expect(block).toContain('if (snap.size < 200) return;');
  });

  test('subscribeToIce bounds the listener query', () => {
    const block = methodBlock(svc, '  async subscribeToIce(');
    expect(block).toContain("query(collection(db, 'calls', callId, 'ice'), limit(200))");
  });
});

describe('offline like state is patched and guarded', () => {
  const svc = read('src/services/firestoreService.js');

  test('offline like/unlike patch viewer state and count', () => {
    const like = methodBlock(svc, '  async likePost(');
    const unlike = methodBlock(svc, '  async unlikePost(');
    expect(like).toContain("this._patchViewerState(postId, userId, { liked: true });");
    expect(like).toContain("this._patchCachedPostStat(postId, 'likes', 1");
    expect(unlike).toContain("this._patchViewerState(postId, userId, { liked: false });");
    expect(unlike).toContain("this._patchCachedPostStat(postId, 'likes', -1");
  });

  test('navigator.onLine is accessed defensively', () => {
    expect(svc).toContain("(typeof navigator !== 'undefined' && navigator.onLine === false)");
    expect(svc).not.toContain('|| !navigator.onLine;');
  });
});

describe('quiz answers are not leaked before answering', () => {
  const svc = read('src/services/storyService.js');
  const screen = read('src/screens/StoriesScreen.jsx');

  test('getQuiz delegates to the server and never reads an answer key locally', () => {
    const block = methodBlock(svc, '  async getQuiz(');
    expect(block).toContain('FUNCTIONS.GET_QUIZ');
    expect(block).toContain("callFunction(FUNCTIONS.GET_QUIZ, { storyId, quizId })");
    expect(block).not.toMatch(/getDoc\(this\.fs\.doc\(this\.firestore, 'stories', storyId, 'quizzes'/);
  });

  test('the viewer does not optimistically guess correctness', () => {
    expect(screen).toContain('const optimisticCorrect = quiz.data.correctOption == null ? null : quiz.data.correctOption === optionIndex;');
  });
});

describe('live privacy and bounds fail closed', () => {
  const svc = read('src/services/liveService.js');

  test('cooldown parses Firestore timestamps and strings', () => {
    expect(svc).toContain('lastEnded.endTime?.toMillis?.()');
    expect(svc).toContain('Number.isFinite(endMs) ? Date.now() - endMs : cooldownMs');
  });

  test('a failed owner-privacy read withholds the stream', () => {
    expect(svc).toContain("logger.warn('[Live] owner privacy read failed; withholding stream'");
    expect(svc).toContain('if (!ownerSnap?.exists?.()) return null;');
  });

  test('discovery does not treat unknown profiles as public', () => {
    expect(svc).toContain('if (!profile) return false;');
    expect(svc).not.toContain('if (!profile || profile.isPrivate !== true) return true;');
  });

  test('viewer roster page size is clamped', () => {
    expect(svc).toContain('Math.min(100, Math.max(1, Number(options.limit) || 50))');
  });
});

describe('profile and verification reads are not fabricated', () => {
  const svc = read('src/services/userService.js');

  test('getPrivateProfile rethrows', () => {
    const block = methodBlock(svc, '  async getPrivateProfile(');
    expect(block).toContain('throw e;');
    const catchTail = block.slice(block.indexOf('getPrivateProfile failed'));
    expect(catchTail).not.toContain('return null;');
  });

  test('getIdentityInfo returns null only for a denied scope', () => {
    const block = methodBlock(svc, '  async getIdentityInfo(');
    expect(block).toContain("String(e?.code || '').includes('permission-denied')");
    expect(block).toContain('throw e;');
  });

  test('getVerificationApplication rethrows a failed read', () => {
    const block = methodBlock(svc, '  async getVerificationApplication(');
    expect(block).toContain('throw e;');
  });
});

describe('blocked-account listing and video fallback are complete', () => {
  const messages = read('src/services/messagesService.js');
  const video = read('src/services/videoService.js');

  test('getBlockedUsers pages and fails loudly', () => {
    const block = methodBlock(messages, '  async getBlockedUsers(');
    expect(block).toContain('for (let page = 0; page < 10; page += 1)');
    expect(block).toContain("throw new Error('Blocked accounts are unavailable')");
    expect(block).toContain('cursor = res?.nextCursor || null;');
  });

  test('Following/Friends never falls through to the public feed', () => {
    expect(video).toContain('relationship-feed-failed');
    expect(video).not.toContain('Relationship feed failed; falling back to Sparks feed');
  });

  test('unordered feed fallbacks do not swallow read failures', () => {
    expect(video).not.toContain("limit(fetchCap))).catch(() => ({ docs: [] }))");
    expect(video).not.toContain(".catch(() => ({ docs: [] }));\n        return sortDocsByTimestampDesc");
  });
});

describe('analytics store clears stale derived data on failure', () => {
  const store = read('src/store/analyticsStore.js');

  test('daily stats, ranking and demographics keep explicit errors', () => {
    expect(store).toContain('dailyStatsError: null');
    expect(store).toContain('rankingError: null');
    expect(store).toContain('demographicsError: null');
    expect(store).toContain("state.dailyStatsError = error?.message || 'Daily stats unavailable';");
    expect(store).toContain("state.rankingError = error?.message || 'Ranking unavailable';");
    expect(store).toContain("state.demographicsError = error?.message || 'Demographics unavailable';");
  });
});

describe('settings and Explore UI fail honestly', () => {
  const settings = read('src/screens/SettingsScreen.jsx');
  const explore = read('src/screens/ExploreScreen.jsx');

  test('DND read failure is unavailable, not off', () => {
    expect(settings).toContain("error: err?.message || 'Do Not Disturb status unavailable'");
    expect(settings).toContain('disabled={dnd.loading || dndBusy || Boolean(dnd.error)}');
  });

  test('Explore profile cards do not nest buttons inside role=button', () => {
    expect(explore).not.toContain('role="button"');
    expect(explore).toContain('onClick={() => navigate(`/profile/${pid}`)}');
    expect(explore).toContain('className="text-left hover:underline');
  });

  test('verification status failure hides the duplicate-application form', () => {
    const modal = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(modal).toContain('const [appLoadError, setAppLoadError] = useState(null);');
    expect(modal).toContain('Application status unavailable');
    expect(modal).toContain("if (active) setAppLoadError(err?.message || 'Could not check your application status.');");
  });

  test('a failed later feed page is retryable, not an empty end of feed', () => {
    const feed = read('src/services/feedService.js');
    expect(feed).toContain('if (!hasPrimaryPosts && !isFirstPage)');
    expect(feed).toContain('const primaryError = Object.entries(sourceErrors)');
  });

  test('a created milestone is not reported as failed when the refresh fails', () => {
    const screen = read('src/screens/Collaboration/ProjectDashboardScreen.jsx');
    expect(screen).toContain('Milestone created but refresh failed');
  });

  test('a failed background sync is not reported as a completed sync', () => {
    const sync = read('src/services/BackgroundSyncService.js');
    expect(sync).toContain("throw err;");
    expect(sync).not.toContain('return { syncedCount: 0, failedCount: 0 };');
  });

  test('offline post likes and unlikes reach the durable queue', () => {
    const svc = read('src/services/firestoreService.js');
    expect(svc).toContain("type: 'post.like'");
    expect(svc).toContain("type: 'post.unlike'");
    expect(svc).toContain('offlineQueued: isOffline && !isLocalOnly');
  });

  test('comment offline queue never claims a queued comment that was not persisted', () => {
    const drawer = read('src/screens/CommentsDrawer.jsx');
    expect(drawer).toContain("toast.error('Could not queue this comment. Please try again.');");
    expect(drawer).toContain("throw new Error(result?.error || 'Comment sync failed');");
  });

  test('notification delete fallback does not delete without proving the unread state', () => {
    const svc = read('src/services/notificationsService.js');
    expect(svc).toContain('Could not confirm notification state before deletion');
    expect(svc).not.toContain('delete fallback pre-read skipped');
  });

  test('profile Vibes and partnership milestones do not turn read failures into empty lists', () => {
    const story = read('src/services/storyService.js');
    expect(story).toContain('A failed profile-Vibes read is not');
    const collab = read('src/services/collaborationService.js');
    expect(collab).toContain('A failed read is not');
    expect(collab).toContain("throw err;");
  });

  test('local comment recovery fails closed when the hidden-author set is unavailable', () => {
    const drawer = read('src/screens/CommentsDrawer.jsx');
    expect(drawer).toContain('showing cached');
    expect(drawer).not.toContain('getHiddenAuthorIds(currentUser.uid).catch(() => new Set())');
  });

  test('partial unread shard reads are unavailable, not low counts', () => {
    const msg = read('src/services/messagesService.js');
    expect(msg).toContain("throw new Error('Message unread total is unavailable')");
    expect(msg).toContain("throw new Error('Conversation unread count is unavailable')");
    expect(msg).not.toContain('badge may be low');
    expect(msg).not.toContain('count may be low');
  });

  test('sound reads fail loudly and saving requires a real account', () => {
    const sound = read('src/services/soundService.js');
    expect(sound).toContain('// An empty library is not a failed read; let the screen show its error.');
    expect(sound).toContain("if (!soundId || !userId) throw new Error('Sign in to save sounds.');");
    expect(sound).not.toContain("return { saved: false, error: err.message };");
    const screen = read('src/screens/Sounds/SoundsScreen.jsx');
    expect(screen).not.toContain("user?.uid || 'anon-user'");
    expect(screen).toContain("toast.error(err?.message || 'Could not update saved sounds');");
  });
});
