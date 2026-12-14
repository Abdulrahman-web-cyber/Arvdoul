// src/__tests__/shareUtils.test.js
import { jest } from '@jest/globals';
import { getProfileHandle, getProfileUrl, getPostUrl, shareProfile, copyToClipboard } from '../utils/shareUtils.js';

describe('shareUtils', () => {
  const originalNavigator = global.navigator;

  const setNavigator = (value) => {
    Object.defineProperty(globalThis, 'navigator', {
      value,
      configurable: true,
      writable: true,
    });
  };

  afterEach(() => {
    setNavigator(originalNavigator);
    jest.restoreAllMocks();
  });

  describe('getProfileHandle', () => {
    it('prefers a real username', () => {
      expect(getProfileHandle({ username: 'nova', uid: 'abc123' })).toBe('nova');
    });

    it('falls back to uid when the username is a generated placeholder', () => {
      expect(getProfileHandle({ username: 'user_abc123', uid: 'abc123' })).toBe('abc123');
      expect(getProfileHandle({ username: 'creator', uid: 'abc123' })).toBe('abc123');
    });

    it('falls back to id when no uid exists', () => {
      expect(getProfileHandle({ id: 'xyz789' })).toBe('xyz789');
    });

    it('returns an empty string for an empty profile', () => {
      expect(getProfileHandle({})).toBe('');
      expect(getProfileHandle(null)).toBe('');
    });
  });

  describe('getProfileUrl', () => {
    it('builds an absolute profile url from the username', () => {
      const url = getProfileUrl({ username: 'nova' });
      expect(url).toMatch(/^https?:\/\/.+\/profile\/nova$/);
    });
  });

  describe('shareProfile', () => {
    it('uses the native share sheet when available', async () => {
      const share = jest.fn().mockResolvedValue(undefined);
      setNavigator({ share });
      const result = await shareProfile({ username: 'nova' });
      expect(share).toHaveBeenCalledTimes(1);
      expect(result.shared).toBe(true);
      expect(result.copied).toBe(false);
    });

    it('reports user cancellation without copying', async () => {
      const abort = new Error('cancelled');
      abort.name = 'AbortError';
      setNavigator({ share: jest.fn().mockRejectedValue(abort), clipboard: { writeText: jest.fn() } });
      const result = await shareProfile({ username: 'nova' });
      expect(result.cancelled).toBe(true);
      expect(result.copied).toBe(false);
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    });

    it('copies to the clipboard when the share sheet is unavailable', async () => {
      const writeText = jest.fn().mockResolvedValue(undefined);
      setNavigator({ clipboard: { writeText } });
      const result = await shareProfile({ username: 'nova' });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(result.copied).toBe(true);
      expect(result.shared).toBe(false);
    });
  });

  describe('getPostUrl', () => {
    it('builds an encoded post detail link', () => {
      expect(getPostUrl('abc/def')).toMatch(/\/post\/abc%2Fdef$/);
    });

    it('routes a video to Sparks and prefers the canonical post id', () => {
      expect(getPostUrl('legacy', { isVideo: true, canonicalPostId: 'canonical' })).toMatch(/\/sparks\/canonical$/);
    });

    it('rejects a missing id instead of producing a dead link', () => {
      expect(() => getPostUrl('')).toThrow();
    });
  });

  describe('copyToClipboard', () => {
    it('rejects when no clipboard mechanism is available', async () => {
      setNavigator({});
      await expect(copyToClipboard('x')).rejects.toThrow();
    });

    it('falls back to execCommand when the async clipboard is denied', async () => {
      setNavigator({ clipboard: { writeText: jest.fn().mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) } });
      const execCommand = jest.fn().mockReturnValue(true);
      const originalExec = document.execCommand;
      document.execCommand = execCommand;
      try {
        await expect(copyToClipboard('link')).resolves.toBe(true);
        expect(execCommand).toHaveBeenCalledWith('copy');
      } finally {
        document.execCommand = originalExec;
      }
    });
  });

  describe('no shadow share links', () => {
    it('no source file hand-builds an absolute profile url', async () => {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const { fileURLToPath } = await import('node:url');
      const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

      const offenders = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (/\.(js|jsx)$/.test(entry.name) && full !== fileURLToPath(import.meta.url)) {
            const text = fs.readFileSync(full, 'utf8');
            // Absolute share URLs (origin + /profile/) must come from getProfileUrl.
            if (/origin\}\/profile\/|\$\{[^}]*origin[^}]*\}\/profile\//.test(text)) {
              offenders.push(path.relative(srcRoot, full));
            }
          }
        }
      };
      walk(srcRoot);
      expect(offenders).toEqual([]);
    });
  });
});