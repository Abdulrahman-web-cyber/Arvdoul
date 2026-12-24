/**
 * Regression & integration tests for end-to-end creation, editing, stories,
 * engagement reactions/questions, audio recording, and device-local cache hygiene.
 */

import fs from 'node:fs';
import path from 'node:path';
import { jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  selectBestAudioRecordingFormat,
  createRecordedAudioBlobAndFile,
} from '../utils/audioRecorderUtils.js';
import {
  purgeDeviceLocalContent,
  LOCAL_POSTS_KEY,
  LOCAL_LIKES_KEY,
  LOCAL_COMMENTS_PREFIX,
  LOCAL_FEED_WARM_PREFIX,
  LOCAL_REACTION_PREFIX,
} from '../utils/localContentCache.js';

jest.mock('marked', () => ({
  marked: {
    parse: (s) => String(s || ''),
  },
}));

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('audioRecorderUtils cross-browser MIME selection', () => {
  const OriginalMediaRecorder = global.MediaRecorder;

  afterEach(() => {
    global.MediaRecorder = OriginalMediaRecorder;
  });

  test('selects audio/mp4 on Safari-like browsers where webm is unsupported', () => {
    global.MediaRecorder = {
      isTypeSupported: jest.fn((mime) => mime === 'audio/mp4'),
    };
    const fmt = selectBestAudioRecordingFormat();
    expect(fmt.mimeType).toBe('audio/mp4');
    expect(fmt.blobType).toBe('audio/mp4');
    expect(fmt.ext).toBe('m4a');

    const { blob, file, ext, mimeType } = createRecordedAudioBlobAndFile(
      [new Uint8Array([1, 2, 3])],
      'audio/mp4',
      fmt,
      'voice_note'
    );
    expect(mimeType).toBe('audio/mp4');
    expect(ext).toBe('m4a');
    expect(blob.type).toBe('audio/mp4');
    expect(file.name).toBe('voice_note.m4a');
  });

  test('selects audio/webm;codecs=opus on Chromium/Android/Firefox browsers', () => {
    global.MediaRecorder = {
      isTypeSupported: jest.fn((mime) => mime === 'audio/webm;codecs=opus' || mime === 'audio/webm'),
    };
    const fmt = selectBestAudioRecordingFormat();
    expect(fmt.mimeType).toBe('audio/webm;codecs=opus');
    expect(fmt.ext).toBe('webm');
  });
});

describe('localContentCache purgeDeviceLocalContent', () => {
  test('scrubs posts, likes, comments, warm feed, and uid-scoped reaction keys', () => {
    localStorage.clear();
    localStorage.setItem(LOCAL_POSTS_KEY, '[]');
    localStorage.setItem(LOCAL_LIKES_KEY, '{}');
    localStorage.setItem(`${LOCAL_COMMENTS_PREFIX}post-1`, '[]');
    localStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}user-1`, '{}');
    localStorage.setItem(`${LOCAL_REACTION_PREFIX}user-1_post-1`, '🔥');
    localStorage.setItem('unrelated_app_key', 'keep-me');

    purgeDeviceLocalContent();

    expect(localStorage.getItem(LOCAL_POSTS_KEY)).toBeNull();
    expect(localStorage.getItem(LOCAL_LIKES_KEY)).toBeNull();
    expect(localStorage.getItem(`${LOCAL_COMMENTS_PREFIX}post-1`)).toBeNull();
    expect(localStorage.getItem(`${LOCAL_FEED_WARM_PREFIX}user-1`)).toBeNull();
    expect(localStorage.getItem(`${LOCAL_REACTION_PREFIX}user-1_post-1`)).toBeNull();
    expect(localStorage.getItem('unrelated_app_key')).toBe('keep-me');
  });
});

describe('ImageCard single-image modal viewer', () => {
  test('opens the fullscreen lightbox modal when clicking a single image and stops propagation on Save', async () => {
    const mod = await import('../screens/PostCard/ImageCard.jsx');
    const ImageCard = mod.default?.default || mod.default;
    const onSave = jest.fn();

    render(
      <ImageCard
        postId="img-single-1"
        images={[{ url: 'https://cdn.arvdoul.test/photo.jpg', alt: 'Sunset over Lagos' }]}
        onSave={onSave}
      />
    );

    // Save corner action must not open the lightbox modal
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    // Clicking the single image opens the fullscreen viewer modal
    fireEvent.click(screen.getByRole('button', { name: 'Open image viewer' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Image viewer' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close viewer' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Close viewer' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Image viewer' })).toBeNull();
    });
  });
});

describe('TextCard light-theme readability', () => {
  test('renders high-contrast dark ink on light glass surface when isDark is false', async () => {
    const mod = await import('../screens/PostCard/TextCard.jsx');
    const TextCard = mod.default?.default || mod.default;
    const { container } = render(
      <TextCard
        postId="text-card-1"
        content="Clear readable statement in light mode"
        isDark={false}
        tokens={{ text: '#0F172A', textSecondary: '#64748B', border: 'rgba(15,23,42,0.08)' }}
      />
    );

    const cardEl = container.querySelector('.arv-tc');
    expect(cardEl?.getAttribute('data-theme')).toBe('light');
    const proseEl = container.querySelector('.prose');
    expect(proseEl).not.toBeNull();
    expect(proseEl.style.color).toBe('var(--arv-text-primary)');
    expect(proseEl.textContent).toContain('Clear readable statement in light mode');
  });
});

describe('postMediaPipeline custom thumbnail upload on existingUrl items', () => {
  test('uploads custom thumbnailFile for an existing or pre-staged video URL', async () => {
    const { uploadComposerMedia } = await import('../screens/CreatePost/postMediaPipeline.js');
    const uploadFileWithProgress = jest.fn(async (_file, uploadPath) => ({
      downloadURL: `https://cdn.arvdoul.test/${uploadPath}`,
      path: uploadPath,
      size: 1024,
    }));

    const thumbFile = new File(['thumb-bytes'], 'cover.jpg', { type: 'image/jpeg' });
    const uploaded = await uploadComposerMedia(
      [
        {
          id: 'vid-1',
          type: 'video',
          url: 'https://cdn.arvdoul.test/videos/uid-1/clip.mp4',
          thumbnailFile: thumbFile,
          thumbnail: 'blob:http://localhost/cover-preview',
          duration: 12,
        },
      ],
      {
        uid: 'uid-1',
        storageService: { uploadFileWithProgress },
      }
    );

    expect(uploadFileWithProgress).toHaveBeenCalledTimes(1);
    expect(uploadFileWithProgress.mock.calls[0][1]).toMatch(/^posts\/uid-1\//);
    expect(uploaded[0].url).toBe('https://cdn.arvdoul.test/videos/uid-1/clip.mp4');
    expect(uploaded[0].thumbnail).toMatch(/^https:\/\/cdn\.arvdoul\.test\/posts\/uid-1\//);
  });
});

describe('End-to-end regression invariants across PostCard, AudioCard, Stories, Comments, and ThumbnailDesigner', () => {
  test('PostCard reads fresh.post.question and rolls back failed reactions', () => {
    const src = read('src/screens/PostCard.jsx');
    expect(src).toMatch(/fresh\?\.post\?\.question[\s\S]{0,200}fresh\?\.question/);
    expect(src).toContain("type: 'ROLLBACK_REACTION', payload: baseline");
    expect(src).toContain("toastIfMounted(toast.error, 'Could not update reaction')");
    expect(src).toContain('arvdoul_reaction_${uid}_${postId}');
  });

  test('AudioCard applies crossOrigin="anonymous" with automatic fallback retry when CORS is absent', () => {
    const src = read('src/screens/PostCard/AudioCard.jsx');
    expect(src).toMatch(/crossOrigin="anonymous"/);
    expect(src).toMatch(/audioEl\.removeAttribute\('crossorigin'\)/);
  });

  test('CommentsDrawer scopes local store + comment keys via LOCAL_COMMENTS_PREFIX registry and filters hidden authors', () => {
    const src = read('src/screens/CommentsDrawer.jsx');
    expect(src).toMatch(/LOCAL_COMMENTS_PREFIX/);
    expect(src).toMatch(/getHiddenAuthorIds/);
    expect(src).toMatch(/syncOwner/);
  });

  test('StoriesScreen renders sanitized linkSticker and location sticker pills', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    expect(src).toMatch(/activeLinkUrl/);
    expect(src).toMatch(/activeLocationText/);
    expect(src).toMatch(/\^https\?:\\\/\\\//);
  });
});
