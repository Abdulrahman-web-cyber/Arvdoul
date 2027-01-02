/**
 * ARVDOUL USER SETTINGS SERVICE — real persistence
 *
 * The settings screen previously kept toggles in local useState: they reset
 * on every visit and never reached the server. This service makes settings
 * a real system:
 *
 *  - Typed DEFAULT_SETTINGS merged with the user's Firestore doc
 *    (`users/{uid}.settings`) - missing keys fall back to defaults
 *  - getSettings(): local cache → Firestore, realtime subscription support
 *  - updateSetting(path, value): optimistic local update + Firestore write
 *    (merge), offline ops go through the offline queue with idempotency
 *  - clearApplicationCache(): REAL cache clearing - localStorage (preserving
 *    auth/session), IndexedDB (all arvdoul databases), CacheManager
 *  - Fully unit-tested with a mocked Firestore layer
 */

import { logIgnored } from '../utils/logIgnored.js';
import { logger } from '../utils/Logger.js';
import { QUEUE_DB } from '../utils/OfflineQueue.js';
import { cacheManager } from '../utils/CacheManager.js';
import { countersManager } from '../utils/CountersManager.js';
import {
  readWarmSettings,
  writeWarmSettings,
  removeWarmSettings,
} from '../utils/localContentCache.js';

export const SETTINGS_NAMESPACE = 'settings';

export const DEFAULT_SETTINGS = Object.freeze({
  notifications: {
    push: true,
    soundFx: true,
    directMessages: true,
    messagePreview: true,
    groupMessages: true,
    mentions: true,
    likes: true,
    followers: true,
    communityAnnouncements: true,
    communityActivity: true,
    callNotifications: true,
    giftNotifications: true,
    creatorRequests: true,
    royalAnnouncements: true,
    eventNotifications: true,
  },
  privacy: {
    // Profile visibility (`isPrivate`) lives on the user profile, not here.
    allowDMs: 'everyone', // 'everyone' | 'friends' | 'none'
    whoCanCall: 'everyone', // 'everyone' | 'friends' | 'followers' | 'none'
    whoCanAddToGroups: 'everyone', // 'everyone' | 'friends' | 'followers' | 'none'
    whoCanSendGifts: 'everyone', // 'everyone' | 'friends' | 'none'
    // Crash reports and usage metrics. Read by useUserSettings, which enables
    // or disables metricsService and crashReportingService for the session.
    shareUsageData: true,
  },
  playback: {
    autoPlayVideos: true,
  },
  appearance: {
    reduceMotion: false,
    language: 'en',
  },
  vibes: {
    autoArchive: true,
    whoCanReact: 'everyone',
    whoCanReply: 'everyone',
    whoCanShare: 'followers',
    whoCanSendGifts: 'everyone',
    showReactionDetails: true,
    showViewingActivity: true,
    vibeNotifications: true,
    giftNotifications: true,
  },
  messaging: {
    enterToSend: true,
    mediaAutoDownload: 'always', // 'always' | 'wifi' | 'never'
  },
});

/** Deep-merge defaults so a partial/stale settings doc never breaks the UI. */
export function mergeSettings(stored) {
  if (!stored || typeof stored !== 'object') {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }
  const out = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  for (const [group, values] of Object.entries(stored)) {
    if (out[group] && typeof values === 'object' && values !== null) {
      out[group] = { ...out[group], ...values };
    }
  }
  return out;
}

/** Pure: read a dotted path (e.g. 'privacy.allowDMs') from settings. */
export function getSettingAt(settings, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), settings);
}

/** Pure: write a dotted path into a fresh settings object (immutable). */
export function setSettingAt(settings, path, value) {
  const keys = path.split('.');
  const clone = JSON.parse(JSON.stringify(settings));
  let node = clone;
  for (let i = 0; i < keys.length - 1; i++) {
    if (!node[keys[i]] || typeof node[keys[i]] !== 'object') node[keys[i]] = {};
    node = node[keys[i]];
  }
  node[keys[keys.length - 1]] = value;
  return clone;
}

const CACHE_TTL = 60_000;

class SettingsService {
  constructor() {
    this._cache = new Map(); // userId -> { settings, at }
  }

  _cacheKey(userId) {
    return `${SETTINGS_NAMESPACE}:${userId}`;
  }

  async _settingsRef(userId) {
    const { getFirestoreInstance } = await import('../firebase/firebase.js');
    const fstore = await import('firebase/firestore');
    const db = await getFirestoreInstance();
    return { db, fstore, ref: fstore.doc(db, 'users', userId) };
  }

  /** Reads the user's settings doc and merges with defaults (cached 60s). */
  async getSettings(userId) {
    if (!userId) return mergeSettings(null);
    const cached = this._cache.get(this._cacheKey(userId));
    if (cached && Date.now() - cached.at < CACHE_TTL) return cached.settings;

    try {
      const { fstore, ref } = await this._settingsRef(userId);
      const snap = await fstore.getDoc(ref);
      const stored = snap.exists() ? snap.data().settings : null;
      const settings = mergeSettings(stored);
      this._cache.set(this._cacheKey(userId), { settings, at: Date.now() });
      writeWarmSettings(userId, settings);
      return settings;
    } catch (err) {
      logger.warn('[Settings] Load failed - returning cached/defaults:', { error: err.message });
      return this.getCachedSettings(userId);
    }
  }

  /**
   * Synchronous read of the cached settings (warm local cache or defaults before first load).
   * Lets components that gate rendering on a preference — e.g. feed autoplay or SettingsScreen —
   * render immediately without a per-render Firestore round trip.
   */
  getCachedSettings(userId) {
    if (!userId) return mergeSettings(null);
    const mem = this._cache.get(this._cacheKey(userId))?.settings;
    if (mem) return mem;
    const warm = readWarmSettings(userId);
    if (warm) {
      const merged = mergeSettings(warm);
      this._cache.set(this._cacheKey(userId), { settings: merged, at: Date.now() - Math.floor(CACHE_TTL / 2) });
      return merged;
    }
    return mergeSettings(null);
  }

  /**
   * Updates a single setting (dotted path) with optimistic local state and
   * a Firestore merge write. Offline writes queue for retry.
   * @returns {Promise<{success: boolean, settings: Object, offlineQueued?: boolean}>}
   */
  async updateSetting(userId, path, value) {
    if (!userId) throw new Error('SETTINGS_NO_USER: userId is required');

    // Optimistic local update (single source of truth for this session)
    const current = this._cache.get(this._cacheKey(userId))?.settings || this.getCachedSettings(userId);
    const updated = setSettingAt(current, path, value);
    this._cache.set(this._cacheKey(userId), { settings: updated, at: Date.now() });
    writeWarmSettings(userId, updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arvdoul:settings_updated', { detail: { userId, settings: updated } }));
    }

    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (isOffline) {
      try {
        const { offlineQueue } = await import('../utils/OfflineQueue.js');
        await offlineQueue.enqueue({
          type: 'settings.update',
          payload: { userId, path, value },
          idempotencyKey: `settings_${userId}_${path}`,
          ownerUid: userId,
        });
        return { success: true, settings: updated, offlineQueued: true };
      } catch (err) {
        logger.warn('[Settings] Offline queue unavailable:', { error: err.message });
        // The write is only in memory; claiming `offlineQueued: true` promised a
        // durable queue entry that does not exist. Roll back and surface the
        // failure so the caller's optimistic state is reverted.
        this._cache.set(this._cacheKey(userId), { settings: current, at: Date.now() });
        throw new Error(`SETTINGS_OFFLINE_QUEUE_FAILED: ${err.message}`);
      }
    }

    try {
      const { fstore, ref, db } = await this._settingsRef(userId);
      // Write only the changed branch. Replacing the whole `settings` map with
      // this session's cached copy lets a second device's concurrent change be
      // silently erased; `merge: true` deep-merges maps.
      await fstore.setDoc(ref, { settings: setSettingAt({}, path, value) }, { merge: true });
      if (path.startsWith('notifications.')) {
        const key = path.slice('notifications.'.length);
        await fstore.setDoc(
          fstore.doc(db, 'user_settings', userId),
          { notificationPreferences: { [key]: value } },
          { merge: true }
        ).catch((syncErr) => {
          logger.warn('[Settings] notificationPreferences sync skipped:', { error: syncErr?.message, key });
        });
      }
      return { success: true, settings: updated };
    } catch (err) {
      // Roll back the optimistic update so the UI never lies.
      this._cache.set(this._cacheKey(userId), { settings: current, at: Date.now() });
      writeWarmSettings(userId, current);
      logger.error('[Settings] Persist failed - rolled back:', { error: err.message, path });
      throw new Error(`SETTINGS_SAVE_FAILED: ${err.message}`);
    }
  }

  /** Batch update (e.g. reset to defaults). */
  async replaceSettings(userId, settings) {
    const merged = mergeSettings(settings);
    const previous = this._cache.get(this._cacheKey(userId))?.settings || this.getCachedSettings(userId);
    this._cache.set(this._cacheKey(userId), { settings: merged, at: Date.now() });
    writeWarmSettings(userId, merged);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arvdoul:settings_updated', { detail: { userId, settings: merged } }));
    }
    try {
      const { fstore, ref, db } = await this._settingsRef(userId);
      await fstore.setDoc(ref, { settings: merged }, { merge: true });
      if (merged?.notifications) {
        await fstore.setDoc(
          fstore.doc(db, 'user_settings', userId),
          { notificationPreferences: merged.notifications },
          { merge: true }
        ).catch((syncErr) => {
          logger.warn('[Settings] notificationPreferences replace sync skipped:', { error: syncErr?.message });
        });
      }
      return { success: true, settings: merged };
    } catch (err) {
      this._cache.set(this._cacheKey(userId), { settings: previous, at: Date.now() });
      writeWarmSettings(userId, previous);
      throw new Error(`SETTINGS_SAVE_FAILED: ${err.message}`);
    }
  }


  /**
   * REAL application cache clearing:
   *  - localStorage entries (auth/session keys preserved)
   *  - all IndexedDB databases created by the app (offline queue, caches)
   *  - in-memory CacheManager
   * @returns {Promise<{success: boolean, cleared: string[]}>}
   */
  async clearApplicationCache({
    preserveKeys = ['arvdoul_locale'],
    // Pending writes and drafts are user data, not cache. Deleting the offline
    // queue or a draft DB here silently discarded messages/posts the user had
    // already composed (and could never be recovered).
    preserveDatabases = [
      QUEUE_DB,
      'arvdoul_story_queue',
      'arvdoul_create_post_v6',
      'arvdoul_vibe_drafts',
      'arvdoul_comments_offline_v63',
    ],
  } = {}) {
    const cleared = [];
    const preservedDbNames = new Set(preserveDatabases);

    // 1. localStorage (preserve auth/session/locale)
    try {
      const preserved = new Set([
        'auth_token',
        'user_session',
        'arvdoul_locale',
        'arvdoul_has_session',
        'arvdoul_uid',
        'uid',
        'arvdoul_device_id',
        ...preserveKeys,
      ]);
      Object.keys(localStorage).forEach((key) => {
        if (!preserved.has(key)) {
          localStorage.removeItem(key);
          cleared.push(`localStorage:${key}`);
        }
      });
    } catch (err) {
      logger.warn('[Settings] localStorage clear failed:', { error: err.message });
    }

    // 2. IndexedDB (offline queue + L3 app caches — never delete Firebase Auth or Firestore persistence DBs)
    try {
      if (typeof indexedDB !== 'undefined' && indexedDB.databases) {
        const dbs = await indexedDB.databases();
        await Promise.all(
          dbs
            .filter((db) => db?.name &&
              !preservedDbNames.has(db.name) &&
              !/^firebase|^firestore/i.test(db.name))
            .map(
              (db) =>
                new Promise((resolve) => {
                  const req = indexedDB.deleteDatabase(db.name);
                  req.onsuccess = () => {
                    cleared.push(`indexeddb:${db.name}`);
                    resolve();
                  };
                  req.onerror = () => resolve();
                  req.onblocked = () => resolve();
                })
            )
        );
      }
    } catch (err) {
      logger.warn('[Settings] IndexedDB clear failed:', { error: err.message });
    }

    // 3. In-memory and counter caches
    try {
      cacheManager.clear();
      cleared.push('memory:cacheManager');
    } catch (error) { logIgnored('src/services/settingsService.js:334')(error);
      /* noop */
    }
    try {
      countersManager.clearCache?.();
      cleared.push('memory:countersManager');
    } catch (error) { logIgnored('src/services/settingsService.js:341')(error);
      /* noop */
    }
    try {
      const { clearMediaCache } = await import('../utils/mediaCache.js');
      clearMediaCache();
      cleared.push('memory:mediaCache');
    } catch (error) { logIgnored('src/services/settingsService.js:348')(error);
      /* noop */
    }

    return { success: true, cleared };
  }

  invalidate(userId) {
    this._cache.delete(this._cacheKey(userId));
    removeWarmSettings(userId);
  }
}

export const settingsService = new SettingsService();
export default settingsService;
