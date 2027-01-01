import { adaptiveTimeoutMs } from './networkQuality.js';
/**
 * Race a promise against a timer and always clear the timer. A bare
 * `Promise.race([work, new Promise(setTimeout)])` leaves a live timer behind
 * after the work wins, retaining its closure until the deadline fires.
 */
export function raceWithTimeout(promise, timeoutMs, options = {}) {
  const { fallback, timeoutError = 'Timeout' } = options;
  const hasFallback = Object.prototype.hasOwnProperty.call(options, 'fallback');
  const effectiveTimeoutMs = options.adaptive === false
    ? timeoutMs
    : adaptiveTimeoutMs(timeoutMs, { minMs: 1 });
  let timerId;
  const timeout = new Promise((resolve, reject) => {
    timerId = setTimeout(() => {
      if (!hasFallback) {
        reject(new Error(timeoutError));
        return;
      }
      try {
        resolve(typeof fallback === 'function' ? fallback() : fallback);
      } catch (error) {
        reject(error);
      }
    }, effectiveTimeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timerId));
}

export default raceWithTimeout;
