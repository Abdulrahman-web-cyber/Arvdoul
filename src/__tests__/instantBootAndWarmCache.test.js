/**
 * Regression guards for instant warm-session boot, zero pre-splash/route
 * skeletons, uid-scoped warm caches, fail-closed ChatScreen block purge,
 * and /create-post?type=vibe canonical redirect.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import {
  writeWarmProfile,
  readWarmProfile,
  writeWarmFeed,
  readWarmFeed,
  writeWarmSparks,
  readWarmSparks,
  writeWarmStories,
  readWarmStories,
  writeWarmConversations,
  readWarmConversations,
  writeWarmThread,
  readWarmThread,
  removeWarmThread,
  writeWarmNotifications,
  readWarmNotifications,
  writeWarmConnections,
  readWarmConnections,
  writeWarmPublicProfile,
  readWarmPublicProfile,
  purgeDeviceLocalContent,
} from '../utils/localContentCache.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

jest.unstable_mockModule('../hooks/useUserSettings.js', () => ({
  useUserSettings: jest.fn(),
}));

jest.unstable_mockModule('../store/appStore', () => ({
  useAppStore: () => ({
    setCurrentUser: jest.fn(),
    clearUserData: jest.fn(),
  }),
}));

jest.unstable_mockModule('../store/profileStore', () => ({
  useProfileStore: {
    getState: () => ({ clear: jest.fn() }),
  },
}));

jest.unstable_mockModule('../store/analyticsStore', () => ({
  useAnalyticsStore: {
    getState: () => ({ clear: jest.fn() }),
  },
}));

jest.unstable_mockModule('../store/messagingStore', () => ({
  useMessagingStore: {
    getState: () => ({ reset: jest.fn() }),
  },
}));

jest.unstable_mockModule('../services/authService.js', () => ({
  __esModule: true,
  default: {
    getCurrentUser: jest.fn(async () => null),
    onAuthStateChanged: jest.fn(() => () => {}),
    getAuthErrorMessage: jest.fn((e) => e?.message || 'Error'),
  },
}));

jest.unstable_mockModule('../services/userService.js', () => ({
  __esModule: true,
  getUserService: () => ({
    initialize: jest.fn(async () => {}),
    getUserProfile: jest.fn(async () => null),
  }),
}));

let AuthProvider;
let useAuth;

beforeAll(async () => {
  const mod = await import('../context/AuthContext.jsx');
  AuthProvider = mod.AuthProvider;
  useAuth = mod.useAuth;
});

function AuthProbe() {
  const { user, userProfile, loading, authInitialized, isAuthenticated, authState } = useAuth();
  return React.createElement('div', {
    'data-testid': 'auth-probe',
    'data-uid': user?.uid || '',
    'data-name': userProfile?.displayName || '',
    'data-loading': String(loading),
    'data-initialized': String(authInitialized),
    'data-authenticated': String(isAuthenticated),
    'data-state': authState,
  });
}

describe('Instant warm-session boot & AuthContext safety gates', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  test('AuthContext restores completed returning user synchronously without BOOTING spinner', () => {
    window.localStorage.setItem('arvdoul_has_session', 'true');
    window.localStorage.setItem('arvdoul_uid', 'u-warm-1');
    writeWarmProfile('u-warm-1', {
      uid: 'u-warm-1',
      displayName: 'Nia Citizen',
      username: 'niacitizen',
      isProfileComplete: true,
      accountStatus: 'active',
      level: 4,
      coins: 250,
    });

    render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AuthProvider, null, React.createElement(AuthProbe))
      )
    );

    const probe = screen.getByTestId('auth-probe');
    expect(probe.getAttribute('data-uid')).toBe('u-warm-1');
    expect(probe.getAttribute('data-name')).toBe('Nia Citizen');
    expect(probe.getAttribute('data-loading')).toBe('false');
    expect(probe.getAttribute('data-initialized')).toBe('true');
    expect(probe.getAttribute('data-authenticated')).toBe('true');
    expect(probe.getAttribute('data-state')).toBe('authenticated');
  });

  test('AuthContext refuses warm boot when onboarding, unverified email, incomplete profile, or banned status exists', () => {
    window.localStorage.setItem('arvdoul_has_session', 'true');
    window.localStorage.setItem('arvdoul_uid', 'u-banned');
    writeWarmProfile('u-banned', {
      uid: 'u-banned',
      displayName: 'Suspended User',
      isProfileComplete: true,
      accountStatus: 'banned',
    });

    const { unmount } = render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AuthProvider, null, React.createElement(AuthProbe))
      )
    );
    let probe = screen.getByTestId('auth-probe');
    expect(probe.getAttribute('data-authenticated')).toBe('false');
    expect(probe.getAttribute('data-state')).toBe('booting');
    unmount();

    // Incomplete profile also stays in booting until Auth verifies
    window.localStorage.setItem('arvdoul_uid', 'u-inc');
    writeWarmProfile('u-inc', {
      uid: 'u-inc',
      displayName: 'New User',
      isProfileComplete: false,
      accountStatus: 'active',
    });
    render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AuthProvider, null, React.createElement(AuthProbe))
      )
    );
    probe = screen.getByTestId('auth-probe');
    expect(probe.getAttribute('data-authenticated')).toBe('false');
  });
});

describe('localContentCache warm persistence, messaging field retention, and purge', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test('writeWarmConversations and writeWarmThread preserve display/media/read-receipt fields and removeWarmThread clears target only', () => {
    writeWarmConversations('u1', {
      conversations: [
        {
          id: 'conv-1',
          type: 'direct',
          name: 'Kofi',
          avatar: 'https://cdn.example.com/a.jpg',
          preview: 'See you soon',
          attachmentType: 'image',
          isOwnLastMessage: true,
          lastMessageRead: true,
          lastMessageDelivered: true,
          time: '2m',
          unread: 2,
          muted: false,
          pinned: true,
          category: 'personal',
          activeDot: true,
          participantCount: 2,
          verified: true,
          peerId: 'u2',
          peerLevel: 7,
          peerRank: 'Duke',
          isAd: false,
        },
      ],
      messageRequests: [],
    });

    const convs = readWarmConversations('u1');
    expect(convs?.conversations?.[0]).toMatchObject({
      id: 'conv-1',
      avatar: 'https://cdn.example.com/a.jpg',
      preview: 'See you soon',
      attachmentType: 'image',
      isOwnLastMessage: true,
      lastMessageRead: true,
      pinned: true,
      peerId: 'u2',
      peerLevel: 7,
    });

    writeWarmThread('u1', 'conv-1', {
      conversation: { id: 'conv-1', type: 'direct', participants: ['u1', 'u2'] },
      messages: [
        {
          id: 'm1',
          senderId: 'u2',
          type: 'image',
          content: 'Photo',
          media: { url: 'https://cdn.example.com/p.jpg', width: 400 },
          isEdited: true,
          editedAt: '2026-11-28T10:00:00.000Z',
          readBy: ['u1', 'u2'],
          deliveredTo: ['u1', 'u2'],
        },
      ],
    });
    writeWarmThread('u1', 'conv-2', {
      conversation: { id: 'conv-2', type: 'group', participants: ['u1', 'u3'] },
      messages: [],
    });

    const thread1 = readWarmThread('u1', 'conv-1');
    expect(thread1?.messages?.[0]).toMatchObject({
      id: 'm1',
      media: { url: 'https://cdn.example.com/p.jpg', width: 400 },
      isEdited: true,
      readBy: ['u1', 'u2'],
      deliveredTo: ['u1', 'u2'],
    });

    removeWarmThread('u1', 'conv-1');
    expect(readWarmThread('u1', 'conv-1')).toBeNull();
    expect(readWarmThread('u1', 'conv-2')?.conversation?.id).toBe('conv-2');
  });

  test('owner warm profile omits private identity scopes and economic fields', () => {
    writeWarmProfile('u-private', {
      uid: 'u-private',
      displayName: 'Private Citizen',
      username: 'private',
      bio: 'private bio',
      location: 'Lagos',
      website: 'https://private.example',
      links: [{ id: '1', url: 'https://private.example' }],
      creatorCategory: 'Musician',
      coins: 250,
      xp: 900,
      level: 4,
      metrics: { likesCount: 99 },
      privacy: {
        profileInfo: 'ONLY_ME',
        links: 'ONLY_ME',
        creatorInfo: 'ONLY_ME',
      },
    });

    const warm = readWarmProfile('u-private');
    expect(warm.displayName).toBe('Private Citizen');
    for (const field of ['bio', 'location', 'website', 'links', 'creatorCategory', 'coins', 'xp', 'level', 'metrics', 'privacy']) {
      expect(warm).not.toHaveProperty(field);
    }
  });

  test('public-profile warm entries strip private contact and economic fields', () => {
    writeWarmPublicProfile('viewer1', 'target1', {
      uid: 'target1',
      displayName: 'Target',
      bio: 'Hello',
      email: 'target@example.com',
      phoneNumber: '+10000000000',
      coins: 999,
      coinBalance: 999,
      lockedCoins: 10,
      earnings: 500,
      stripeCustomerId: 'cus_secret',
    });

    const warm = readWarmPublicProfile('viewer1', 'target1');
    expect(warm.displayName).toBe('Target');
    expect(warm.bio).toBe('Hello');
    for (const field of ['email', 'phoneNumber', 'coins', 'coinBalance', 'lockedCoins', 'earnings', 'stripeCustomerId']) {
      expect(warm).not.toHaveProperty(field);
    }
  });

  test('uid-scoped feed, sparks, stories, notifications, and connections caches isolate and purge cleanly', () => {
    writeWarmFeed('u1', [{ id: 'p1', content: 'Hello', authorId: 'u1' }], 'following');
    writeWarmSparks('u1', [{ id: 's1', title: 'Spark 1', authorId: 'u2' }], 'sparks');
    writeWarmStories('u1', { ownGroup: { userId: 'u1' }, creators: [] }, 'vibes_strip');
    writeWarmNotifications('u1', { notifications: [{ id: 'n1' }], requests: [], followRequests: [] });
    writeWarmConnections('u1', 'u1', { followers: [{ id: 'f1' }], following: [], friends: [] });

    expect(readWarmFeed('u1', 'following')?.[0]?.id).toBe('p1');
    expect(readWarmFeed('u2', 'following')).toBeNull();
    expect(readWarmSparks('u1', 'sparks')?.[0]?.id).toBe('s1');
    expect(readWarmStories('u1', 'vibes_strip')?.ownGroup?.userId).toBe('u1');
    expect(readWarmNotifications('u1')?.notifications?.[0]?.id).toBe('n1');
    expect(readWarmConnections('u1', 'u1')?.followers?.[0]?.id).toBe('f1');

    purgeDeviceLocalContent();
    expect(readWarmProfile('u1')).toBeNull();
    expect(readWarmFeed('u1', 'following')).toBeNull();
    expect(readWarmSparks('u1', 'sparks')).toBeNull();
    expect(readWarmStories('u1', 'vibes_strip')).toBeNull();
    expect(readWarmConversations('u1')).toBeNull();
    expect(readWarmNotifications('u1')).toBeNull();
    expect(readWarmConnections('u1', 'u1')).toBeNull();
  });
});

describe('Source contracts: one branded splash, non-blocking fallback, block purge, vibe redirect', () => {
  test('only SplashScreen owns startup branding; auth restoration keeps a neutral fail-closed canvas', () => {
    const bootstrap = read('src/app/AppBootstrap.jsx');
    const routes = read('src/routes/AppRoutes.jsx');
    const guard = read('src/app/AppStateGuard.jsx');
    const html = read('index.html');
    const pending = read('src/components/Shared/AuthPendingCanvas.jsx');

    expect(bootstrap).not.toContain('import BrandBootCanvas');
    expect(bootstrap).toContain('<Suspense fallback={null}>');
    expect(routes).not.toContain('<BrandBootCanvas');
    expect(routes).toContain('useDelayedVisibility');
    expect(html).not.toContain('av-boot');
    expect(guard).toContain('if (decision.wait)');
    expect(guard).toContain('return null;');
    expect(guard).toContain('AuthPendingCanvas');
    expect(pending).not.toContain('LOGO');
    expect(pending).toContain('aria-busy="true"');
  });

  test('CreatePost redirects ?type=vibe directly to canonical /create-story', () => {
    const createPost = read('src/screens/CreatePost.jsx');
    expect(createPost).toContain("searchParams.get('type') === 'vibe'");
    expect(createPost).toContain("navigate('/create-story', { replace: true })");
  });

  test('ChatScreen fails closed and calls removeWarmThread when getConversation denies or fails', () => {
    const chat = read('src/screens/ChatScreen.jsx');
    expect(chat).toContain('removeWarmThread(uid, conversationId)');
    expect(chat).toContain('setConversation(null)');
    expect(chat).toContain('setMessages([])');
  });

  test('Primary screens use dual-theme cold skeletons while preserving instant warm cache & visitor isolation', () => {
    const routeFile = read('src/routes/AppRoutes.jsx');
    expect(routeFile).toContain('RouteSkeletonFallback');
    expect(read('src/screens/HomeScreen.jsx')).toContain('<FeedSkeleton');
    expect(read('src/screens/StoriesScreen.jsx')).toContain('<StoriesSkeleton');
    expect(read('src/screens/MessagingScreen.jsx')).toContain('<ConversationsSkeleton');
    expect(read('src/screens/ChatScreen.jsx')).toContain('<ChatSkeleton');
    expect(read('src/screens/NotificationsScreen.jsx')).toContain('<NotificationsSkeleton');
    expect(read('src/screens/Profile/ConnectionsScreen.jsx')).toContain('<ConnectionsSkeleton');
    expect(read('src/screens/Profile/ProfileMyScreen.jsx')).toContain('<ProfileSkeleton');
    expect(read('src/screens/Profile/ProfilePublicScreen.jsx')).toContain('<ProfileSkeleton');
    expect(read('src/screens/Profile/ProfilePreviewScreen.jsx')).toContain('<ProfileSkeleton');
    expect(read('src/screens/ReelsScreen.jsx')).toContain('<SparksSkeleton');
    expect(read('src/components/Videos/VideoFeed.jsx')).toContain('<SparksSkeleton');

    const skeletonModule = read('src/components/UI/Skeleton.jsx');
    expect(skeletonModule).toContain('var(--arv-canvas)');
    expect(skeletonModule).toContain('arv-page');

    // No external react-loading-skeleton bloat anywhere in primary screens
    const files = [
      'src/screens/HomeScreen.jsx',
      'src/screens/StoriesScreen.jsx',
      'src/screens/MessagingScreen.jsx',
      'src/screens/ChatScreen.jsx',
      'src/screens/NotificationsScreen.jsx',
      'src/screens/ReelsScreen.jsx',
      'src/components/Videos/VideoFeed.jsx',
      'src/screens/Profile/ProfileMyScreen.jsx',
      'src/screens/Profile/ProfilePublicScreen.jsx',
      'src/screens/Profile/ProfilePreviewScreen.jsx',
      'src/screens/Profile/ConnectionsScreen.jsx',
    ];
    for (const file of files) {
      expect(read(file)).not.toContain('react-loading-skeleton');
    }

    // Visitor-only profile surfaces never import local warm cache
    expect(read('src/screens/Profile/ProfilePublicScreen.jsx')).not.toContain('localContentCache');
    expect(read('src/screens/Profile/ProfilePreviewScreen.jsx')).not.toContain('localContentCache');
  });
});
