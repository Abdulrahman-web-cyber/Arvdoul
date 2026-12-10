// src/utils/chatThemes.js
import { brandHexRgba, brandRgba, tokens } from '../design-system/tokens';

export const CHAT_THEME_EVENT = 'arvdoul:chat_theme_change';

const brandBlueRgba = (alpha) => brandHexRgba(tokens.color.brand.blue, alpha);

export const CHAT_THEMES = [
  {
    id: 'default',
    name: 'Adaptive Default',
    description: 'Matches your Arvdoul theme cleanly',
    previewGradient: `linear-gradient(135deg, ${brandRgba(0.18)}, ${brandBlueRgba(0.18)})`,
    darkSurface: '',
    lightSurface: '',
  },
  {
    id: 'aurora',
    name: 'Midnight Aurora',
    description: 'Soft violet-to-cobalt radial ambient glow',
    previewGradient: 'linear-gradient(135deg, #2D0B59 0%, #101A4B 55%, #063970 100%)',
    darkSurface:
      `radial-gradient(circle at 12% 18%, ${brandRgba(0.16)}, transparent 45%), radial-gradient(circle at 88% 82%, ${brandBlueRgba(0.16)}, transparent 48%)`,
    lightSurface:
      `radial-gradient(circle at 12% 18%, ${brandRgba(0.08)}, transparent 45%), radial-gradient(circle at 88% 82%, ${brandBlueRgba(0.08)}, transparent 48%)`,
  },
  {
    id: 'ocean',
    name: 'Ocean Pulse',
    description: 'Cool deep-sea slate and cerulean mist',
    previewGradient: `linear-gradient(135deg, #06283D 0%, #0A4D68 55%, ${tokens.color.brand.blue} 100%)`,
    darkSurface:
      `radial-gradient(circle at 80% 15%, rgba(6, 182, 212, 0.14), transparent 48%), radial-gradient(circle at 15% 85%, ${brandBlueRgba(0.14)}, transparent 46%)`,
    lightSurface:
      `radial-gradient(circle at 80% 15%, rgba(6, 182, 212, 0.09), transparent 48%), radial-gradient(circle at 15% 85%, ${brandBlueRgba(0.08)}, transparent 46%)`,
  },
  {
    id: 'velvet',
    name: 'Emerald Velvet',
    description: 'Calm botanical emerald tint',
    previewGradient: `linear-gradient(135deg, #052E2B 0%, #065F46 55%, ${tokens.color.semantic.success} 100%)`,
    darkSurface:
      'radial-gradient(circle at 18% 20%, rgba(16, 185, 129, 0.14), transparent 48%), radial-gradient(circle at 82% 80%, rgba(20, 184, 166, 0.10), transparent 45%)',
    lightSurface:
      'radial-gradient(circle at 18% 20%, rgba(16, 185, 129, 0.09), transparent 48%), radial-gradient(circle at 82% 80%, rgba(20, 184, 166, 0.07), transparent 45%)',
  },
  {
    id: 'dusk',
    name: 'Rose Dusk',
    description: 'Warm twilight amber and plum wash',
    previewGradient: 'linear-gradient(135deg, #3B0764 0%, #881337 55%, #EA580C 100%)',
    darkSurface:
      `radial-gradient(circle at 20% 15%, rgba(244, 63, 94, 0.13), transparent 45%), radial-gradient(circle at 85% 82%, ${brandRgba(0.13)}, transparent 48%)`,
    lightSurface:
      `radial-gradient(circle at 20% 15%, rgba(244, 63, 94, 0.08), transparent 45%), radial-gradient(circle at 85% 82%, ${brandRgba(0.08)}, transparent 48%)`,
  },
  {
    id: 'minimal',
    name: 'Minimal Matte',
    description: 'Distraction-free ultra-clean surface',
    previewGradient: 'linear-gradient(135deg, #0F172A 0%, #1E293B 100%)',
    darkSurface: 'linear-gradient(180deg, rgba(255,255,255,0.015) 0%, transparent 100%)',
    lightSurface: 'linear-gradient(180deg, rgba(15,23,42,0.02) 0%, transparent 100%)',
  },
];

function themeStorageKey(uid, conversationId) {
  return `arvdoul:chat_theme:${uid || 'anon'}:${conversationId}`;
}

function verifiedStorageKey(uid, conversationId) {
  return `arvdoul:chat_safety_verified:${uid || 'anon'}:${conversationId}`;
}

export function getChatThemePreset(themeId) {
  return CHAT_THEMES.find((t) => t.id === themeId) || CHAT_THEMES[0];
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

export function setConversationThemeId(uid, conversationId, themeId) {
  if (!conversationId || typeof window === 'undefined') return 'default';
  const valid = CHAT_THEMES.some((t) => t.id === themeId) ? themeId : 'default';
  try {
    if (valid === 'default') {
      window.localStorage.removeItem(themeStorageKey(uid, conversationId));
    } else {
      window.localStorage.setItem(themeStorageKey(uid, conversationId), valid);
    }
    window.dispatchEvent(
      new CustomEvent(CHAT_THEME_EVENT, {
        detail: { uid: uid || 'anon', conversationId, themeId: valid },
      })
    );
  } catch {
    // Ignore storage quota issues
  }
  return valid;
}

export function getSafetyVerifiedFingerprint(uid, conversationId) {
  if (!conversationId || typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(verifiedStorageKey(uid, conversationId)) || null;
  } catch {
    return null;
  }
}

export function setSafetyVerifiedFingerprint(uid, conversationId, safetyNumber) {
  if (!conversationId || typeof window === 'undefined') return false;
  try {
    if (safetyNumber) {
      window.localStorage.setItem(verifiedStorageKey(uid, conversationId), String(safetyNumber));
      return true;
    }
    window.localStorage.removeItem(verifiedStorageKey(uid, conversationId));
    return false;
  } catch {
    return false;
  }
}

export function formatSafetyNumberBlocks(rawHex) {
  const clean = String(rawHex || '').replace(/[^a-fA-F0-9]/g, '');
  if (!clean) return [];
  const blocks = [];
  for (let i = 0; i < 60 && i + 5 <= clean.length; i += 5) {
    const chunk = clean.slice(i, i + 5);
    const num = parseInt(chunk, 16) % 100000;
    blocks.push(String(num).padStart(5, '0'));
  }
  if (blocks.length === 0) {
    for (let i = 0; i < clean.length; i += 4) {
      blocks.push(clean.slice(i, i + 4).toUpperCase());
    }
  }
  return blocks;
}

export function purgeChatPrefsForOwner(uid) {
  if (!uid || typeof window === 'undefined') return 0;
  let removed = 0;
  try {
    const prefixes = [
      `arvdoul:chat_theme:${uid}:`,
      `arvdoul:chat_safety_verified:${uid}:`,
    ];
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k && prefixes.some((p) => k.startsWith(p))) {
        window.localStorage.removeItem(k);
        removed += 1;
      }
    }
  } catch {
    // Ignore storage access failure
  }
  return removed;
}
