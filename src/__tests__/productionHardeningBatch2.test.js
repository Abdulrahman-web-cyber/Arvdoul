import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const section = (source, startToken, endToken) => {
  const start = source.indexOf(startToken);
  const end = source.indexOf(endToken, start + startToken.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
};

describe('Production hardening batch 2', () => {
  test('conversation rules allow preview/clear fields but bind them to the caller', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain("'lastMessage', 'lastActivity', 'clearedAt'");
    expect(rules).toContain('request.resource.data.lastMessage.senderId == uid()');
    expect(rules).toContain('request.resource.data.lastMessage.timestamp == request.resource.data.get(\'lastActivity\', null)');
    expect(rules).toContain("request.resource.data.get('lastRead', {}).diff(resource.data.get('lastRead', {}))");
    expect(rules).toContain("request.resource.data.get('clearedAt', {}).diff(resource.data.get('clearedAt', {}))");
    expect(rules).toContain('.affectedKeys().hasOnly([uid()])');
  });

  test('message dedupe records expire instead of suppressing identical messages forever', () => {
    const src = read('src/services/messagesService.js');
    const body = section(src, 'async _checkDuplicate', 'async _decrementUnreadCounter');
    expect(body).toContain('const expiresAt = snap.data()?.expiresAt');
    expect(body).toContain('expiresMs <= Date.now()');
    expect(body).toContain('return false');
  });

  test('a new message revives a conversation the recipient deleted', () => {
    const src = read('src/services/messagesService.js');
    const body = section(src, 'async sendMessage', 'this._invalidateConversationMessagesCache(conversationId);');
    expect(body).toContain('hiddenFor: this.fs.arrayRemove(...conv.conversation.participants)');
  });

  test('chat reconciliation keeps local timestamps instead of serverTimestamp sentinels', () => {
    const src = read('src/screens/ChatScreen.jsx');
    expect(src).toContain('const {\n      createdAt: _serverCreatedAt,\n      updatedAt: _serverUpdatedAt,\n      ...serverMessageFields\n    }');
    expect(src).toContain('...serverMessageFields');
  });

  test('live main-thread subscription drops reply rows', () => {
    const src = read('src/services/messagesService.js');
    expect(src).toContain('const targetThreadId = options.threadId || null;');
    expect(src).toContain('if (targetThreadId ? msg.threadId !== targetThreadId : isReply) return;');
  });

  test('video detail cache is viewer-scoped and PPV access accepts canonical or legacy ids', () => {
    const src = read('src/services/videoService.js');
    expect(src).toContain("const cacheKey = `video_${videoId}_${currentUser?.uid || 'anonymous'}_${options.quality || ''}`;");
    expect(src).toContain('this.realtimeTimerHandles = new Map();');
    expect(src).toContain('if (this.realtimeUnsubscribes.get(key) === unsubscribe) release();');
    expect(src).toContain("const ids = [...new Set([canonicalPostId, videoId].filter(Boolean))]");
    expect(src).toContain("where('userId', '==', userId),");
    expect(src).toContain("where(documentId(), 'in', ids),");
  });

  test('Sparks background refresh merges instead of truncating a paged feed', () => {
    const src = read('src/hooks/useSparksFeed.js');
    expect(src).toContain('const shouldReplace = replace || !hasItems || Boolean(targetId);');
    expect(src).toContain('finalItems = [...mapped, ...itemsRef.current.filter((item) => !incomingIds.has(item.id))];');
    expect(src).toContain('if (shouldReplace) {\n        setHasMore');
    expect(src).toContain('const loadMoreInFlightRef = useRef(false);');
    expect(src).toContain('loadMoreInFlightRef.current = true;');
    expect(src).toContain('loadMoreInFlightRef.current = false;');
  });

  test('Vibes load-more merges older stories into existing creator groups', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    expect(src).toContain('const byUser = new Map(prev.map((g) => [g.id, g]));');
    expect(src).toContain('latestMs: Math.max(current.latestMs || 0, group.latestMs || 0),');
  });

  test('search fallback pages from the cursor and reports hasMore from the raw page', () => {
    const src = read('src/services/searchService.js');
    expect(src).not.toContain('cursorSnapshot && docMap.size === 0');
    expect(src).toContain('const rawCount = hits.length;');
    expect(src).toContain('rawCount === limitCount');
  });

  test('clearing search aborts in-flight work and hidden authors are pruned from results', () => {
    const hook = read('src/hooks/useSearch.js');
    const screen = read('src/screens/SearchScreen.jsx');
    expect(hook).toContain('requestSeqRef.current += 1;');
    expect(hook).toContain('abortControllerRef.current.abort();');
    expect(screen).toContain("import { useSearchStore, DEFAULT_FILTERS as DEFAULT_SEARCH_FILTERS } from '../store/searchStore';");
    expect(screen).toContain('store.setResults(store.results.filter((item) => !belongsToHidden(item)));');
    expect(screen).toContain('store.setSuggestions(store.suggestions.filter((item) => !belongsToHidden(item)));');
  });

  test('notification alerts and follow-request routing use the visible/canonical destination', () => {
    const src = read('src/services/notificationsService.js');
    const addedIndex = src.indexOf('const visibleAdded =');
    const toastIndex = src.indexOf('if (!isFirstSnapshot && visibleAdded.some');
    expect(addedIndex).toBeGreaterThanOrEqual(0);
    expect(toastIndex).toBeGreaterThan(addedIndex);
    expect(src).toContain('visibleAdded.find((n) => n && n.read === false)');
    const functions = read('functions/notifications.js');
    expect(functions).toContain("if (type === 'follow_request') return '/notifications?tab=network&networkTab=follow_requests';");
  });

  test('mark-all-read restores the optimistic snapshot on failure', () => {
    const src = read('src/screens/NotificationsScreen.jsx');
    expect(src).toContain('const previousNotifications = notifications;');
    expect(src).toContain('setNotifications(previousNotifications);');
    expect(src).toContain('setAuthoritativeUnread(previousUnread);');
  });

  test('community join keeps approval paths out of the members map', () => {
    const src = read('functions/communities.js');
    const join = section(src, 'exports.joinCommunity', 'exports.requestToJoin');
    expect(join).toContain("community.privacy === 'private'");
    expect(join).toContain('community.settings?.inviteOnly === true');
    // Approval is an early return that writes only `join_requests/*`; the
    // member patch is unreachable until an owner/admin approves.
    expect(join).toMatch(/if \(requiresApproval\) \{[\s\S]{0,900}join_requests[\s\S]{0,900}return \{ success: true, requiresApproval: true \}/);
    expect(join).toMatch(/const patch = \{\s*\[`members\.\$\{uid\}`\]/);
  });

  test('private community content is members-only while the directory stays discoverable', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain("c.get('privacy', 'public') == 'public'");
    expect(rules).not.toContain("c.privacy != 'secret'");
  });

  test('offline queue preserves high priority', () => {
    const src = read('src/utils/OfflineQueue.js');
    expect(src).toContain('if (!Object.prototype.hasOwnProperty.call(PRIORITY_RANK, priority)) priority = \'medium\';');
  });

  test('call teardown releases the previous signaling document and terminal docs are not resurrected', () => {
    const screen = read('src/screens/CallScreen.jsx');
    const service = read('src/services/callService.js');
    expect(screen).toContain('const previousCallId = callIdRef.current;');
    expect(screen).toContain('.finishCall(previousCallId, user.uid, {');
    expect(screen).toContain('callIdRef.current = null;');
    expect(service).toContain("throw new Error('This call has already ended. Start a new call.');");
  });
});
