import { jest } from '@jest/globals';
import { raceWithTimeout } from '../services/feedService.js';

describe('raceWithTimeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('clears the timeout timer when the work wins', async () => {
    await expect(raceWithTimeout(Promise.resolve('ok'), 5000)).resolves.toBe('ok');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects and clears the timer when the deadline passes', async () => {
    const pending = new Promise(() => {});
    const raced = raceWithTimeout(pending, 50, { timeoutError: 'feed-timeout' });
    jest.advanceTimersByTime(50);
    await expect(raced).rejects.toThrow('feed-timeout');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('resolves the fallback without leaving a timer behind', async () => {
    const pending = new Promise(() => {});
    const raced = raceWithTimeout(pending, 50, { fallback: null });
    jest.advanceTimersByTime(50);
    await expect(raced).resolves.toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });
});
