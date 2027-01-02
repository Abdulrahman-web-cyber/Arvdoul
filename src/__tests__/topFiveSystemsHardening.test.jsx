/**
 * src/__tests__/topFiveSystemsHardening.test.jsx
 *
 * End-to-end behavioral verification for the top 5 highest-impact Arvdoul systems:
 *   2. ProfileHeroSection live reactive Lite Mode / Adaptive Material
 *   3. useNavBadges singleton event dedup & CallScreen truthful WebRTC status + error recovery
 *   4. useSparksFeed isolated Zustand selectors (no whole-store re-renders on signedUrlCache/isPlaying)
 *   5. CoinsScreen single-fetch mount stability + WalletScreen 3DS helper forwarding
 *
 * @jest-environment jsdom
 */

import { useEffect, useRef } from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockNavigate = jest.fn();
const mockAuthUser = { uid: 'user_top5', displayName: 'Ada Lovelace', username: 'ada' };

const mockGetTotalUnreadCount = jest.fn(async () => 2);
const mockGetNotificationStats = jest.fn(async () => ({ stats: { unread: 3 } }));
const mockGetFriendRequests = jest.fn(async () => ({ requests: [] }));
const mockGetFollowRequests = jest.fn(async () => ({ requests: [] }));

const mockGetBalance = jest.fn(async () => 450);
const mockGetTxHistory = jest.fn(async () => ({ items: [], nextCursor: null }));
const mockGetSubStatus = jest.fn(async () => ({ success: true, active: false }));
const mockPurchaseCoins = jest.fn(async () => ({ success: true, coinsAdded: 500 }));
const mockGetPayoutSettings = jest.fn(async () => ({ status: 'disconnected' }));

const mockGetWalletOverview = jest.fn(async () => ({
  userId: 'user_top5',
  coins: 450,
  availableCoins: 450,
  pendingCoins: 0,
  totalEarned: 600,
  totalSpent: 150,
  level: 8,
  isCreator: true,
}));
const mockWalletTransactions = jest.fn(async () => []);
const mockConfirmCardPayment = jest.fn(async () => ({ paymentIntent: { status: 'succeeded' } }));

let subscribeCb = null;
const mockResolveCall = jest.fn(async () => ({
  participants: ['user_top5', 'peer_1'],
  peerId: 'peer_1',
  peer: { id: 'peer_1', name: 'Grace Hopper', avatar: null },
}));
const mockStartCall = jest.fn(async () => ({
  callId: 'call_123',
  iceServers: [],
  call: { turnConfigured: false, sfuConfigured: false },
}));
const mockEnsureCall = jest.fn(async () => 'call_123');
const mockSubscribeCall = jest.fn(async (_id, cb) => {
  subscribeCb = cb;
  return () => { subscribeCb = null; };
});
const mockCallService = {
  resolveCall: (...a) => mockResolveCall(...a),
  ensureCall: (...a) => mockEnsureCall(...a),
  startCall: (...a) => mockStartCall(...a),
  subscribe: (...a) => mockSubscribeCall(...a),
  subscribeToIce: jest.fn(async () => () => {}),
  getIceConfiguration: () => ({ iceServers: [] }),
  addIceCandidate: jest.fn(async () => {}),
  setOffer: jest.fn(async () => {}),
  setAnswer: jest.fn(async () => {}),
  respondToCall: jest.fn(async () => {}),
  updateCallSessionState: jest.fn(async () => {}),
  finishCall: jest.fn(async () => {}),
};

jest.mock('react-router-dom', () => {
  const actual = jest.requireActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

jest.mock('sonner', () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  },
}));

function mockAuthFactory() { return { __esModule: true, useAuth: () => ({ user: mockAuthUser }), useOptionalAuth: () => ({ user: mockAuthUser }) }; }
jest.mock('../context/AuthContext', () => mockAuthFactory());
jest.mock('../context/AuthContextValue.js', () => mockAuthFactory());
jest.unstable_mockModule('../context/AuthContextValue.js', () => mockAuthFactory());

function mockThemeFactory() { return { __esModule: true, useTheme: () => ({ theme: 'dark' }) }; }
jest.mock('../context/ThemeContext', () => mockThemeFactory());
jest.mock('@context/ThemeContext', () => mockThemeFactory());

jest.mock('../context/LayoutChromeContext.jsx', () => ({
  __esModule: true,
  useLayoutChrome: () => ({ hasTopAppBar: true }),
}));
jest.mock('../components/Shared/ConfirmProvider.jsx', () => ({
  __esModule: true,
  useConfirm: () => jest.fn(async () => true),
}));
jest.mock('../hooks/useFeatureFlag.js', () => ({
  __esModule: true,
  useFeatureFlag: () => true,
}));
jest.mock('../services/callableService.js', () => ({
  __esModule: true,
  FUNCTIONS: { GET_USER_BILLING_HISTORY: 'getUserBillingHistory' },
  callFunction: jest.fn(async () => ({ success: false })),
}));
jest.mock('../services/adMobService.js', () => ({
  __esModule: true,
  adMobService: {
    isWebAdSenseConfigured: () => false,
    isNativeAdMobConfigured: () => false,
    initialize: async () => false,
    getWebSlotId: () => '',
  },
  getAdNetworkConfig: () => null,
}));

function mockMessagesSvcFactory() {
  return {
    __esModule: true,
    getMessagingService: () => ({
      getTotalUnreadCount: (...args) => mockGetTotalUnreadCount(...args),
    }),
  };
}
function mockNotifSvcFactory() {
  return {
    __esModule: true,
    getNotificationsService: () => ({
      getNotificationStats: (...args) => mockGetNotificationStats(...args),
    }),
  };
}
function mockUserSvcFactory() {
  return {
    __esModule: true,
    getUserService: () => ({
      getFriendRequests: (...args) => mockGetFriendRequests(...args),
      getFollowRequests: (...args) => mockGetFollowRequests(...args),
    }),
    searchUsers: jest.fn(async () => []),
  };
}

jest.mock('../services/messagesService.js', () => mockMessagesSvcFactory());
jest.unstable_mockModule('../services/messagesService.js', () => mockMessagesSvcFactory());
jest.mock('../services/notificationsService.js', () => mockNotifSvcFactory());
jest.unstable_mockModule('../services/notificationsService.js', () => mockNotifSvcFactory());
jest.mock('../services/userService.js', () => mockUserSvcFactory());
jest.unstable_mockModule('../services/userService.js', () => mockUserSvcFactory());

function mockMonSvcFactory() {
  return {
    __esModule: true,
    getMonetizationService: () => ({
      getBalance: (...a) => mockGetBalance(...a),
      getTransactionHistory: (...a) => mockGetTxHistory(...a),
      getSubscriptionStatus: (...a) => mockGetSubStatus(...a),
      purchaseCoins: (...a) => mockPurchaseCoins(...a),
      getPayoutSettings: (...a) => mockGetPayoutSettings(...a),
    }),
  };
}
jest.mock('../services/monetizationService.js', () => mockMonSvcFactory());
jest.unstable_mockModule('../services/monetizationService.js', () => mockMonSvcFactory());
jest.mock('../services/monetizationService', () => mockMonSvcFactory());

jest.mock('../services/walletService', () => ({
  __esModule: true,
  default: {
    getWalletOverview: (...a) => mockGetWalletOverview(...a),
    getTransactions: (...a) => mockWalletTransactions(...a),
  },
}));

jest.mock('../components/Shared/PaymentModal', () => ({
  __esModule: true,
  default: ({ open, onConfirm }) =>
    open ? (
      <div role="dialog" aria-label="Mock Payment Modal">
        <button
          type="button"
          onClick={() => onConfirm('pm_sca_test', { confirmCardPayment: mockConfirmCardPayment })}
        >
          Pay With 3DS Helper
        </button>
      </div>
    ) : null,
}));

jest.mock('../services/callService', () => ({
  __esModule: true,
  CALL_STATUS: {
    RINGING: 'ringing',
    ACTIVE: 'active',
    ENDED: 'ended',
    REJECTED: 'rejected',
    CANCELLED: 'cancelled',
    TIMED_OUT: 'timed_out',
    MISSED: 'missed',
  },
  CALL_TERMINAL_STATES: ['ended', 'rejected', 'cancelled', 'timed_out', 'missed'],
  getCallService: () => mockCallService,
}));

function mockVideoSvcFactory() {
  return {
    __esModule: true,
    default: {
      getVideoFeed: jest.fn(async () => ({
        items: [{ id: 'vid_1', title: 'First Spark', authorId: 'creator_1', authorName: 'Grace' }],
        hasMore: false,
        nextCursor: null,
      })),
    },
  };
}
function mockFeedSvcFactory() {
  return {
    __esModule: true,
    default: {
      updateUserInterestVector: jest.fn(async () => {}),
    },
  };
}
function mockSparkInteractionsFactory() {
  return {
    __esModule: true,
    useSparkCreatorFollowMap: () => ({ followStates: new Map(), setCreatorFollowState: jest.fn() }),
    toggleSparkCreatorFollow: jest.fn(),
    toggleSparkLike: jest.fn(),
    toggleSparkSave: jest.fn(),
    shareSpark: jest.fn(),
  };
}
jest.mock('../services/videoService.js', () => mockVideoSvcFactory());
jest.unstable_mockModule('../services/videoService.js', () => mockVideoSvcFactory());
jest.mock('../services/feedService.js', () => mockFeedSvcFactory());
jest.unstable_mockModule('../services/feedService.js', () => mockFeedSvcFactory());
jest.mock('../hooks/useSparkInteractions.js', () => mockSparkInteractionsFactory());
jest.unstable_mockModule('../hooks/useSparkInteractions.js', () => mockSparkInteractionsFactory());

import { useSparksFeed } from '../hooks/useSparksFeed.js';
import { useVideoStore } from '../store/videoStore.js';
import { ProfileHeroSection } from '../components/profile/ProfileHeroSection.jsx';
import { setLiteModePreference } from '../utils/deviceCapabilities.js';
import CallScreen from '../screens/CallScreen.jsx';
import WalletScreen from '../screens/Economy/WalletScreen.jsx';
import CoinsScreen from '../screens/CoinsScreen.jsx';

let useNavBadges;
beforeAll(async () => {
  ({ useNavBadges } = await import('../hooks/useNavBadges.js'));
});

describe('Top 5 Arvdoul Systems End-to-End Hardening', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    setLiteModePreference(null);
    subscribeCb = null;
    useVideoStore.setState({
      videos: [],
      currentIndex: 0,
      loading: false,
      loadingMore: false,
      hasMore: true,
      nextCursor: null,
      isPlaying: false,
      notInterestedIds: [],
      signedUrlCache: {},
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    setLiteModePreference(null);
  });

  test('System 2 (ProfileHeroSection): updates data-lite reactively when Lite Mode toggles', () => {
    const profile = {
      id: 'user_top5',
      displayName: 'Ada Lovelace',
      username: 'ada',
      photoURL: '',
      bio: 'Mathematician',
    };
    const { container } = render(
      <MemoryRouter>
        <ProfileHeroSection profile={profile} isOwner capabilities={{ canViewLevel: true, canViewIdentity: true }} />
      </MemoryRouter>
    );

    const heroRoot = container.querySelector('.phs');
    expect(heroRoot).toBeTruthy();

    act(() => {
      setLiteModePreference(true);
    });
    expect(heroRoot.getAttribute('data-lite')).toBe('true');

    act(() => {
      setLiteModePreference(false);
    });
    expect(heroRoot.getAttribute('data-lite')).toBe('false');
  });

  test('System 3 (useNavBadges): dual mounted consumers deduplicate incoming notification events (+1, not +2)', async () => {
    function BadgeMirror({ testId }) {
      const counts = useNavBadges();
      return <span data-testid={testId}>{counts.notifications}</span>;
    }

    render(
      <>
        <BadgeMirror testId="topbar-badge" />
        <BadgeMirror testId="bottomnav-badge" />
      </>
    );

    await waitFor(() => {
      expect(screen.getByTestId('topbar-badge')).toHaveTextContent('3');
      expect(screen.getByTestId('bottomnav-badge')).toHaveTextContent('3');
    });

    mockGetNotificationStats.mockResolvedValue({ stats: { unread: 4 } });

    await act(async () => {
      window.dispatchEvent(new CustomEvent('arvdoul:notification-incoming', { detail: { delta: 1 } }));
    });

    await waitFor(() => {
      expect(screen.getByTestId('topbar-badge')).toHaveTextContent('4');
      expect(screen.getByTestId('bottomnav-badge')).toHaveTextContent('4');
    });
  });

  test('System 3 (CallScreen): stays Connecting until WebRTC pc.connectionState becomes connected, and offers actionable recovery on media error', async () => {
    Object.defineProperty(global.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockRejectedValue(new Error('Camera permission denied')),
      },
    });

    const originalHistoryLen = window.history.length;
    Object.defineProperty(window.history, 'length', { configurable: true, value: 1 });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/call/conv_42?type=video']}>
        <Routes>
          <Route path="/call/:conversationId" element={<CallScreen />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Camera permission denied');
    });
    expect(screen.getByRole('button', { name: /Try again/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Mute/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Camera off/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Switch camera/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Back to chat/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/messages/conv_42', { replace: true });
    unmount();

    Object.defineProperty(window.history, 'length', { configurable: true, value: originalHistoryLen });

    const fakeTrack = { kind: 'video', enabled: true, stop: jest.fn() };
    const fakeStream = { getTracks: () => [fakeTrack], getAudioTracks: () => [], getVideoTracks: () => [fakeTrack] };
    Object.defineProperty(global.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: jest.fn().mockResolvedValue(fakeStream) },
    });

    let mockPc = null;
    global.RTCPeerConnection = jest.fn(() => {
      mockPc = {
        connectionState: 'new',
        currentRemoteDescription: null,
        addTrack: jest.fn(),
        createOffer: jest.fn(async () => ({ type: 'offer', sdp: 'v=0' })),
        setLocalDescription: jest.fn(async () => {}),
        setRemoteDescription: jest.fn(async () => {
          mockPc.currentRemoteDescription = { type: 'answer' };
        }),
        getStats: jest.fn(async () => new Map()),
        close: jest.fn(),
      };
      return mockPc;
    });

    render(
      <MemoryRouter initialEntries={['/call/conv_42?type=video']}>
        <Routes>
          <Route path="/call/:conversationId" element={<CallScreen />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => expect(typeof subscribeCb).toBe('function'));

    await act(async () => {
      await subscribeCb({ status: 'ringing', answer: { type: 'answer', sdp: 'v=0' } });
    });

    expect(screen.queryByText('00:00')).toBeNull();
    expect(screen.getAllByText('Connecting…').length).toBeGreaterThan(0);

    act(() => {
      mockPc.connectionState = 'connected';
      mockPc.onconnectionstatechange?.();
    });

    await waitFor(() => {
      expect(screen.getByText('00:00')).toBeInTheDocument();
    });
  });

  test('System 4 (useSparksFeed): store updates to signedUrlCache and isPlaying do not re-render feed or mutate loadFeed identity', () => {
    const renderCount = { current: 0 };
    const loadFeedHistory = [];

    function SparksProbe() {
      const feed = useSparksFeed({ viewerUid: 'user_top5', mode: 'store' });
      const countRef = useRef(renderCount);
      countRef.current.current += 1;
      useEffect(() => {
        loadFeedHistory.push(feed.loadFeed);
      }, [feed.loadFeed]);
      return <span data-testid="sparks-count">{feed.items.length}</span>;
    }

    render(<SparksProbe />);
    const rendersAfterMount = renderCount.current;

    act(() => {
      useVideoStore.getState().setSignedUrl('vid_1', { url: 'https://cdn.arvdoul.test/v1.mp4' });
      useVideoStore.setState({ isPlaying: true });
    });

    expect(renderCount.current).toBe(rendersAfterMount);
    expect(loadFeedHistory.length).toBe(1);
  });

  test('System 5 (CoinsScreen & WalletScreen): CoinsScreen loads once per mount and WalletScreen forwards 3DS helpers without double fetch', async () => {
    const { unmount: unmountCoins } = render(
      <MemoryRouter>
        <CoinsScreen />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(mockGetBalance).toHaveBeenCalledTimes(1);
      expect(mockGetTxHistory).toHaveBeenCalledTimes(1);
      expect(mockGetSubStatus).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockGetBalance).toHaveBeenCalledTimes(1);
    expect(mockGetTxHistory).toHaveBeenCalledTimes(1);
    unmountCoins();

    mockGetWalletOverview.mockClear();
    render(
      <MemoryRouter>
        <WalletScreen />
      </MemoryRouter>
    );

    await waitFor(() => expect(mockGetWalletOverview).toHaveBeenCalledTimes(1));

    const acquireBtn = await screen.findByRole('button', { name: /Acquire Coins/i });
    fireEvent.click(acquireBtn);

    const confirmBtn = await screen.findByRole('button', { name: 'Pay With 3DS Helper' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockPurchaseCoins).toHaveBeenCalledWith(
        expect.any(String),
        'pm_sca_test',
        expect.objectContaining({ confirmCardPayment: mockConfirmCardPayment }),
        expect.any(String)
      );
      expect(mockGetWalletOverview).toHaveBeenCalledTimes(2);
    });
  });
});
