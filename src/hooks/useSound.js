// src/hooks/useSound.js
//
// Tactile UI feedback synthesized via the Web Audio API (no broken audio-asset
// fetches, no autoplay asset errors). Respects settings.notifications.soundFx.
//
// `playUiSound` is also exported as a plain function so non-React event
// producers (the notification service) can play the same subtle cue without
// mounting a component.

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

const TONES = {
  nav_click: { from: 680, to: 918, duration: 0.036, gain: 0.045 },
  ui_click: { from: 680, to: 918, duration: 0.036, gain: 0.045 },
  click_soft: { from: 540, to: 600, duration: 0.03, gain: 0.03 },
  toggle: { from: 620, to: 760, duration: 0.035, gain: 0.035 },
  panel_open: { from: 540, to: 729, duration: 0.04, gain: 0.04 },
  notification: { from: 880, to: 660, duration: 0.09, gain: 0.032 },
  message: { from: 520, to: 640, duration: 0.07, gain: 0.03 },
  like: { from: 720, to: 960, duration: 0.055, gain: 0.028 },
  success: { from: 660, to: 990, duration: 0.08, gain: 0.03 },
  error: { from: 320, to: 220, duration: 0.1, gain: 0.03 },
};

export function playUiSound(type = 'ui_click') {
  try {
    if (!soundFxEnabled) return;
    const tone = TONES[type] || TONES.ui_click;
    if (type === 'notification') {
      const nowMs = Date.now();
      // Multiple nav mounts listen for the same event; one cue per burst.
      if (nowMs - lastNotificationSoundAt < 1200) return;
      lastNotificationSoundAt = nowMs;
    }

    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(logIgnored('src/hooks/useSound.js:resume'));
    }

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(tone.from, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, tone.to), now + tone.duration);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(tone.gain, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + tone.duration + 0.01);
  } catch (err) {
    // Audio is optional feedback; a blocked context must never break a click.
    logIgnored('src/hooks/useSound.js:play')(err);
  }
}

export const useSound = () => ({ playSound: playUiSound });
