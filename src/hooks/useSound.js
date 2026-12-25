// src/hooks/useSound.js
//
// Tactile UI & notification audio cues synthesized via the Web Audio API (zero
// external audio fetches, resilient in restricted contexts).
// Respects `settings.notifications.soundFx`.

import { logIgnored } from '../utils/logIgnored.js';

let soundFxEnabled = true;
let audioCtx = null;
let lastNotificationSoundAt = 0;

export function setSoundFxEnabled(enabled) {
  soundFxEnabled = enabled !== false;
}

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  if (audioCtx && audioCtx.state !== 'closed') return audioCtx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try {
    audioCtx = new Ctx();
    return audioCtx;
  } catch (err) {
    logIgnored('src/hooks/useSound.js:createContext')(err);
    return null;
  }
}

/**
 * Unlocks Web Audio on the first user gesture so foreground notifications and
 * push chimes can play immediately without browser autoplay blocks.
 */
export function unlockAudioContext() {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(logIgnored('src/hooks/useSound.js:unlockResume'));
    }
    return true;
  } catch (err) {
    logIgnored('src/hooks/useSound.js:unlock')(err);
    return false;
  }
}

const TONES = {
  nav_click: { from: 680, to: 918, duration: 0.036, gain: 0.045 },
  ui_click: { from: 680, to: 918, duration: 0.036, gain: 0.045 },
  click_soft: { from: 540, to: 600, duration: 0.03, gain: 0.03 },
  toggle: { from: 620, to: 760, duration: 0.035, gain: 0.035 },
  panel_open: { from: 540, to: 729, duration: 0.04, gain: 0.04 },
  like: { from: 720, to: 960, duration: 0.055, gain: 0.028 },
  success: { from: 660, to: 990, duration: 0.08, gain: 0.03 },
  error: { from: 320, to: 220, duration: 0.1, gain: 0.03 },
};

const NOTIFICATION_CHIMES = {
  notification: {
    notes: [
      { from: 783.99, to: 783.99, delay: 0, duration: 0.09, gain: 0.04 },
      { from: 1046.5, to: 1046.5, delay: 0.08, duration: 0.14, gain: 0.045 },
    ],
  },
  message: {
    notes: [
      { from: 587.33, to: 587.33, delay: 0, duration: 0.075, gain: 0.04 },
      { from: 880, to: 880, delay: 0.07, duration: 0.11, gain: 0.042 },
    ],
  },
  call: {
    notes: [
      { from: 659.25, to: 659.25, delay: 0, duration: 0.11, gain: 0.05 },
      { from: 830.61, to: 830.61, delay: 0.12, duration: 0.11, gain: 0.05 },
      { from: 987.77, to: 987.77, delay: 0.24, duration: 0.16, gain: 0.055 },
    ],
  },
  gift: {
    notes: [
      { from: 523.25, to: 523.25, delay: 0, duration: 0.08, gain: 0.045 },
      { from: 659.25, to: 659.25, delay: 0.07, duration: 0.08, gain: 0.045 },
      { from: 783.99, to: 783.99, delay: 0.14, duration: 0.09, gain: 0.048 },
      { from: 1046.5, to: 1046.5, delay: 0.21, duration: 0.16, gain: 0.05 },
    ],
  },
  level_up: {
    notes: [
      { from: 523.25, to: 523.25, delay: 0, duration: 0.09, gain: 0.045 },
      { from: 659.25, to: 659.25, delay: 0.08, duration: 0.09, gain: 0.045 },
      { from: 783.99, to: 783.99, delay: 0.16, duration: 0.09, gain: 0.05 },
      { from: 1046.5, to: 1046.5, delay: 0.24, duration: 0.2, gain: 0.055 },
    ],
  },
  vibe: {
    notes: [
      { from: 659.25, to: 659.25, delay: 0, duration: 0.08, gain: 0.038 },
      { from: 987.77, to: 987.77, delay: 0.075, duration: 0.13, gain: 0.042 },
    ],
  },
};

export function resolveNotificationSoundKey(type = 'notification') {
  const norm = String(type || '').toLowerCase().trim();
  if (norm === 'call' || norm === 'incoming_call' || norm === 'voice_call' || norm === 'video_call' || norm === 'missed_call') {
    return 'call';
  }
  if (norm === 'message' || norm === 'group_message' || norm === 'message_request' || norm === 'story_reply' || norm === 'vibe_reply') {
    return 'message';
  }
  if (norm === 'gift' || norm === 'gift_received' || norm === 'coin_gift' || norm === 'coins_earned' || norm === 'coin_reward' || norm === 'live_gift' || norm === 'payment_received') {
    return 'gift';
  }
  if (norm === 'level_up' || norm === 'badge_earned' || norm === 'milestone_reached' || norm === 'achievement_unlocked' || norm === 'royal_promotion' || norm === 'royalty_promotion' || norm === 'royal_announcement') {
    return 'level_up';
  }
  if (norm === 'vibe' || norm === 'vibe_reaction' || norm === 'vibe_share' || norm === 'vibe_milestone' || norm === 'story_like') {
    return 'vibe';
  }
  return 'notification';
}

function playNote(ctx, note, baseTime, oscType = 'sine') {
  const startAt = baseTime + (note.delay || 0);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = oscType;
  osc.frequency.setValueAtTime(note.from, startAt);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, note.to ?? note.from), startAt + note.duration);

  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(note.gain, startAt + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + note.duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + note.duration + 0.02);
}

export function playUiSound(type = 'ui_click', options = {}) {
  try {
    if (!soundFxEnabled) return false;
    const isNotificationSound = Boolean(NOTIFICATION_CHIMES[type]);
    if (isNotificationSound && !options?.bypassThrottle) {
      const nowMs = Date.now();
      // Multiple nav/stream mounts listen for the same event; one cue per burst.
      if (nowMs - lastNotificationSoundAt < 1200) return false;
      lastNotificationSoundAt = nowMs;
    }

    const ctx = getAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(logIgnored('src/hooks/useSound.js:resume'));
    }

    const now = ctx.currentTime || 0;
    if (isNotificationSound) {
      const chime = NOTIFICATION_CHIMES[type];
      for (const note of chime.notes) {
        playNote(ctx, note, now, 'sine');
      }
      if (!options?.bypassThrottle) {
        lastNotificationSoundAt = Date.now();
      }
      return true;
    }

    const tone = TONES[type] || TONES.ui_click;
    playNote(ctx, { ...tone, delay: 0 }, now, 'sine');
    return true;
  } catch (err) {
    // Audio is optional feedback; a blocked context must never break a click.
    logIgnored('src/hooks/useSound.js:play')(err);
    return false;
  }
}

export function playNotificationSoundForType(type = 'notification', options = {}) {
  const key = resolveNotificationSoundKey(type);
  return playUiSound(key, options);
}

export function testNotificationSound(type = 'notification') {
  unlockAudioContext();
  const key = resolveNotificationSoundKey(type);
  const played = playUiSound(key, { bypassThrottle: true });
  if (played) {
    lastNotificationSoundAt = Date.now();
  }
  return played;
}

export const useSound = () => ({
  playSound: playUiSound,
  playNotificationSound: playNotificationSoundForType,
  testNotificationSound,
  unlockAudioContext,
});
