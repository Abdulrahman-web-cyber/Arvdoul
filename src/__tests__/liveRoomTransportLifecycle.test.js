import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

describe('live room transport does not accumulate documents', () => {
  const sweep = read('functions/liveRooms.js');
  const client = read('src/services/realtimeRoomClient.js');
  const index = read('functions/index.js');

  test('the sweep is deployed', () => {
    expect(index).toContain("merge(require('./liveRooms.js'))");
    expect(sweep).toMatch(/functions\.pubsub\.schedule\('every 5 minutes'\)/);
  });

  test('it sweeps exactly the three collections the client writes', () => {
    for (const name of ['signals', 'room_events', 'participants']) {
      expect(sweep).toContain(`'${name}'`);
      expect(client).toContain(`'${name}'`);
    }
  });

  test('every sweep query is bounded', () => {
    const queries = sweep.match(/collectionGroup\([^)]*\)[\s\S]*?\.get\(\)/g) || [];
    expect(queries.length).toBeGreaterThanOrEqual(1);
    for (const q of queries) expect(q).toContain('.limit(');
  });

  test('signals expire long before presence, and presence before broadcast events', () => {
    const ttl = (name) => {
      const expr = (sweep.match(new RegExp(`${name} = ([^;]+);`)) || [])[1];
      return Number(Function(`return (${expr})`)());
    };
    const signal = ttl('SIGNAL_TTL_MS');
    const presence = ttl('PRESENCE_TTL_MS');
    const event = ttl('EVENT_TTL_MS');
    expect(signal).toBeLessThan(presence);
    expect(presence).toBeLessThan(event);
  });

  test('a failing collection is reported and does not abort the others', () => {
    expect(sweep).toContain('results.failed.push');
    expect(sweep).toContain("log('WARN'");
  });
});
