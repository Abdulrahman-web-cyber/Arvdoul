/**
 * Race a promise against a timer and always clear the timer. A bare
 * `Promise.race([work, new Promise(setTimeout)])` leaves a live timer behind
 * after the work wins, retaining its closure until the deadline fires.
 */
export function raceWithTimeout(promise, timeoutMs, options = {}) {
  const { fallback, timeoutError = 'Timeout' } = options;
  const hasFallback = Object.prototype.hasOwnProperty.call(options, 'fallback');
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
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timerId));
}

export default raceWithTimeout;
