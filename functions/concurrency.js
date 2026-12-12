// Shared bounded-concurrency helper for scheduled jobs.
//
// A scheduled sweep that awaits one Firestore round-trip per item serializes
// hundreds of queries into one invocation and can exceed the function timeout.
// Bounded parallelism keeps the wall-clock cost low without opening an
// unbounded number of sockets.

'use strict';

/**
 * Map `items` through `worker` with at most `limit` concurrent calls.
 * Rejects on the first failure, matching `Promise.all`.
 */
async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const width = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const results = new Array(list.length);
  let next = 0;

  const runners = Array.from({ length: width }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  });

  await Promise.all(runners);
  return results;
}

module.exports = { mapWithConcurrency };
