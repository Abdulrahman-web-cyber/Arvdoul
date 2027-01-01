import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('live-room signaling is swept', () => {
  const source = read('functions/liveRooms.js');
  const rules = read('firestore.rules');

  test('a scheduled janitor owns the ephemeral subcollections', () => {
    expect(source).toMatch(/exports\.sweepLiveRoomTransport = functions\.pubsub/);
    expect(source).toMatch(/schedule\('every 5 minutes'\)/);
    for (const sub of ['signals', 'participants', 'room_events']) {
      expect(source).toContain(`'${sub}'`);
    }
    expect(source).toContain("['live_rooms', 'space_rooms']");
  });

  test('presence is swept on the server-written updatedAt, not a client clock', () => {
    expect(source).toMatch(/sweepSubcollectionExpired\(roomDoc\.ref, 'participants', 'updatedAt'/);
    expect(source).toMatch(/sweepSubcollectionExpired\(roomDoc\.ref, 'signals', 'createdAt'/);
    expect(source).toMatch(/sweepSubcollectionExpired\(roomDoc\.ref, 'room_events', 'createdAt'/);
    expect(source).not.toMatch(/'lastSeenMs'/);
  });

  test('each run is bounded', () => {
    expect(source).toMatch(/SUBCOL_BATCH_LIMIT = 200/);
    expect(source).toMatch(/ROOM_PAGE_LIMIT = 40/);
    expect(source).toMatch(/page < 5/);
  });

  test('the rules gate a join on a stream the caller may read', () => {
    expect(rules).toMatch(/function liveRoomJoinable\(\)/);
    expect(rules).toMatch(/documents\/live_streams\/\$\(roomId\)/);
    expect(rules).toMatch(/stream\.visibility == 'public'/);
    expect(rules).toMatch(/stream\.userId == uid\(\)/);
    expect(rules).toMatch(/documents\/follows\/\$\(uid\(\) \+ '_' \+ stream\.userId\)/);
    expect(rules).toMatch(/function spaceRoomJoinable\(\)/);
    expect(rules).toMatch(/documents\/spaces\/\$\(roomId\)/);
  });

  test('a client cannot speak for another peer', () => {
    expect(rules).toMatch(/request\.resource\.data\.uid == uid\(\)/);
    expect(rules).toMatch(/request\.resource\.data\.fromUid == uid\(\)/);
  });
});
