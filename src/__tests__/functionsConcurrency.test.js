import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mapWithConcurrency } = require('../../functions/concurrency.js');

describe('mapWithConcurrency', () => {
  test('preserves input order while bounding in-flight work', async () => {
    let inFlight = 0;
    let peak = 0;
    const result = await mapWithConcurrency([5, 1, 3, 2, 4], 2, async (value) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, value));
      inFlight -= 1;
      return value * 2;
    });

    expect(result).toEqual([10, 2, 6, 4, 8]);
    expect(peak).toBe(2);
  });

  test('normalises a zero/negative limit to one worker', async () => {
    let inFlight = 0;
    let peak = 0;
    await mapWithConcurrency([1, 2, 3], 0, async (value) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return value;
    });
    expect(peak).toBe(1);
  });

  test('returns an empty array for an empty or non-array input', async () => {
    await expect(mapWithConcurrency([], 4, async () => 1)).resolves.toEqual([]);
    await expect(mapWithConcurrency(null, 4, async () => 1)).resolves.toEqual([]);
  });

  test('rejects when a worker rejects', async () => {
    await expect(mapWithConcurrency([1, 2, 3], 2, async (value) => {
      if (value === 2) throw new Error('boom');
      return value;
    })).rejects.toThrow('boom');
  });
});
