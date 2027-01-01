/**
 * N628-N631 — surfaces that existed only as unreachable service code.
 *
 * - Community channels: server + service complete, no screen ever called them.
 * - Community mutes: the write clobbered the sibling field and nothing honoured
 *   the flag, so it was a control that only persisted.
 * - Paid Sparks: `payPerView` + `purchaseVideoAccess` existed with no purchase
 *   path, so a viewer saw a bare "Payment required" dead end.
 * - Live analytics: `getUserLiveAnalytics` swallowed every failure into zeroed
 *   totals (a fabricated measurement) and had no caller.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('N628 · community channels are reachable from the app', () => {
  const component = read('src/components/Community/CommunityChannels.jsx');

  test('the community screen renders the channels surface for members', () => {
    const screen = read('src/screens/Community/CommunityDetailScreen.jsx');
    expect(screen).toMatch(/<CommunityChannels[\s\S]{0,160}communityId=\{communityId\}/);
    expect(screen).toMatch(/canManage=\{isAdmin\}/);
    expect(screen).toMatch(/activeTab === 'channels'/);
  });

  test('it reads and writes through the service, never the SDK', () => {
    expect(component).toMatch(/getCommunityChannels\(communityId\)/);
    expect(component).toMatch(/getChannelMessages\(communityId, channelId/);
    expect(component).toMatch(/sendChannelMessage\(communityId, activeChannelId/);
    expect(component).not.toMatch(/firebase\/firestore/);
  });

  test('history is paged with a cursor rather than read whole', () => {
    expect(component).toMatch(/beforeId/);
    expect(component).toMatch(/hasMore/);
  });
});

describe('N629 · a community mute stops delivery and never drops the sibling field', () => {
  const service = read('src/services/communityService.js');
  const muteCommunity = service.slice(
    service.indexOf('async toggleMuteCommunity('),
    service.indexOf('async toggleMuteChannel(')
  );
  const muteChannel = service.slice(
    service.indexOf('async toggleMuteChannel('),
    service.indexOf('async reportCommunity(')
  );

  test('muting the community preserves the muted channel list', () => {
    expect(muteCommunity).toMatch(/mutedChannels: current\.mutedChannels/);
  });

  test('muting a channel preserves the community-level mute', () => {
    expect(muteChannel).toMatch(/muted: state\.communityMuted/);
  });

  test('the announcement fan-out honours both mute levels', () => {
    const server = read('functions/communities.js');
    expect(server).toMatch(/settings\.communityMutes\?\.\[communityId\]/);
    expect(server).toMatch(/mutes\?\.muted === true\) return;/);
    expect(server).toMatch(/mutes\.mutedChannels\.includes\(channelId\)\) return;/);
  });

  test('the channels surface exposes the mute control', () => {
    expect(read('src/components/Community/CommunityChannels.jsx'))
      .toMatch(/aria-label=\{channelMuted \? 'Unmute channel' : 'Mute channel'\}/);
  });
});

describe('N630 · a paid Spark can actually be unlocked', () => {
  test('the paywall metadata read exists on the service and its singleton', () => {
    const service = read('src/services/videoService.js');
    expect(service).toMatch(/async getVideoPaywallInfo\(videoId\)/);
    expect(service).toMatch(/getVideoPaywallInfo: \(vid\) => getVideoService\(\)\.getVideoPaywallInfo\(vid\)/);
  });

  test('the screen turns the access refusal into a purchase control', () => {
    const screen = read('src/screens/VideoDetailScreen.jsx');
    expect(screen).toMatch(/err\?\.code === 'video\/access-denied'/);
    expect(screen).toMatch(/getVideoPaywallInfo\(videoId\)/);
    expect(screen).toMatch(/purchaseVideoAccess\(paywall\.id, paywall\.price\)/);
    expect(screen).toMatch(/Unlock for \$\{paywall\.price\} coins/);
  });
});

describe('N631 · live analytics are measured, bounded and surfaced', () => {
  const service = read('src/services/liveService.js');
  const fn = service.slice(
    service.indexOf('async getUserLiveAnalytics('),
    service.indexOf('  clearCache(streamId = null) {')
  );

  test('a failed read is not reported as zeros', () => {
    expect(fn).not.toMatch(/catch \(error\)/);
    expect(fn).not.toMatch(/totalStreams: 0,/);
    expect(fn).toMatch(/limit\(LIVE_CONFIG\.MAX_STREAM_READ\)/);
  });

  test('the creator dashboard renders it with an honest empty/error state', () => {
    const screen = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(screen).toMatch(/getUserLiveAnalytics\(currentUserId, 30\)/);
    expect(screen).toMatch(/No ended live streams in the last 30 days\./);
    expect(screen).toMatch(/liveError/);
  });

  test('the composite index the query needs is declared', () => {
    const indexes = JSON.parse(read('firestore.indexes.json'));
    const found = indexes.indexes.some((idx) => (
      idx.collectionGroup === 'live_streams'
      && JSON.stringify(idx.fields.map((f) => f.fieldPath)) === JSON.stringify(['userId', 'status', 'createdAt'])
    ));
    expect(found).toBe(true);
  });
});

describe('N638 · a community announcement opens the channel it came from', () => {
  const readFile = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the server stamps a deep link on the announcement notification', () => {
    const communities = readFile('functions/communities.js');
    expect(communities).toMatch(/actionUrl: `\/community\/\$\{communityId\}\?tab=channels&channel=\$\{channelId\}`/);
  });

  test('the inbox routes a community notification instead of ignoring the tap', () => {
    const screen = readFile('src/screens/NotificationsScreen.jsx');
    expect(screen).toMatch(/communityId: fn\.metadata\?\.communityId \|\| null/);
    expect(screen).toMatch(/notif\.communityId \|\| notif\.type\?\.startsWith\('community_'\)/);
  });

  test('the community screen honours the tab and channel query parameters', () => {
    const screen = readFile('src/screens/Community/CommunityDetailScreen.jsx');
    expect(screen).toMatch(/searchParams\.get\('tab'\)/);
    expect(screen).toMatch(/searchParams\.get\('channel'\)/);
    expect(screen).toMatch(/initialChannelId=\{deepLinkChannelId\}/);
    const channels = readFile('src/components/Community/CommunityChannels.jsx');
    expect(channels).toMatch(/if \(initialChannelId && list\.some\(\(c\) => c\.id === initialChannelId\)\) return initialChannelId;/);
  });
});

describe('N679 · the community-level mute is settable from the channels surface', () => {
  const component = read('src/components/Community/CommunityChannels.jsx');

  test('the channels surface calls the canonical toggle', () => {
    expect(component).toMatch(/communityService\.toggleMuteCommunity\(user\.uid, communityId, next\)/);
    expect(component).toMatch(/result\.communityMuted/);
  });

  test('the control is labelled and exposes its pressed state', () => {
    expect(component).toMatch(/aria-pressed=\{muteState\.communityMuted\}/);
    expect(component).toMatch(/Community muted/);
    expect(component).toMatch(/Mute community/);
  });

  test('the mute-state load failure is observed, not swallowed', () => {
    expect(component).toMatch(/logIgnored\('CommunityChannels\.loadMuteState'\)/);
  });
});

describe('N680 · a channel shows messages from other members without a reload', () => {
  const component = read('src/components/Community/CommunityChannels.jsx');
  const service = read('src/services/communityService.js');

  test('the service exposes a bounded, read-only channel subscription', () => {
    expect(service).toMatch(/async subscribeToChannelMessages\(communityId, channelId/);
    expect(service).toMatch(/const bounded = Math\.min\(100, Math\.max\(1, Number\(pageSize\) \|\| 40\)\);/);
    expect(service).toMatch(/orderBy\('createdAt', 'desc'\), limit\(bounded\)/);
    expect(service).toMatch(/onSnapshot\(\s*liveQuery/);
  });

  test('the listener has an error callback and the component releases it', () => {
    const sub = service.slice(service.indexOf('subscribeToChannelMessages('), service.indexOf('async sendChannelMessage('));
    expect(sub).toMatch(/logger\.warn\('Channel message subscription failed'/);
    expect(component).toMatch(/subscribeToChannelMessages\(communityId, activeChannelId/);
    expect(component).toMatch(/unsubscribe\?\.\(\)/);
  });

  test('live messages are merged by id so the sender does not see a duplicate', () => {
    expect(component).toMatch(/new Map\(previous\.map\(\(message\) => \[message\.id, message\]\)\)/);
    expect(component).toMatch(/byId\.set\(message\.id, message\)/);
  });

  test('a moderated message is removed from the live thread', () => {
    expect(component).toMatch(/message\.isDeleted === true\) byId\.delete\(message\.id\)/);
  });
});

describe('N684 — an owner can actually delete a community', () => {
  const settings = fs.readFileSync(
    path.join(process.cwd(), 'src/screens/Community/CommunitySettingsScreen.jsx'),
    'utf8'
  );

  test('the settings screen calls the canonical delete callable', () => {
    expect(settings).toMatch(/communityService\.deleteCommunity\(communityId/);
    expect(settings).toMatch(/navigate\('\/community'\)/);
  });

  test('the destructive control is owner-only and confirmed', () => {
    expect(settings).toMatch(/myRole === 'owner' && \(/);
    expect(settings).toMatch(/title: 'Delete this community\?'/);
    expect(settings).toMatch(/confirmText: 'Delete'/);
  });
});

describe('N685 — staff can moderate a channel message from the thread', () => {
  const component = fs.readFileSync(
    path.join(process.cwd(), 'src/components/Community/CommunityChannels.jsx'),
    'utf8'
  );

  test('pin and delete call the server-authoritative callable', () => {
    expect(component).toMatch(/moderateChannelMessage\(communityId, activeChannelId, message\.id, action\)/);
    expect(component).toMatch(/message\.isPinned \? 'unpin' : 'pin'/);
    expect(component).toMatch(/handleModerateMessage\(message, 'delete'\)/);
  });

  test('the controls are limited to staff or the author', () => {
    expect(component).toMatch(/canManage \|\| message\.senderId === user\?\.uid/);
  });
});
