/**
 * Regression & integration coverage for:
 * 1. titleService cache invalidation & setActiveTitle guard
 * 2. levelSystemService.getLevelInfo returning total experience
 * 3. passportService masking activeTitle/primaryTitle when canViewTitles is false
 * 4. MainLayout hiding global chrome on /create-post and /edit/:postId while preserving #main-content
 * 5. CreatePost publish pipeline preserving typeData.video.url and storageService audio MIME parity
 */

import { jest } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockCallFunction = jest.fn();
const mockGetDoc = jest.fn();
const mockGetDocs = jest.fn();

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  __esModule: true,
  default: {},
  db: {},
  auth: { currentUser: { uid: 'viewer-1' } },
  storage: {},
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => ({ currentUser: { uid: 'viewer-1' } }),
  getMessagingInstance: async () => null,
  getStorageInstance: async () => ({}),
  getDatabaseInstance: async () => null,
}));

// AuthContext eagerly imports firebase/auth at module scope. Node 22's ESM
// linker can fail on the real @firebase/component graph when several lazy
// imports are linked concurrently; this suite does not exercise the real SDK.
jest.unstable_mockModule('firebase/auth', () => ({
  getAuth: () => ({ currentUser: { uid: 'viewer-1' } }),
  onAuthStateChanged: () => () => {},
  onIdTokenChanged: () => () => {},
  setPersistence: async () => {},
  browserLocalPersistence: {},
}));

jest.unstable_mockModule('firebase/firestore', () => ({
  getDoc: (...args) => mockGetDoc(...args),
  getDocs: (...args) => mockGetDocs(...args),
  addDoc: jest.fn(async () => ({ id: 'mock-id' })),
  setDoc: jest.fn(async () => {}),
  updateDoc: jest.fn(async () => {}),
  deleteDoc: jest.fn(async () => {}),
  runTransaction: jest.fn(async (_db, fn) => fn({ get: mockGetDoc, set: jest.fn(), update: jest.fn(), delete: jest.fn() })),
  writeBatch: jest.fn(() => ({ set: jest.fn(), update: jest.fn(), delete: jest.fn(), commit: jest.fn(async () => {}) })),
  doc: (_db, col, id) => ({ col, id }),
  collection: (_db, name) => ({ name }),
  collectionGroup: (_db, name) => ({ group: name }),
  query: (...args) => ({ args }),
  where: (...args) => ({ args }),
  limit: (n) => ({ n }),
  orderBy: (...args) => ({ args }),
  startAfter: (c) => ({ c }),
  startAt: (c) => ({ c }),
  documentId: () => '__name__',
  serverTimestamp: jest.fn(() => 'MOCK_TS'),
  increment: jest.fn((n) => n),
  arrayUnion: jest.fn((...items) => items),
  arrayRemove: jest.fn((...items) => items),
  deleteField: jest.fn(() => 'DELETE_FIELD'),
  onSnapshot: jest.fn(() => () => {}),
  getCountFromServer: jest.fn(async () => ({ data: () => ({ count: 0 }) })),
  Timestamp: { now: () => ({ toDate: () => new Date(), toMillis: () => Date.now() }), fromDate: (d) => d },
}));

jest.unstable_mockModule('../hooks/useNavBadges.js', () => ({
  __esModule: true,
  default: () => ({ messages: 0, notifications: 0, network: 0 }),
  useNavBadges: () => ({ messages: 0, notifications: 0, network: 0 }),
}));

jest.unstable_mockModule('../services/callableService.js', () => ({
  __esModule: true,
  FUNCTIONS: {
    CLAIM_TITLE: 'claimTitle',
    SET_ACTIVE_TITLE: 'setActiveTitle',
  },
  callFunction: (...args) => mockCallFunction(...args),
  fetchAdminStatus: jest.fn(async () => ({ isAdmin: false })),
  isCallableUnavailableError: (err) => String(err?.code || '').includes('not-found'),
}));

jest.unstable_mockModule('../services/authService.js', () => ({
  __esModule: true,
  getAuthService: () => ({
    getCurrentUser: () => ({ uid: 'u1', displayName: 'Ada', email: 'ada@arvdoul.test' }),
  }),
}));

jest.unstable_mockModule('../context/ThemeContext.jsx', () => ({
  __esModule: true,
  useTheme: () => ({ theme: 'dark', toggleTheme: jest.fn() }),
}));

jest.unstable_mockModule('../hooks/useScreenView.js', () => ({
  __esModule: true,
  default: () => {},
}));

jest.unstable_mockModule('../components/Navigation/RouteProgressBar.jsx', () => ({
  __esModule: true,
  UnifiedSyncProgressBar: () => <div data-testid="mock-progress-bar" />,
}));

let titleService;
let levelSystemService;
let passportService;
let MainLayout;
let AuthContext;
let storageService;
let executePostPublish;
let initialState;

beforeAll(async () => {
  ({ titleService } = await import('../services/titleService.js'));
  ({ levelSystemService } = await import('../services/levelSystemService.js'));
  ({ default: passportService } = await import('../services/passportService.js'));
  const mainLayoutMod = await import('../layouts/MainLayout.jsx');
  MainLayout = mainLayoutMod.default?.default || mainLayoutMod.default;
  ({ AuthContext } = await import('../context/AuthContext.jsx'));
  ({ default: storageService } = await import('../services/storageService.js'));
  ({ executePostPublish } = await import('../screens/CreatePost/postPublishPipeline.js'));
  ({ initialState } = await import('../screens/CreatePost/createPostReducer.js'));
});

describe('titleService cache invalidation and validation', () => {
  beforeEach(() => {
    titleService._cache.clear();
    mockCallFunction.mockReset();
    mockGetDoc.mockReset();
    mockGetDocs.mockReset();
  });

  test('claimTitle and setActiveTitle clear cached title lists after server mutations', async () => {
    titleService._cache.set('titles_u1', {
      at: Date.now(),
      data: [{ id: 'pioneer', unlocked: true }],
    });

    mockCallFunction.mockResolvedValue({ success: true, title: { id: 'duke', name: 'Duke / Duchess' } });

    await titleService.claimTitle('duke');
    expect(titleService._cache.size).toBe(0);

    titleService._cache.set('titles_u1', {
      at: Date.now(),
      data: [{ id: 'duke', unlocked: true }],
    });
    await titleService.setActiveTitle('duke');
    expect(titleService._cache.size).toBe(0);
  });

  test('setActiveTitle rejects empty titleId without hitting backend', async () => {
    await expect(titleService.setActiveTitle('')).rejects.toThrow(/required/i);
    expect(mockCallFunction).not.toHaveBeenCalled();
  });
});

describe('levelSystemService experience field parity', () => {
  beforeEach(() => {
    levelSystemService._cache.clear();
    mockGetDoc.mockReset();
  });

  test('getLevelInfo attaches exact experience total alongside level math', async () => {
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ experience: 1450 }),
    });

    const info = await levelSystemService.getLevelInfo('u-xp');
    expect(info.experience).toBe(1450);
    expect(info.level).toBeGreaterThanOrEqual(1);
    expect(typeof info.progress).toBe('number');
  });
});

describe('passportService title capability projection', () => {
  beforeEach(() => {
    // A real `QuerySnapshot` exposes `forEach`/`docs`; the social-graph spine reads
    // through `forEach`, so a bare `{ docs: [] }` made every relationship read throw
    // and fail open ("snap.forEach is not a function").
    mockGetDocs.mockResolvedValue({
      docs: [],
      empty: true,
      size: 0,
      forEach: (cb) => { for (const d of []) cb(d); },
    });
    mockGetDoc.mockResolvedValue({ exists: () => false, data: () => ({}) });
  });

  test('masks both primaryTitle and activeTitle when canViewTitles is false', async () => {
    const mockProfile = {
      uid: 'target-user',
      displayName: 'Tunde',
      username: 'tunde',
      level: 85,
      activeDaysCount: 180,
      verified: true,
      activeTitle: { id: 'king', name: 'King / Queen' },
      privacy: {
        titles: 'ONLY_ME',
      },
    };

    const passport = await passportService.getPassport('target-user', 'stranger-1', mockProfile);

    expect(passport).not.toBeNull();
    expect(passport.activeTitle).toBeNull();
    expect(passport.primaryTitle).toBeNull();
  });
});

describe('MainLayout Create Post chrome integration', () => {
  const authValue = {
    user: { uid: 'u1', displayName: 'Ada' },
    userProfile: { uid: 'u1', displayName: 'Ada', username: 'ada' },
    loading: false,
    authInitialized: true,
    signOut: jest.fn(),
  };

  test('renders TopAppBar, BottomNav, and DesktopNavRail on /create-post and /edit/:postId with #main-content clearance', async () => {
    const { container, unmount } = render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/create-post']}>
          <MainLayout>
            <div>Composer Content</div>
          </MainLayout>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    await waitFor(() => {
      expect(screen.getByText('Composer Content')).toBeInTheDocument();
    });
    expect(container.querySelector('header')).not.toBeNull();
    expect(container.querySelector('nav')).not.toBeNull();
    expect(container.querySelector('aside')).not.toBeNull();
    const createMain = document.getElementById('main-content');
    expect(createMain).not.toBeNull();
    expect(createMain.className).toContain('pb-24');
    unmount();

    const editRender = render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/edit/post-123']}>
          <MainLayout>
            <div>Edit Composer</div>
          </MainLayout>
        </MemoryRouter>
      </AuthContext.Provider>
    );
    expect(editRender.container.querySelector('header')).not.toBeNull();
    expect(editRender.container.querySelector('nav')).not.toBeNull();
    expect(editRender.container.querySelector('aside')).not.toBeNull();
    expect(document.getElementById('main-content')?.className).toContain('pb-24');
    editRender.unmount();

    const stdRender = render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/notifications']}>
          <MainLayout>
            <div>Standard Page</div>
          </MainLayout>
        </MemoryRouter>
      </AuthContext.Provider>
    );
    expect(stdRender.container.querySelector('header')).not.toBeNull();
    expect(stdRender.container.querySelector('nav')).not.toBeNull();
    expect(stdRender.container.querySelector('aside')).not.toBeNull();
    expect(document.getElementById('main-content')?.className).toContain('pb-24');
    stdRender.unmount();
  });
});

describe('CreatePost video & audio format validation', () => {
  test('storageService accepts M4A, FLAC, OPUS, MP3 audio formats used by CreateAudio studio', () => {
    const security = storageService.getSecurityService();
    const audioTypes = security.getAllowedFileTypes('AUDIO');
    expect(audioTypes).toEqual(
      expect.arrayContaining([
        'audio/mpeg',
        'audio/mp3',
        'audio/wav',
        'audio/ogg',
        'audio/webm',
        'audio/aac',
        'audio/mp4',
        'audio/x-m4a',
        'audio/m4a',
        'audio/flac',
        'audio/opus',
      ])
    );

    const validation = security.validateFile(
      new File(['audio-bytes'], 'voice_note.m4a', { type: 'audio/mp4' }),
      { allowedTypes: 'AUDIO' }
    );
    expect(validation.valid).toBe(true);
  });

  test('executePostPublish preserves video type when typeData.video.url is provided without mediaItems', async () => {
    const createPost = jest.fn(async () => ({ postId: 'vid-url-1' }));
    const clearUserCache = jest.fn();

    const res = await executePostPublish({
      current: {
        ...initialState,
        postType: 'video',
        content: 'My Spark clip',
        mediaItems: [],
        typeData: {
          ...initialState.typeData,
          video: {
            url: 'https://cdn.arvdoul.test/spark.mp4',
            duration: 18,
            subType: 'spark',
          },
        },
      },
      communityId: null,
      userSnapshot: { uid: 'u1', displayName: 'Ada', username: 'ada' },
      services: {
        firestore: { createPost },
        feed: { clearUserCache },
      },
      isOffline: false,
    });

    expect(res.status).toBe('published');
    expect(createPost).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'video',
        videoUrl: 'https://cdn.arvdoul.test/spark.mp4',
      })
    );
  });
});
