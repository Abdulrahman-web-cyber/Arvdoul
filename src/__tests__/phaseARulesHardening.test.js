/**
 * Phase A rules hardening.
 *
 * Pins two access-control contracts that were previously open:
 *  - live_rooms signaling/presence reads are scoped to viewers who may join
 *    the room (not any signed-in account).
 *  - a standalone poll creator cannot rewrite `options`/`totalVotes` after a
 *    vote has been cast.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rules = readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');

function block(startMarker, endMarker) {
  const start = rules.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = rules.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  return rules.slice(start, end);
}

describe('live_rooms access control', () => {
  const spaceRooms = block('match /space_rooms/{roomId}', '// ==================== COMMUNITIES');
  const liveRooms = block('match /live_rooms/{roomId}', '// ==================== COMMUNITIES');

  it('gates the room, participants, signals and room_events reads on joinability', () => {
    expect(liveRooms).toContain('allow read: if liveRoomJoinable();');
    expect(liveRooms).not.toMatch(/allow read: if isSignedIn\(\);/);
  });

  it('gates signaling writes on joinability', () => {
    expect(liveRooms).toMatch(/match \/signals\/\{signalId\}[\s\S]*allow create: if liveRoomJoinable\(\)/);
    expect(liveRooms).toMatch(/match \/room_events\/\{eventId\}[\s\S]*allow create: if liveRoomJoinable\(\)/);
  });

  it('gates space rooms on a live parent space', () => {
    expect(spaceRooms).toContain('allow read: if spaceRoomJoinable();');
    expect(spaceRooms).toMatch(/documents\/spaces\/\$\(roomId\)/);
    expect(spaceRooms).toMatch(/match \/signals\/\{signalId\}[\s\S]*allow create: if spaceRoomJoinable\(\)/);
  });
});

describe('standalone poll update', () => {
  const polls = block('match /polls/{pollId}', 'match /ai_creations/{creationId}');

  it('never lets a creator rewrite the aggregate after votes exist', () => {
    expect(polls).toContain("resource.data.get('totalVotes', 0) == 0");
    expect(polls).toContain("request.resource.data.get('totalVotes', 0) == 0");
    expect(polls).toContain("'options'");
    expect(polls).toContain('affectedKeys().hasOnly');
  });
});
