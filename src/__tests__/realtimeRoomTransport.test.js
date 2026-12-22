import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(process.cwd(), 'src/services/realtimeRoomClient.js'), 'utf8');

describe('realtime rooms use Firestore signaling by default', () => {
  test('there is no host-derived WebSocket fallback', () => {
    expect(source).toMatch(/VITE_REALTIME_WS_URL/);
    expect(source).not.toMatch(/ws:\/\/\$\{/);
    expect(source).not.toMatch(/location\.host/);
    expect(source).not.toMatch(/protocol === 'https:' \? 'wss'/);
  });

  test('the Firestore transport is the default path', () => {
    expect(source).toMatch(/createFirestoreTransport/);
    expect(source).toMatch(/transport = createFirestoreTransport/);
  });

  test('presence heartbeat and staleness are explicit', () => {
    expect(source).toMatch(/}, 25000\)/);
    expect(source).toMatch(/STALE_MS = 90000/);
  });

  test('the wire shape matches the rules', () => {
    for (const sub of ['participants', 'signals', 'room_events']) {
      expect(source).toContain(`'${sub}'`);
    }
    expect(source).toMatch(/toPeerId/);
    expect(source).toMatch(/fromUid/);
  });
});
