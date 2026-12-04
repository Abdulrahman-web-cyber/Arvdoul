import React from 'react';
import { jest } from '@jest/globals';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

jest.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({ user: { uid: 'viewer-1', displayName: 'Viewer' } }),
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

jest.mock('../utils/Logger.js', () => {
  class Logger {
    constructor() {}
    debug() {} info() {} warn() {} error() {} fatal() {}
  }
  return {
    Logger,
    logger: new Logger(),
    setCorrelationId: jest.fn(),
    getCorrelationId: jest.fn(),
  };
});

import {
  tokenizeRichText,
  extractHashtags,
  extractMentions,
  resolveHandlesToUsers,
  mergeTaggedUsers,
} from '../utils/entityParser.js';
import { RichText } from '../components/Shared/RichText.jsx';
import { writeWarmProfile, readWarmProfile } from '../utils/localContentCache.js';
import ProfileFeedGrid from '../components/profile/ProfileFeedGrid.jsx';
import ProfileAbout from '../components/profile/ProfileAbout.jsx';
import { ProfileSkeleton, ProfileContentSkeleton } from '../components/UI/Skeleton.jsx';

describe('entityParser - @mentions, #hashtags, and safe URLs', () => {
  test('tokenizes mentions (including dotted handles), hashtags, and URLs cleanly without matching emails', () => {
    const input = 'Hi @jane.doe, email me@example.com or check #Arvdoul_2026! Visit https://arvdoul.com/test.';
    const tokens = tokenizeRichText(input);

    const mentions = tokens.filter((t) => t.type === 'mention').map((t) => t.value);
    const hashtags = tokens.filter((t) => t.type === 'hashtag').map((t) => t.value);
    const urls = tokens.filter((t) => t.type === 'url').map((t) => t.value);

    expect(mentions).toEqual(['jane.doe']);
    expect(hashtags).toEqual(['arvdoul_2026']);
    expect(urls).toEqual(['https://arvdoul.com/test']);
  });

  test('ignores path mentions inside URLs and trims trailing dots from mentions', () => {
    const input = 'Shoutout @alex. Look at https://example.com/@not_a_mention and #Design.';
    expect(extractMentions(input)).toEqual(['alex']);
    expect(extractHashtags(input)).toEqual(['design']);
  });

  test('deduplicates and merges explicit + inline tags and mentions', () => {
    expect(extractHashtags('Building #Arvdoul #design', ['#Design', 'future'])).toEqual([
      'design',
      'future',
      'arvdoul',
    ]);
    expect(extractMentions('With @Sam.K and @alex', ['@sam.k', 'maya'])).toEqual([
      'sam.k',
      'maya',
      'alex',
    ]);
  });

  test('resolves handles via usernames/{handle} point reads and merges taggedUsers excluding author', async () => {
    const docFn = jest.fn((_db, col, id) => ({ col, id }));
    const getDocFn = jest.fn(async (ref) => {
      if (ref.id === 'jane.doe') {
        return { exists: () => true, data: () => ({ uid: 'uid-jane', displayName: 'Jane' }) };
      }
      if (ref.id === 'author') {
        return { exists: () => true, data: () => ({ uid: 'uid-author', displayName: 'Author' }) };
      }
      return { exists: () => false, data: () => null };
    });

    const resolved = await resolveHandlesToUsers(['@Jane.Doe', '@author', '@missing'], {
      excludeUid: 'uid-author',
      firestore: {},
      docFn,
      getDocFn,
      userService: { getUserByUsername: async () => null },
    });

    expect(resolved).toHaveLength(1);
    expect(resolved[0].uid).toBe('uid-jane');

    const merged = mergeTaggedUsers(resolved, [{ uid: 'uid-collab' }, 'uid-author'], ['uid-jane'], 'uid-author');
    expect(merged).toEqual(['uid-jane', 'uid-collab']);
  });
});

describe('RichText - safe interactive entity rendering', () => {
  test('renders mentions, hashtags, and https links safely without dangerouslySetInnerHTML', () => {
    const onNavigate = jest.fn();
    const { container } = render(
      <MemoryRouter>
        <RichText
          text="Meet @jane.doe at #ArvdoulSummit https://arvdoul.com and javascript:alert(1)"
          onNavigate={onNavigate}
        />
      </MemoryRouter>
    );

    expect(container.querySelector('[dangerouslysetinnerhtml]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '@jane.doe' }));
    expect(onNavigate).toHaveBeenCalledWith('/profile/jane.doe');

    fireEvent.click(screen.getByRole('button', { name: '#ArvdoulSummit' }));
    expect(onNavigate).toHaveBeenCalledWith('/search?q=%23arvdoulsummit');

    const safeLink = screen.getByRole('link', { name: 'https://arvdoul.com' });
    expect(safeLink).toHaveAttribute('href', 'https://arvdoul.com');
    expect(safeLink).toHaveAttribute('rel', 'noopener noreferrer');

    expect(screen.queryByRole('link', { name: /javascript:/i })).toBeNull();
  });
});

describe('Bio warm cache persistence & explicit clearing', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test('preserves explicit bio, location, and website clears as empty strings', () => {
    writeWarmProfile('user-bio-1', {
      uid: 'user-bio-1',
      displayName: 'Test Citizen',
      username: 'citizen',
      bio: 'Creator of #Arvdoul',
      location: 'Lagos',
      website: 'https://arvdoul.com',
    });

    let warm = readWarmProfile('user-bio-1');
    expect(warm.bio).toBe('Creator of #Arvdoul');
    expect(warm.location).toBe('Lagos');
    expect(warm.website).toBe('https://arvdoul.com');

    writeWarmProfile('user-bio-1', {
      uid: 'user-bio-1',
      displayName: 'Test Citizen',
      username: 'citizen',
      bio: '',
      location: '',
      website: '',
    });

    warm = readWarmProfile('user-bio-1');
    expect(warm.bio).toBe('');
    expect(warm.location).toBe('');
    expect(warm.website).toBe('');
  });
});

describe('Post entity helpers & ProfileFeedGrid Tagged tab', () => {
  let firestoreService;
  let extractMergedHashtags;

  beforeAll(async () => {
    ({ firestoreService } = await import('../services/firestoreService.js'));
    ({ extractMergedHashtags } = await import('../screens/CreatePost/postPublishPipeline.js'));
  });

  beforeEach(() => {
    jest.spyOn(firestoreService, 'getLikedPostIds').mockResolvedValue(new Set(['tagged-1']));
    jest.spyOn(firestoreService, 'getSavedPostIds').mockResolvedValue(new Set());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('extractMergedHashtags and firestoreService entity extractors normalize tags and mentions consistently', () => {
    expect(extractMergedHashtags('Hello #World #Arvdoul', ['Music', '#world'])).toEqual([
      'music',
      'world',
      'arvdoul',
    ]);
    expect(firestoreService.extractMentions('Shoutout @Alice.K and @bob')).toEqual(['alice.k', 'bob']);
    expect(firestoreService.extractHashtags('Building #Arvdoul #Social')).toEqual(['arvdoul', 'social']);
  });

  test('ProfileFeedGrid Tagged tab merges taggedPosts and authored tagged posts without duplicates and hydrates likes', async () => {
    const ownedTagged = {
      id: 'tagged-1',
      type: 'photo',
      content: 'Mentioned @targetUser #Launch',
      media: ['https://cdn.example.com/a.jpg'],
      taggedUsers: ['target-uid'],
      likes: 4,
    };
    const externalTagged = {
      id: 'tagged-2',
      type: 'photo',
      content: 'Collab with @targetUser',
      media: ['https://cdn.example.com/b.jpg'],
      taggedUsers: ['target-uid'],
      likes: 9,
    };

    render(
      <MemoryRouter>
        <ProfileFeedGrid
          posts={[ownedTagged]}
          taggedPosts={[ownedTagged, externalTagged]}
          activeTab="tagged"
          viewMode="masonry"
          profile={{ uid: 'target-uid', displayName: 'Target' }}
        />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('like-button-tagged-1')).toHaveAttribute('aria-pressed', 'true');
    });
    expect(screen.getAllByTestId('like-button-tagged-1')).toHaveLength(1);
    expect(screen.getByTestId('like-button-tagged-2')).toBeInTheDocument();
  });

  test('ProfileSkeleton and ProfileContentSkeleton render portrait hero and tab skeletons cleanly', () => {
    const { rerender, container } = render(<ProfileSkeleton isDark={true} />);
    const heroLoader = screen.getByLabelText('Loading profile');
    expect(heroLoader).toHaveAttribute('aria-busy', 'true');
    expect(container.firstChild.className).toContain('#03071B');

    rerender(<ProfileSkeleton isDark={false} />);
    expect(container.firstChild.className).toContain('#F6F8FC');

    const { container: contentContainer } = render(
      <ProfileContentSkeleton isDark={true} activeTab="posts" viewMode="grid" />
    );
    expect(contentContainer.firstChild).toBeTruthy();
  });

  test('ProfileAbout renders clickable @mentions and #hashtags inside bio via RichText', () => {
    render(
      <MemoryRouter>
        <ProfileAbout
          profile={{
            uid: 'u-bio-2',
            displayName: 'Nadia',
            bio: 'Designing #Arvdoul with @sam.k',
          }}
          isOwner={false}
        />
      </MemoryRouter>
    );

    expect(screen.getByRole('button', { name: '#Arvdoul' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '@sam.k' })).toBeInTheDocument();
  });

  test('extractSanitizedContent serializes TipTap userMention and hashtagMention nodes', async () => {
    const { extractSanitizedContent } = await import('../screens/CreatePost/postPublishPipeline.js');
    const json = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Collab with ' },
            { type: 'userMention', attrs: { id: 'uid-alex', label: 'alex.m' } },
            { type: 'text', text: ' for ' },
            { type: 'hashtagMention', attrs: { id: 'launch2026', label: 'launch2026' } },
          ],
        },
      ],
    };
    const out = extractSanitizedContent('', json);
    expect(out.effectiveText).toContain('@alex.m');
    expect(out.effectiveText).toContain('#launch2026');
  });
});
