// src/utils/chatThemes.js
import { logIgnored } from './logIgnored.js';
import { brandHexRgba, brandRgba, tokens } from '../design-system/tokens';
import { logger } from './Logger.js';

export const CHAT_THEME_EVENT = 'arvdoul:chat_theme_change';

const brandBlueRgba = (alpha) => brandHexRgba(tokens.color.brand.blue, alpha);
const brandIndigoRgba = (alpha) => brandHexRgba(tokens.color.brand.indigo, alpha);

export const CHAT_THEMES = [
  {
    id: 'default',
    name: 'Adaptive Default',
    description: 'Matches your Arvdoul theme cleanly',
    previewGradient: `linear-gradient(135deg, ${brandRgba(0.28)}, ${brandBlueRgba(0.28)})`,
    darkSurface: '',
    lightSurface: '',
    fullBleedDark: '',
    fullBleedLight: '',
  },
  {
    id: 'aurora',
    name: 'Midnight Aurora',
    description: 'Luminous violet-to-cobalt radial glow',
    previewGradient: 'linear-gradient(135deg, #2D0B59 0%, #101A4B 55%, #063970 100%)',
    darkSurface: `radial-gradient(circle at 12% 16%, ${brandRgba(0.26)}, transparent 48%), radial-gradient(circle at 88% 82%, ${brandBlueRgba(0.24)}, transparent 50%), linear-gradient(160deg, #070A24 0%, #0D1036 52%, #041938 100%)`,
    lightSurface: `radial-gradient(circle at 12% 16%, ${brandRgba(0.14)}, transparent 48%), radial-gradient(circle at 88% 82%, ${brandBlueRgba(0.14)}, transparent 50%), linear-gradient(160deg, #F6F4FF 0%, #EEF2FF 52%, #E8F3FF 100%)`,
  },
  {
    id: 'ocean',
    name: 'Ocean Pulse',
    description: 'Deep-sea slate and cerulean mist',
    previewGradient: `linear-gradient(135deg, #06283D 0%, #0A4D68 55%, ${tokens.color.brand.blue} 100%)`,
    darkSurface: `radial-gradient(circle at 82% 14%, rgba(6, 182, 212, 0.24), transparent 48%), radial-gradient(circle at 14% 86%, ${brandBlueRgba(0.22)}, transparent 50%), linear-gradient(165deg, #031526 0%, #07273E 55%, #041D35 100%)`,
    lightSurface: `radial-gradient(circle at 82% 14%, rgba(6, 182, 212, 0.16), transparent 48%), radial-gradient(circle at 14% 86%, ${brandBlueRgba(0.14)}, transparent 50%), linear-gradient(165deg, #ECFAFF 0%, #E6F4FE 55%, #EDF6FF 100%)`,
  },
  {
    id: 'velvet',
    name: 'Emerald Velvet',
    description: 'Botanical jade and calm teal',
    previewGradient: `linear-gradient(135deg, #052E2B 0%, #065F46 55%, ${tokens.color.semantic.success} 100%)`,
    darkSurface: 'radial-gradient(circle at 18% 18%, rgba(16, 185, 129, 0.22), transparent 50%), radial-gradient(circle at 84% 82%, rgba(20, 184, 166, 0.18), transparent 48%), linear-gradient(160deg, #021C1A 0%, #052B25 54%, #041D22 100%)',
    lightSurface: 'radial-gradient(circle at 18% 18%, rgba(16, 185, 129, 0.14), transparent 50%), radial-gradient(circle at 84% 82%, rgba(20, 184, 166, 0.12), transparent 48%), linear-gradient(160deg, #ECFDF5 0%, #E6F9F2 54%, #EDFDF9 100%)',
  },
  {
    id: 'dusk',
    name: 'Rose Dusk',
    description: 'Warm twilight plum and crimson sheen',
    previewGradient: 'linear-gradient(135deg, #3B0764 0%, #881337 55%, #EA580C 100%)',
    darkSurface: `radial-gradient(circle at 20% 16%, rgba(244, 63, 94, 0.22), transparent 48%), radial-gradient(circle at 84% 82%, ${brandRgba(0.20)}, transparent 50%), linear-gradient(160deg, #1B071C 0%, #2A0A22 52%, #190B24 100%)`,
    lightSurface: `radial-gradient(circle at 20% 16%, rgba(244, 63, 94, 0.13), transparent 48%), radial-gradient(circle at 84% 82%, ${brandRgba(0.12)}, transparent 50%), linear-gradient(160deg, #FFF1F4 0%, #FDEEF5 52%, #FFF5EE 100%)`,
  },
  {
    id: 'nebula',
    name: 'Royal Indigo',
    description: 'Signature deep-space indigo luminosity',
    previewGradient: `linear-gradient(135deg, #1E1B4B 0%, ${tokens.color.brand.indigo} 60%, ${tokens.color.brand.blue} 100%)`,
    darkSurface: `radial-gradient(circle at 50% 8%, ${brandIndigoRgba(0.26)}, transparent 54%), radial-gradient(circle at 85% 90%, ${brandBlueRgba(0.18)}, transparent 46%), linear-gradient(180deg, #060926 0%, #090D34 55%, #040821 100%)`,
    lightSurface: `radial-gradient(circle at 50% 8%, ${brandIndigoRgba(0.14)}, transparent 54%), radial-gradient(circle at 85% 90%, ${brandBlueRgba(0.11)}, transparent 46%), linear-gradient(180deg, #F2F3FF 0%, #EAEEFF 55%, #F5F7FF 100%)`,
  },
  {
    id: 'sunset',
    name: 'Amber Horizon',
    description: 'Golden-hour warmth and soft copper haze',
    previewGradient: 'linear-gradient(135deg, #451A03 0%, var(--arv-warning-light) 52%, ${tokens.color.semantic.warning} 100%)',
    darkSurface: 'radial-gradient(circle at 78% 18%, rgba(245, 158, 11, 0.22), transparent 50%), radial-gradient(circle at 18% 84%, rgba(234, 88, 12, 0.16), transparent 48%), linear-gradient(165deg, #160D05 0%, #241407 52%, #130B0A 100%)',
    lightSurface: 'radial-gradient(circle at 78% 18%, rgba(245, 158, 11, 0.15), transparent 50%), radial-gradient(circle at 18% 84%, rgba(234, 88, 12, 0.11), transparent 48%), linear-gradient(165deg, #FFFBEB 0%, #FEF3C7 52%, #FFF7ED 100%)',
  },
  {
    id: 'obsidian',
    name: 'Obsidian Silk',
    description: 'Velvety graphite with crisp silver sheen',
    previewGradient: 'linear-gradient(135deg, #090D16 0%, #1E293B 55%, #334155 100%)',
    darkSurface: 'radial-gradient(circle at 50% 0%, rgba(148, 163, 184, 0.14), transparent 52%), linear-gradient(180deg, #050811 0%, #0D1322 55%, #070B16 100%)',
    lightSurface: 'radial-gradient(circle at 50% 0%, rgba(100, 116, 139, 0.10), transparent 52%), linear-gradient(180deg, #F1F5F9 0%, #E2E8F0 55%, #F8FAFC 100%)',
  },
  {
    id: 'nordic',
    name: 'Frost Sky',
    description: 'Crisp glacier blue and alpine clarity',
    previewGradient: 'linear-gradient(135deg, #0C4A6E 0%, #0284C7 55%, #38BDF8 100%)',
    darkSurface: 'radial-gradient(circle at 22% 20%, rgba(56, 189, 248, 0.20), transparent 50%), radial-gradient(circle at 80% 80%, rgba(99, 102, 241, 0.14), transparent 48%), linear-gradient(160deg, #041322 0%, #071E34 55%, #041224 100%)',
    lightSurface: 'radial-gradient(circle at 22% 20%, rgba(56, 189, 248, 0.16), transparent 50%), radial-gradient(circle at 80% 80%, rgba(99, 102, 241, 0.10), transparent 48%), linear-gradient(160deg, #F0F9FF 0%, #E0F2FE 55%, #EFF6FF 100%)',
  },
  {
    id: 'minimal',
    name: 'Minimal Matte',
    description: 'Distraction-free architectural matte surface',
    previewGradient: 'linear-gradient(135deg, #0F172A 0%, #1E293B 100%)',
    darkSurface: 'linear-gradient(180deg, rgba(255,255,255,0.035) 0%, rgba(255,255,255,0.01) 100%)',
    lightSurface: 'linear-gradient(180deg, rgba(15,23,42,0.035) 0%, rgba(15,23,42,0.01) 100%)',
  },
];

function themeStorageKey(uid, conversationId) {
  return `arvdoul:chat_theme:${uid || 'anon'}:${conversationId}`;
}

function wallpaperStorageKey(uid, conversationId) {
  return `arvdoul:chat_wallpaper:${uid || 'anon'}:${conversationId}`;
}

export function getChatThemePreset(themeId) {
  return CHAT_THEMES.find((t) => t.id === themeId) || CHAT_THEMES[0];
}

function sanitizeCustomWallpaper(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.imageUrl !== 'string' || !raw.imageUrl.trim()) {
    return null;
  }
  const url = raw.imageUrl.trim();
  if (!/^https?:\/\/|^blob:|^data:image\//i.test(url)) return null;
  const dimNum = Number(raw.dimOpacity);
  const blurNum = Number(raw.blurPx);
  return {
    imageUrl: url,
    storagePath: typeof raw.storagePath === 'string' && raw.storagePath.trim() ? raw.storagePath.trim() : null,
    dimOpacity: Number.isFinite(dimNum) ? Math.min(0.75, Math.max(0, dimNum)) : 0.32,
    blurPx: Number.isFinite(blurNum) ? Math.min(16, Math.max(0, Math.round(blurNum))) : 0,
    name: typeof raw.name === 'string' ? raw.name.slice(0, 120) : 'Custom Wallpaper',
    active: raw.active !== false,
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

function emitThemeChange(uid, conversationId, payload = {}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(CHAT_THEME_EVENT, {
      detail: {
        uid: uid || 'anon',
        conversationId,
        ...payload,
      },
    })
  );
}

async function persistThemeConfigToCloud(uid, conversationId, { themeId, customWallpaper }) {
  if (!uid || !conversationId || typeof window === 'undefined') return;
  try {
    const [{ doc, setDoc, serverTimestamp }, { db }] = await Promise.all([
      import('firebase/firestore'),
      import('../firebase/firebase.js'),
    ]);
    if (!db) return;
    await setDoc(
      doc(db, 'users', uid, 'chat_themes', conversationId),
      {
        conversationId,
        themeId: themeId || 'default',
        customWallpaper: customWallpaper
          ? {
              imageUrl: customWallpaper.imageUrl,
              storagePath: customWallpaper.storagePath || null,
              dimOpacity: customWallpaper.dimOpacity,
              blurPx: customWallpaper.blurPx,
              name: customWallpaper.name || 'Custom Wallpaper',
              active: customWallpaper.active !== false,
              updatedAt: customWallpaper.updatedAt || Date.now(),
            }
          : null,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    // Non-fatal: localStorage remains immediate source of truth on device.
    logger.debug('Chat theme cloud persist failed', { error: err?.message });
  }
}

export async function syncConversationThemeFromCloud(uid, conversationId) {
  if (!uid || !conversationId || typeof window === 'undefined') {
    return getConversationThemeConfig(uid, conversationId);
  }
  try {
    const [{ doc, getDoc }, { db }] = await Promise.all([
      import('firebase/firestore'),
      import('../firebase/firebase.js'),
    ]);
    if (!db) return getConversationThemeConfig(uid, conversationId);
    const snap = await getDoc(doc(db, 'users', uid, 'chat_themes', conversationId));
    if (!snap.exists()) return getConversationThemeConfig(uid, conversationId);
    const data = snap.data() || {};
    const validTheme = CHAT_THEMES.some((t) => t.id === data.themeId) ? data.themeId : 'default';
    const remoteWallpaper = sanitizeCustomWallpaper(data.customWallpaper);

    if (validTheme === 'default') {
      window.localStorage.removeItem(themeStorageKey(uid, conversationId));
    } else {
      window.localStorage.setItem(themeStorageKey(uid, conversationId), validTheme);
    }

    if (remoteWallpaper) {
      window.localStorage.setItem(wallpaperStorageKey(uid, conversationId), JSON.stringify(remoteWallpaper));
    } else {
      window.localStorage.removeItem(wallpaperStorageKey(uid, conversationId));
    }

    const config = getConversationThemeConfig(uid, conversationId);
    emitThemeChange(uid, conversationId, {
      themeId: config.themeId,
      customWallpaper: config.customWallpaper,
    });
    return config;
  } catch {
    return getConversationThemeConfig(uid, conversationId);
  }
}

export function getConversationThemeId(uid, conversationId) {
  if (!conversationId || typeof window === 'undefined') return 'default';
  try {
    const raw = window.localStorage.getItem(themeStorageKey(uid, conversationId));
    return CHAT_THEMES.some((t) => t.id === raw) ? raw : 'default';
  } catch {
    return 'default';
  }
}

export function getConversationCustomWallpaper(uid, conversationId) {
  if (!conversationId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(wallpaperStorageKey(uid, conversationId));
    if (!raw) return null;
    return sanitizeCustomWallpaper(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function getConversationThemeConfig(uid, conversationId) {
  const themeId = getConversationThemeId(uid, conversationId);
  const preset = getChatThemePreset(themeId);
  const customWallpaper = getConversationCustomWallpaper(uid, conversationId);
  const hasCustomWallpaper = Boolean(customWallpaper?.imageUrl && customWallpaper?.active !== false);
  return {
    themeId,
    preset,
    customWallpaper,
    hasCustomWallpaper,
    dimOpacity: customWallpaper?.dimOpacity ?? 0.32,
    blurPx: customWallpaper?.blurPx ?? 0,
  };
}

export function setConversationThemeId(uid, conversationId, themeId, options = {}) {
  if (!conversationId || typeof window === 'undefined') return 'default';
  const valid = CHAT_THEMES.some((t) => t.id === themeId) ? themeId : 'default';
  let nextWallpaper = getConversationCustomWallpaper(uid, conversationId);
  try {
    if (valid === 'default') {
      window.localStorage.removeItem(themeStorageKey(uid, conversationId));
    } else {
      window.localStorage.setItem(themeStorageKey(uid, conversationId), valid);
    }
    if (nextWallpaper && options.keepCustomActive !== true) {
      nextWallpaper = { ...nextWallpaper, active: false, updatedAt: Date.now() };
      window.localStorage.setItem(wallpaperStorageKey(uid, conversationId), JSON.stringify(nextWallpaper));
    }
    emitThemeChange(uid, conversationId, { themeId: valid, customWallpaper: nextWallpaper });
    if (uid && uid !== 'anon') {
      void persistThemeConfigToCloud(uid, conversationId, { themeId: valid, customWallpaper: nextWallpaper });
    }
  } catch (error) { logIgnored('src/utils/chatThemes.js:266')(error);
    // Ignore storage quota issues
  }
  return valid;
}

export function setConversationCustomWallpaper(uid, conversationId, wallpaperInput) {
  if (!conversationId || typeof window === 'undefined') return null;
  const sanitized = sanitizeCustomWallpaper({ ...wallpaperInput, active: true, updatedAt: Date.now() });
  if (!sanitized) return null;
  const themeId = getConversationThemeId(uid, conversationId);
  try {
    window.localStorage.setItem(wallpaperStorageKey(uid, conversationId), JSON.stringify(sanitized));
    emitThemeChange(uid, conversationId, { themeId, customWallpaper: sanitized });
    if (uid && uid !== 'anon') {
      void persistThemeConfigToCloud(uid, conversationId, { themeId, customWallpaper: sanitized });
    }
  } catch (error) { logIgnored('src/utils/chatThemes.js:283')(error);
    // Ignore quota issues
  }
  return sanitized;
}

export function updateConversationWallpaperOptions(uid, conversationId, patch = {}) {
  if (!conversationId || typeof window === 'undefined') return null;
  const current = getConversationCustomWallpaper(uid, conversationId);
  if (!current) return null;
  const next = sanitizeCustomWallpaper({
    ...current,
    ...(patch.dimOpacity !== undefined ? { dimOpacity: patch.dimOpacity } : {}),
    ...(patch.blurPx !== undefined ? { blurPx: patch.blurPx } : {}),
    ...(patch.active !== undefined ? { active: patch.active } : {}),
    updatedAt: Date.now(),
  });
  if (!next) return null;
  const themeId = getConversationThemeId(uid, conversationId);
  try {
    window.localStorage.setItem(wallpaperStorageKey(uid, conversationId), JSON.stringify(next));
    emitThemeChange(uid, conversationId, { themeId, customWallpaper: next });
    if (uid && uid !== 'anon') {
      void persistThemeConfigToCloud(uid, conversationId, { themeId, customWallpaper: next });
    }
  } catch (error) { logIgnored('src/utils/chatThemes.js:308')(error);
    // Ignore quota issues
  }
  return next;
}

export function clearConversationCustomWallpaper(uid, conversationId) {
  if (!conversationId || typeof window === 'undefined') return null;
  const current = getConversationCustomWallpaper(uid, conversationId);
  const themeId = getConversationThemeId(uid, conversationId);
  try {
    window.localStorage.removeItem(wallpaperStorageKey(uid, conversationId));
    emitThemeChange(uid, conversationId, { themeId, customWallpaper: null });
    if (uid && uid !== 'anon') {
      void persistThemeConfigToCloud(uid, conversationId, { themeId, customWallpaper: null });
    }
  } catch (error) { logIgnored('src/utils/chatThemes.js:324')(error);
    // Ignore storage issues
  }
  return current?.storagePath || null;
}

export function purgeChatPrefsForOwner(uid) {
  if (!uid || typeof window === 'undefined') return 0;
  let removed = 0;
  try {
    const prefixes = [
      `arvdoul:chat_theme:${uid}:`,
      `arvdoul:chat_wallpaper:${uid}:`,
      `arvdoul:chat_safety_verified:${uid}:`,
    ];
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k && prefixes.some((p) => k.startsWith(p))) {
        window.localStorage.removeItem(k);
        removed += 1;
      }
    }
  } catch (error) { logIgnored('src/utils/chatThemes.js:346')(error);
    // Ignore storage access failure
  }
  return removed;
}
