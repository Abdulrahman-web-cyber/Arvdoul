/**
 * Integration wiring guards.
 *
 * These pin fixes for surfaces that *looked* wired but were not:
 *   - the short-video feed never reported views and never resolved the
 *     viewer's follow state (every followed creator rendered as "+ Follow");
 *   - the Reels screen reported no views at all;
 *   - `sendEmailNotification` was an authenticated open email relay;
 *   - the `notifications.email` toggle was written but read nowhere;
 *   - the bulk-notification worker marked jobs "completed" without fanning out;
 *   - the scheduled Algolia reindex rebuilt only the users index.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('video feed wiring', () => {
  test('VideoFeed records a view for the on-screen video', () => {
    const src = read('src/components/Videos/VideoFeed.jsx');
    expect(src).toContain('videoService.recordVideoView');
    expect(src).toMatch(/videos\[safeIndex\]\?\.id/);
  });

  test('VideoFeed resolves the viewer follow state and passes it down', () => {
    const src = read('src/components/Videos/VideoFeed.jsx');
    // Canonical batched per-pair edge read, never a scan of the viewer's graph.
    expect(src).toContain('getFollowStates');
    // The resolved state (follow + pending request) is passed to the card; a
    // private target's pending request must not render as a plain "Follow".
    expect(src).toMatch(/followedByViewer=\{Boolean\(followStates\.get/);
    expect(src).toMatch(/requestPending=\{followStates\.get/);
  });

  test('VideoCard renders a pending follow request distinctly', () => {
    const src = read('src/components/Videos/VideoCard.jsx');
    expect(src).toContain('requestPending');
    expect(src).toMatch(/isRequested \? 'Requested' : 'Follow'/);
    expect(src).toContain('cancelFollowRequest');
  });

  test('VideoCard accepts followedByViewer instead of hardcoding false', () => {
    const src = read('src/components/Videos/VideoCard.jsx');
    expect(src).toContain('followedByViewer');
    expect(src).not.toContain('useState(video?.creator?.isFollowing || false)');
  });

  test('ReelsScreen records a view for the reel the viewer leaves', () => {
    const src = read('src/screens/ReelsScreen.jsx');
    expect(src).toContain('videoService.recordVideoView');
  });

  test('VideoFeed bounds the preload window instead of leaking a player per video', () => {
    const src = read('src/components/Videos/VideoFeed.jsx');
    // The leaky pattern kept every detached <video> in React state forever.
    expect(src).not.toContain('preloadedVideos');
    expect(src).toContain('preloadRef.current.delete(id)');
    // Preloaders are released on unmount.
    expect(src).toMatch(/preloaders\.clear\(\)/);
  });

  test('VideoDetailScreen feeds the action rail flat counters and a real viewer state', () => {
    const src = read('src/screens/VideoDetailScreen.jsx');
    expect(src).toContain('getViewerVideoState');
    expect(src).toMatch(/likes=\{likeCount\}/);
    expect(src).toMatch(/isLiked=\{liked\}/);
    expect(src).toMatch(/isSaved=\{saved\}/);
    // The rail never accepted a `video` prop; passing one rendered 0 counters.
    expect(src).not.toMatch(/<VideoActionRail[\s\S]{0,120}video=\{video\}/);
  });
});

describe('notification channel wiring', () => {
  test('the email channel opt-out is read by the server', () => {
    const src = read('functions/notifications.js');
    expect(src).toMatch(/prefs\.email !== false/);
  });

  test('the digest honours both the in-app and email opt-outs', () => {
    const src = read('functions/notifications.js');
    expect(src).toMatch(/prefs\.inApp !== false/);
    expect(src).toMatch(/prefs\.email !== false/);
  });

  test('the bulk notification worker performs a real fan-out', () => {
    const src = read('functions/notifications.js');
    expect(src).not.toContain('For demonstration, we won');
    expect(src).not.toContain('omitted for brevity');
    expect(src).toContain('resolveBulkAudience');
    expect(src).toMatch(/totalTargets:\s*FieldValue\.increment\(recipients\.length\)/);
  });

  test('sendEmailNotification is admin-gated and derives the recipient', () => {
    const src = read('functions/index.js');
    expect(src).toMatch(/exports\.sendEmailNotification[\s\S]*assertAdmin\(context\)/);
    expect(src).toMatch(/getUserEmail\(uid\)/);
  });
});

describe('search reindex completeness', () => {
  test('the scheduled reindex rebuilds users, posts and videos from shared builders', () => {
    const src = read('functions/search.js');
    expect(src).not.toContain('omitted for brevity');
    const reindex = src.slice(src.indexOf('exports.batchReindex'));
    expect(reindex).toContain('buildUserRecord');
    expect(reindex).toContain('buildPostRecord');
    expect(reindex).toContain('buildVideoRecord');
    // Each collection is walked by the shared paginating helper (N488), which
    // owns the `db.collection(...)` access.
    expect(reindex).toMatch(/reindexCollection\('posts'/);
    expect(reindex).toMatch(/reindexCollection\('videos'/);
    const helper = src.slice(src.indexOf('async function reindexCollection'), src.indexOf('exports.batchReindex'));
    expect(helper).toMatch(/firestore\.collection\(collectionName\)/);
    expect(helper).toMatch(/startAfter\(cursor\)/);
  });
});

describe('design-system duplication', () => {
  test('no component basename exists in both design-system and components/UI', () => {
    // EmptyState and ErrorState were fully duplicated in both trees, so the
    // two screens that imported the `components/UI` copy silently diverged from
    // the tested, axe-verified `design-system` pair. One implementation only.
    const dsDir = path.join(root, 'src/design-system');
    const uiDir = path.join(root, 'src/components/UI');
    const names = (dir) =>
      fs.readdirSync(dir).filter((f) => /\.jsx?$/.test(f));
    const overlap = names(dsDir).filter((f) => names(uiDir).includes(f));
    expect(overlap).toEqual([]);
  });
});

describe('PostCard analytics panel', () => {
  test('reads real post analytics instead of an unproduced post.analytics shape', () => {
    const src = read('src/screens/PostCard.jsx');
    // Nothing ever wrote post.analytics.{views,reach,watchTime,...}, so the
    // panel rendered blank rows. It now loads the real counters.
    expect(src).toContain('firestoreService.getPostAnalytics');
    expect(src).not.toContain('post.analytics?.views');
    expect(src).not.toContain('post.analytics?.reach');
    expect(src).not.toContain('post.analytics?.watchTime');
    expect(src).not.toContain('post.analytics?.completionRate');
  });

  test('records a real view so the panel view count is not always zero', () => {
    const src = read('src/screens/PostCard.jsx');
    // `posts/{id}/view_aggregate` + `/daily_stats` are only ever written by the
    // recordPostView path. Without a call site the view row was permanently 0.
    expect(src).toContain('firestoreService.recordPostView');
  });

  test('recordPostView is server-authoritative (callable owns the writes)', () => {
    const svc = read('src/services/firestoreService.js');
    const body = svc.slice(svc.indexOf('async recordPostView'), svc.indexOf('async getPostDailyViews'));
    // The client may not write the view collections directly: the posts
    // `{subcollection}` rule binds every child id to the caller's uid.
    expect(body).toContain('FUNCTIONS.RECORD_POST_VIEW');
    expect(body).not.toContain("'view_aggregate'");
    expect(body).not.toContain("'view_shards'");
    const fn = read('functions/analytics.js');
    expect(fn).toContain('exports.recordPostView');
    expect(fn).toContain('db.runTransaction');
    // The counter write may pass an amount and the surrounding transaction.
    expect(fn).toMatch(/incrementShardedCounter\(`posts\/\$\{postId\}`, 'views'/);
  });

  test('post view subcollections are server-write-only in the rules', () => {
    const rules = read('firestore.rules');
    const start = rules.indexOf('match /posts/{postId}');
    const block = rules.slice(start, rules.indexOf('match /comments/', start));
    expect(block).toContain('match /viewers/{viewerId}');
    expect(block).toContain('match /daily_stats/{statId}');
    expect(block).toMatch(/viewers\/\{viewerId\}[\s\S]*?allow write: if false;/);
    expect(block).toMatch(/daily_stats\/\{statId\}[\s\S]*?allow write: if false;/);
  });
});

describe('post-surface interaction analytics wiring', () => {
  // The sub-cards emit `onAnalytics(event, data)`; before this the handler was
  // a no-op (`() => {}`) or missing, so every emit was silently discarded.
  test('PostCard passes the real sink to the sub-cards that emit analytics', () => {
    const src = read('src/screens/PostCard.jsx');
    expect(src).toContain('trackAnalyticsEvent');
    // The dead no-op handler must be gone.
    expect(src).not.toContain('onAnalytics={() => {}}');
    for (const card of ['TextCard', 'ImageCard', 'VideoCard', 'PollCard', 'LinkCard']) {
      // Match the prop list, not only up to the first `>`: an arrow-function
      // prop (`() => ...`) contains `>` before the tag closes.
      const m = src.match(new RegExp(`<${card}\\b[\\s\\S]*?onAnalytics=\\{handleAnalytics\\}`));
      expect(m).not.toBeNull();
    }
  });

  test('the two PostOptionsDrawer call sites supply a handler', () => {
    for (const file of ['src/screens/HomeScreen.jsx', 'src/screens/PostDetails.jsx']) {
      const src = read(file);
      expect(src).toMatch(/<PostOptionsDrawer\b/);
      // `[^>]*` cannot be used here: the JSX contains `=>` arrows.
      expect(src).toContain('onAnalytics={trackAnalyticsEvent}');
    }
  });

  test('the sink records into metricsService and never fabricates author analytics', () => {
    const src = read('src/services/analyticsService.js');
    expect(src).toContain('trackAnalyticsEvent');
    expect(src).toContain('trackAnalyticsBatch');
    expect(src).toContain('metricsService.incrementCounter');
    // A stable module-level dispatcher (keeps sub-card memoisation intact).
    expect(src).toMatch(/export const trackAnalyticsEvent = /);
  });

  test('VideoCard does not sendBeacon to a nonexistent endpoint', () => {
    const src = read('src/screens/PostCard/VideoCard.jsx');
    expect(src).not.toContain('/api/analytics/batch');
    expect(src).not.toContain('sendBeacon');
  });

  test('ImageCard is given real save/report handlers (its controls used to fake success)', () => {
    const src = read('src/screens/PostCard.jsx');
    const m = src.match(/<ImageCard\b[^>]*>/);
    expect(m).not.toBeNull();
    // Save is gated on the viewer's capability and routed through the throwing
    // wrapper, so a failed write surfaces instead of showing a saved state that
    // never persisted.
    expect(m[0]).toContain('onSave={canSave ? handleChildImageSave : undefined}');
    expect(m[0]).toContain('onReport={handleReportImage}');
    expect(src).toMatch(/const handleChildImageSave = useCallback\(\(\) => handleSave\(\{ throwOnError: true \}\)/);
  });
});

describe('post-embedded poll voting is wired end-to-end', () => {
  // PollCard is display-only without `onVote` — every tap showed "Voting not
  // configured". PostCard never passed it, so a poll post could not be voted on.
  test('PostCard passes onVote and the viewer vote to PollCard', () => {
    const src = read('src/screens/PostCard.jsx');
    const m = src.match(/<PollCard\b[^>]*>/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain('onVote={handlePollVote}');
    expect(src).toContain('const handlePollVote = useCallback');
    expect(src).toContain('firestoreService.voteOnPoll');
    expect(src).toContain('getUserPollVote');
  });

  test('voteOnPoll is server-authoritative (delegates to the votePostPoll callable)', () => {
    const src = read('src/services/firestoreService.js');
    const body = src.slice(src.indexOf('async voteOnPoll'), src.indexOf('async recordPostView'));
    // The posts update rule lets any signed-in user write `poll`, so a client
    // transaction here would let a voter forge counts (no expiry check, no
    // one-vote dedupe). The mutation must go through the callable.
    expect(body).toContain('VOTE_POST_POLL');
    expect(body).not.toContain('runTransaction');
    expect(body).not.toContain("'poll.options'");
  });

  test('the votePostPoll callable is exported and merged', () => {
    const fn = read('functions/polls.js');
    expect(fn).toContain('exports.votePostPoll');
    expect(fn).toContain('already-exists');
    expect(fn).toMatch(/poll\.closesAt|closesAt/);
    const idx = read('functions/index.js');
    expect(idx).toContain("merge(require('./polls.js'))");
    const callable = read('src/services/callableService.js');
    expect(callable).toContain("VOTE_POST_POLL: 'votePostPoll'");
  });

  test('the composer persists poll closesAt and no unfunded reward field', () => {
    const composerSrc = [
      read('src/screens/CreatePost.jsx'),
      read('src/screens/CreatePost/CreatePoll.jsx'),
      read('src/screens/CreatePost/createPostReducer.js'),
      read('src/screens/CreatePost/postPublishPipeline.js'),
    ].join('\n');
    expect(composerSrc).toContain('SET_POLL_EXPIRY');
    expect(composerSrc).toMatch(/poll:[\s\S]*?closesAt:\s*current\.pollClosesAt/);
    // The voter reward was an unfunded faucet (the server minted it without
    // debiting anyone), so neither the composer nor the payload may carry it.
    expect(composerSrc).not.toContain('rewardCoins');
    expect(composerSrc).not.toContain('pollReward');
  });
});

describe('post-embedded Q&A is wired end-to-end', () => {
  // QuestionCard is a fully-built UI with no backend: the composer published
  // `question` as a bare string while the card renders `question.text`, answers
  // lived in a client array nothing read, and no answer control had a handler.
  test('the composer publishes a question object with an answers array', () => {
    const src = read('src/screens/CreatePost/postPublishPipeline.js');
    expect(src).toMatch(/question:\s*effectiveType === ['"]question['"]\s*\?\s*\{\s*text: effectiveText/);
    expect(src).toContain('answers: []');
  });

  test('createPost normalises the question shape for legacy string values', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).toContain('_normaliseQuestion');
    expect(src).toContain('_normaliseQuestion(postData.question');
  });

  test('PostCard passes every QuestionCard handler and the viewer vote', () => {
    const src = read('src/screens/PostCard.jsx');
    const m = src.match(/<QuestionCard\b[^>]*>/);
    expect(m).not.toBeNull();
    for (const prop of ['onSubmitAnswer=', 'onVote=', 'onMarkBest=', 'onEditAnswer=', 'onDeleteAnswer=', 'onReport=']) {
      expect(m[0]).toContain(prop);
    }
    expect(src).toContain('const handleAddAnswer = useCallback');
    expect(src).toContain('const handleAnswerVote = useCallback');
    expect(src).toContain('const handleMarkBest = useCallback');
    expect(src).toContain('getMyAnswerVotes');
  });

  test('answer mutations are server-authoritative callables, never client writes', () => {
    const svc = read('src/services/firestoreService.js');
    for (const fn of ['addAnswer', 'editAnswer', 'deleteAnswer', 'voteAnswer', 'acceptAnswer']) {
      expect(svc).toContain(`async ${fn}(`);
    }
    // The answerer is not the post author, so a direct post write would be
    // denied by rules; every mutation must go through a callable.
    const body = svc.slice(svc.indexOf('async addAnswer('), svc.indexOf('async getMyAnswerVotes('));
    expect(body).toContain('FUNCTIONS.ADD_ANSWER');
    expect(body).toContain('FUNCTIONS.CAST_ANSWER_VOTE');
    expect(body).toContain('FUNCTIONS.ACCEPT_ANSWER');
    expect(body).not.toMatch(/updateDoc\(.*question\.answers/);
  });

  test('the answer callables are deployed and registered for the client', () => {
    const idx = read('functions/index.js');
    expect(idx).toContain("merge(require('./questions.js'))");
    const mod = read('functions/questions.js');
    for (const name of ['addAnswer', 'editAnswer', 'deleteAnswer', 'castAnswerVote', 'acceptAnswer']) {
      expect(mod).toContain(`exports.${name} =`);
    }
    const callables = read('src/services/callableService.js');
    expect(callables).toContain("ADD_ANSWER: 'addAnswer'");
    expect(callables).toContain("ACCEPT_ANSWER: 'acceptAnswer'");
  });

  test('addAnswer honours the client idempotency key so a retry cannot double-post', () => {
    // QuestionCard already generates a per-submit `idempotencyKey`; the callable
    // must read it (it was ignored, so a dropped response + retry appended a
    // second answer). The dedupe doc is replayed inside the same transaction.
    const mod = read('functions/questions.js');
    const body = mod.slice(mod.indexOf('exports.addAnswer ='), mod.indexOf('exports.editAnswer ='));
    expect(body).toContain('idempotencyKey');
    expect(body).toContain("collection('answer_idempotency')");
    expect(body).toContain('dedupeSnap.exists');
    // The client must actually forward the key.
    const svc = read('src/services/firestoreService.js');
    const svcBody = svc.slice(svc.indexOf('async addAnswer('), svc.indexOf('async editAnswer('));
    expect(svcBody).toContain('idempotencyKey');
  });

  test('answer_votes is server-write and self-read only', () => {
    const rules = read('firestore.rules');
    const m = rules.match(/match \/posts\/\{postId\}\/answer_votes\/\{voteId\} \{[\s\S]*?\n {4}\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain('allow read: if isSignedIn() && resource.data.userId == uid()');
    expect(m[0]).toContain('allow write: if false');
  });
});

describe('no dead follow handlers', () => {
  // SearchScreen's CreatorCarousel "Follow" button emitted to a `console.log`
  // no-op, so following a recommended creator did nothing while every other
  // surface (Reels, PostCard, Connections) called userService.followUser.
  test('SearchScreen routes creator-follow to the canonical follow service', () => {
    const src = read('src/screens/SearchScreen.jsx');
    expect(src).not.toMatch(/console\.log\(\s*['"]Follow creator/);
    expect(src).toMatch(/getUserService\(\)\.followUser\(user\.uid, creatorId\)/);
    expect(src).toMatch(/getUserService\(\)\.unfollowUser\(user\.uid, creatorId\)/);
  });
});

describe('comment reliability: moderation-visible states stay in the thread', () => {
  // The top-level comment query filtered `moderationStatus in ['approved','pending']`.
  // The async moderation trigger flips a comment from `pending` to
  // `pending_manual_review` (isHidden=false) as soon as Perspective scans it, so
  // a mildly-flagged comment vanished from the thread it was posted in.
  test('getCommentsByPost keeps pending_manual_review visible', () => {
    const src = read('src/services/commentService.js');
    expect(src).toContain('VISIBLE_COMMENT_MODERATION_STATUSES');
    expect(src).toContain("'pending_manual_review'");
    expect(src).not.toMatch(/moderationStatus', 'in', \['approved', 'pending'\]/);
    expect(src).toMatch(/where\('moderationStatus', 'in', VISIBLE_COMMENT_MODERATION_STATUSES\)/);
  });

  test('getReplies accepts the drawer\'s `startAfter` cursor so "load more" works', () => {
    const src = read('src/services/commentService.js');
    const drawer = read('src/screens/CommentsDrawer.jsx');
    // The drawer passes `startAfter`; the service must read that name.
    expect(drawer).toMatch(/getReplies\([\s\S]*startAfter/);
    expect(src).toMatch(/const afterId = options\.startAfter \|\| options\.cursor/);
  });

  test('getCommentsByPost applies the drawer\'s `startAfter` cursor and returns hasMore/nextCursor', () => {
    const src = read('src/services/commentService.js');
    const drawer = read('src/screens/CommentsDrawer.jsx');
    // The drawer's "load more" sends the cursor and reads both fields back.
    expect(drawer).toMatch(/getCommentsByPost\([\s\S]*startAfter: postState\.nextCursor/);
    expect(drawer).toMatch(/appendComments\(postId, result\.comments, result\.hasMore, result\.nextCursor\)/);
    // The service must read the cursor name and return the pagination fields —
    // previously it did neither, so load-more re-fetched page 1 forever. Scope
    // the slice to getCommentsByPost only (getReplies has the same helpers).
    const start = src.indexOf('async getCommentsByPost');
    const method = src.slice(start, src.indexOf('async getComment(', start));
    expect(method).toMatch(/const afterId = options\.startAfter \|\| options\.cursor/);
    expect(method).toMatch(/startAfter\(cursorSnap\)/);
    // The cursor now also covers the index-failure fallback page (N552), so the
    // assertion pins the guarded expression rather than one literal line.
    expect(method).toMatch(/const hasMore = usedFallback \? \(fallbackCursorMissing \? false : fallbackHasMore\) : snapshot\.size === pageSize/);
    expect(method).toMatch(/snapshot\.docs\?\.length \? snapshot\.docs\[snapshot\.docs\.length - 1\]\.id/);
  });
});

describe('AudioCard playback state stays in sync', () => {
  // The `<audio>` `onPause` handler was a literal `() => {}` no-op, so a pause
  // that did not go through the card's own button (OS media controls, the
  // watchdog, page visibility) left `isPlaying` true and the UI stuck on Pause.
  test('onPause is wired to a real handler that syncs the store', () => {
    const src = read('src/screens/PostCard/AudioCard.jsx');
    expect(src).not.toContain('onPause={() => {}}');
    expect(src).toContain('onPause={handlePause}');
    expect(src).toContain('const handlePause = useCallback');
    expect(src).toContain('syncStateFromElement');
  });
});

describe('no dead props on first-party components', () => {
  test('the delegating connections screens do not pass a prop the target never reads', () => {
    // ConnectionsScreen resolves the viewer from the auth context itself; the
    // `currentUser` prop passed by the three delegating screens was dead (and a
    // store-mirror identity, the N002 regression risk).
    for (const rel of [
      'src/screens/Profile/FollowersScreen.jsx',
      'src/screens/Profile/FollowingScreen.jsx',
      'src/screens/Profile/FriendsScreen.jsx',
    ]) {
      expect(read(rel)).not.toContain('currentUser={');
    }
  });

  test('ThemeToggle no longer advertises an unimplemented size prop', () => {
    expect(read('src/components/Shared/ThemeToggle.jsx')).not.toContain('getNextTheme');
    expect(read('src/screens/IntroScreen.jsx')).not.toContain('size="lg"');
  });
});

describe('router wiring: every lazy screen is actually routed', () => {
  test('no lazy screen is declared without a matching route element', () => {
    // A `const X = lazy(() => import('../screens/X'))` that no `<X />` renders is
    // dead: the chunk is never requested and the screen is unreachable. Three
    // such screens (BadgeScreen, NetworkScreen, CollaborationScreen) shipped
    // that way, shadowed by routed equivalents.
    const src = read('src/routes/AppRoutes.jsx');
    const declared = [...src.matchAll(/const\s+([A-Za-z0-9_]+)\s*=\s*lazy\(/g)].map((m) => m[1]);
    const unused = declared.filter((name) => {
      const rendered = new RegExp(`<${name}\\b`).test(src);
      return !rendered;
    });
    expect(unused).toEqual([]);
  });

  test('no literal navigate() target points at a non-existent route', () => {
    // `navigate('/offline-status')` and `navigate('/app/feed')` shipped against
    // routes that do not exist (`/offline`, `/home`), so the buttons silently
    // fell through to the 404 route. Only plain (non-template) string literals
    // are checked; dynamic segments are skipped.
    const routes = read('src/routes/AppRoutes.jsx');
    const routeSegments = new Set();
    for (const m of routes.matchAll(/path="([^"]+)"/g)) {
      for (const seg of m[1].split('/').filter(Boolean)) routeSegments.add(seg);
    }

    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '__tests__' || e.name === 'node_modules') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.jsx')) files.push(full);
      }
    };
    walk(path.join(root, 'src'));

    const NAV_RE = /navigate\(\s*(['"])(\/[^'"]*)\1\s*\)/g;
    const missing = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(NAV_RE)) {
        const target = m[2].split(/[?#]/)[0];
        if (target === '/') continue;
        const first = target.split('/').filter(Boolean)[0];
        if (first && !routeSegments.has(first)) {
          missing.push(`${path.relative(root, file)}: ${target}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('safety-graph management is reachable from the UI', () => {
  // `blockUser`/`muteUser`/`restrictUser` were writable from profile menus but
  // nothing let a user REVIEW or REVERSE a block/mute — a permanent one-way
  // action. BlockedAccountsScreen closes that gap.
  test('BlockedAccountsScreen lists and lifts every safety edge', () => {
    const src = read('src/screens/BlockedAccountsScreen.jsx');
    for (const fn of ['getBlockedUsers', 'getMutedUsers', 'getRestrictedUsers',
                      'unblockUser', 'unmuteUser', 'unrestrictUser']) {
      expect(src).toContain(fn);
    }
  });

  test('the blocked-accounts route and Settings entry point exist', () => {
    expect(read('src/routes/AppRoutes.jsx')).toContain('/settings/blocked');
    const settings = read('src/screens/SettingsScreen.jsx');
    expect(settings).toContain("navigate('/settings/blocked')");
  });
});

describe('story viewers are reachable by the owner', () => {
  // `getStoryViewers` is an owner-gated, paginated service method; a creator
  // could not see who watched their Vibe because nothing called it.
  test('StoriesScreen consumes getStoryViewers and gates on ownership', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    expect(src).toContain('getStoryViewers');
    expect(src).toMatch(/isOwnStory/);
  });

  // `deleteStory` is owner-gated in the service but nothing called it, so a
  // user could not delete their own Vibe.
  test('StoriesScreen can delete the owner\'s story', () => {
    expect(read('src/screens/StoriesScreen.jsx')).toContain('deleteStory');
  });
});

describe('story audience is a real control', () => {
  // The service and firestore.rules honour public/followers/private, but
  // CreateStory hardcoded `visibility: 'public'` with no selector — the
  // audience setting was unreachable.
  test('CreateStory sends the chosen audience as visibility', () => {
    const src = read('src/screens/CreateStory.jsx');
    expect(src).toMatch(/visibility:\s*audience/);
    expect(src).toContain("useState('public')");
  });
});

describe('outgoing friend requests can be withdrawn', () => {
  // `cancelFriendRequest` existed but no screen called it, so a sent request
  // was a permanent dead-end. The public profile now offers withdrawal.
  test('ProfilePublicScreen cancels the request via the service', () => {
    expect(read('src/screens/Profile/ProfilePublicScreen.jsx')).toContain('cancelFriendRequest');
  });

  test('the hero renders a cancel affordance for a pending request', () => {
    const src = read('src/components/profile/ProfileHeroSection.jsx');
    expect(src).toContain('onCancelFriendRequest');
    expect(src).toMatch(/Cancel Request/);
  });
});

describe('stories are archived before they expire', () => {
  // The authoritative publish batch owns `archived_stories` (functions/stories.js
  // publishVibe). The client must not double-write an archive after the server
  // has already recorded one.
  test('createStory leaves archiving to the authoritative publish batch', () => {
    const src = read('src/services/storyService.js');
    const createIdx = src.indexOf('async createStory(');
    expect(createIdx).toBeGreaterThan(-1);
    expect(src).not.toContain('await this.archiveStory(storyId, currentUser.uid)');
    expect(src).toContain('this.archivedStoriesCache.delete(currentUser.uid)');
  });

  test('the Memories/Archive surface reads the real archive', () => {
    expect(read('src/screens/StoriesScreen.jsx')).toContain('getArchivedStories');
  });

  // The expiry job deleted the media the archive still references.
  test('expired-story cleanup keeps media for archived stories', () => {
    const src = read('functions/stories.js');
    const idx = src.indexOf('cleanupExpiredStories');
    expect(idx).toBeGreaterThan(-1);
    const body = src.slice(idx, idx + 3000);
    expect(body).toContain("collection('archived_stories')");
    expect(body).toMatch(/!archived && storyData\.media/);
  });
});

describe('Vibes reporting reaches the moderation queue', () => {
  test('StoriesScreen exposes a report control wired to reportStory', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    expect(src).toContain("import { REPORT_REASONS } from '../utils/videoUtils.js';");
    expect(src).toContain('aria-label="Report this Vibe"');
    expect(src).toContain('getStoryService().reportStory(currentItem.id, reportReason)');
    expect(src).toContain('if (effectivePaused) return;');
  });
});

describe('saved videos are surfaced', () => {
  // `videoService.saveVideo` writes `users/{uid}/saved_videos`, but nothing
  // read it — saving a video was a black hole. SavedScreen now merges them.
  test('SavedScreen loads saved videos alongside saved posts', () => {
    const src = read('src/screens/SavedScreen.jsx');
    expect(src).toContain('getSavedVideos');
    expect(src).toContain('unsaveVideo');
  });
});

describe('notifications deep-link to their subject', () => {
  // A notification row only marked itself read; the server-written
  // metadata.postId / conversationId were never used, so a "liked your post"
  // notification could not open the post.
  test('the row click routes through a deep-link handler', () => {
    const src = read('src/screens/NotificationsScreen.jsx');
    expect(src).toContain('handleNotificationClick');
    expect(src).toContain('notif.postId');
    expect(src).toContain('conversationId');
  });
});

describe('Do Not Disturb is a real, server-honoured control', () => {
  // `muteNotifications` / `unmuteNotifications` existed but no screen called
  // them, and the server gates every dispatch on `doNotDisturb` — so the
  // setting was unreachable and the gate always saw "off".
  test('SettingsScreen writes DND through notificationsService', () => {
    const src = read('src/screens/SettingsScreen.jsx');
    expect(src).toContain('muteNotifications');
    expect(src).toContain('unmuteNotifications');
    expect(src).toContain('getUserNotificationPreferences');
  });
});

describe('story poll is a real, answerable feature', () => {
  // CreateStory collected a poll question + options and `voteOnPoll`/rules
  // existed, but createStory dropped the poll and no viewer rendered it — the
  // control was pure input capture.
  test('createStory persists the poll subcollection document', () => {
    const src = read('src/services/storyService.js');
    expect(src).toContain("storyData.poll");
    expect(src).toContain("'stories', storyId, 'polls'");
    expect(src).toContain("type: 'poll'");
  });

  test('StoriesScreen renders and answers the poll', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    expect(src).toContain('pollSticker');
    expect(src).toContain('handleVotePoll');
    expect(src).toContain('voteOnPoll');
    expect(src).toContain('stickers: st.stickers');
  });
});

describe('video watch-next recommendations are surfaced', () => {
  // `getWatchNext` wraps the real `getVideoRecommendations` callable but no
  // screen called it, so recommendations were unreachable.
  test('VideoDetailScreen loads and renders watch-next', () => {
    const src = read('src/screens/VideoDetailScreen.jsx');
    expect(src).toContain('getWatchNext');
    expect(src).toContain('watchNext');
    expect(src).toContain('More videos');
  });

  test('watch-next fails closed when hidden-author resolution fails', () => {
    const src = read('src/services/videoService.js');
    expect(src).not.toMatch(/_getHiddenAuthors\(viewerId\)\.catch\(\(\) => new Set\(\)\)/);
    expect(src).toMatch(/const hidden = await this\._getHiddenAuthors\(viewerId\);/);
  });
});

describe('message reporting reaches the moderator queue', () => {
  // `messagesService.reportMessage` used to write `message_reports` directly
  // with a `reportedBy` field while the rules authorise on `reporterId`, so the
  // write was denied and the report never reached any queue. It now goes
  // through the reportContent callable, which the admin queue reads.
  test('client routes through the reportMessage callable', () => {
    const svc = read('src/services/messagesService.js');
    expect(svc).toContain('FUNCTIONS.REPORT_MESSAGE');
    expect(svc).not.toMatch(/collection\(this\.firestore, 'message_reports'\)/);
    expect(read('src/services/callableService.js')).toContain("REPORT_MESSAGE: 'reportMessage'");
  });

  test('server routes and exposes message reports', () => {
    const mod = read('functions/moderation.js');
    expect(mod).toContain("message: { collection: 'message_reports'");
    expect(mod).toContain("exports.reportMessage = reportAlias('message')");
    expect(read('functions/admin.js')).toContain("message: 'message_reports'");
  });

  test('ChatScreen surfaces a report action', () => {
    const chat = read('src/screens/ChatScreen.jsx');
    expect(chat).toContain('onReport=');
    expect(chat).toContain('reportMessage(');
    expect(chat).toContain('REPORT_REASONS');
  });
});

describe('comment reporting reaches the moderator queue', () => {
  // `commentService.reportComment` carried its own direct write to
  // `comment_reports` stamped with `userId`, while the rules authorise that
  // collection on `reporterId`; the dedupe query was denied too. It now goes
  // through the same reportContent callable as every other report type.
  test('client routes through the reportComment callable', () => {
    const svc = read('src/services/commentService.js');
    expect(svc).toContain('FUNCTIONS.REPORT_COMMENT');
    expect(svc).not.toMatch(/collection\(this\.firestore, 'comment_reports'\)/);
    expect(read('src/services/callableService.js')).toContain("REPORT_COMMENT: 'reportComment'");
  });

  test('server exposes reportComment and its queue', () => {
    const mod = read('functions/moderation.js');
    expect(mod).toContain("comment: { collection: 'comment_reports'");
    expect(mod).toContain("exports.reportComment = reportAlias('comment')");
    expect(read('functions/admin.js')).toContain("comment: 'comment_reports'");
  });

  test('firestore.rules authorise comment_reports on reporterId', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(rules.indexOf('match /comment_reports/'));
    expect(block.slice(0, 400)).toContain('request.resource.data.reporterId == uid()');
  });
});

describe('voice search is a real control, not a stub', () => {
  // `useSearch` exposes a real Web Speech API `voiceSearch`, but no screen ever
  // destructured it — the capability existed and nothing could reach it.
  test('useSearch.voiceSearch reaches a screen', () => {
    const hook = read('src/hooks/useSearch.js');
    expect(hook).toContain('SpeechRecognition');
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('voiceSearch');
    expect(screen).toContain('handleVoiceSearch');
    expect(screen).toMatch(/aria-label="Search by voice"/);
  });
});
