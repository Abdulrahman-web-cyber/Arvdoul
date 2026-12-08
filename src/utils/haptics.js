// src/utils/haptics.js

import { logger as __log } from './Logger.js';
const canVibrate =
  typeof navigator !== "undefined" &&
  typeof navigator.vibrate === "function";

const patterns = {
  light: 10,
  medium: [20],
  heavy: [35],
  success: [15, 30, 15],
  error: [40, 20, 40],
  warning: [25, 15, 25],
  selection: [8],
  impact: [12, 18, 12],
};

export const triggerHaptic = (type = "light") => {
  try {
    if (!canVibrate) return false;

    const pattern = patterns[type] || patterns.light;

    navigator.vibrate(pattern);

    return true;
  } catch (error) {
    __log.warn("Haptic feedback failed:", error);
    return false;
  }
};

export const stopHaptics = () => {
  try {
    if (!canVibrate) return;
    navigator.vibrate(0);
  } catch (error) {
    __log.warn("Failed to stop haptics:", error);
  }
};

export default {
  triggerHaptic,
  stopHaptics,
};
