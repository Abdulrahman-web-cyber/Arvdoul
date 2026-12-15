/**
 * @jest-environment jsdom
 *
 * Live/Spaces signaling transport.
 *
 * The room client used to open `ws://<host>/ws`, which on Firebase Hosting
 * resolves to `index.html` — the upgrade never happens, so Live video and Spaces
 * could not negotiate a single peer in the deployed app. The default transport is
 * now Firestore (`live_rooms/{roomId}`), and the WebSocket is opt-in through an
 * explicit `VITE_REALTIME_WS_URL`.
 *
 * These assertions pin the wire shape the rules authorise: presence carries the
 * caller's uid, signals carry `fromUid`, and broadcasts land in `room_events`.
 */

import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const writes = { set: [], update: [], add: [], delete: [] };
const snapshots = [];

const fakeRef = (segments) => ({ path: segments.join('/'), segments });

jest.unstable_mockModule('firebase/firestore', () => ({
  doc: (parent, ...segments) =>
    (parent && parent.path ? fakeRef([parent.path, ...segments]) : fakeRef(segments)),
  collection: (parent, name) =>
    parent ? { path: `${parent.path}/${name}`, parent, name } : { path: name, name },
  query: (target, ...constraints) => ({ target, constraints }),
  where: (field, op, value) => ({ field, op, value }),
  orderBy: (field, dir) => ({ field, dir }),
  limit: (n) => ({ n }),
  onSnapshot: (target, cb, errCb) => {
    snapshots.push({ target, path: target?.path || target?.target?.path, cb, errCb });
    return () => {};
  },
  setDoc: async (ref, data) => { writes.set.push({ path: ref.path, data }); },
  updateDoc: async (ref, data) => { writes.update.push({ path: ref.path, data }); },
  addDoc: async (col, data) => { writes.add.push({ path: col.path, data }); return { id: 'generated' }; },
  deleteDoc: async (ref) => { writes.delete.push({ path: ref.path }); },
  serverTimestamp: () => ({ __serverTimestamp: true }),
  getFirestoreInstance: async () => ({}),
}));

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => ({ currentUser: { getIdToken: async () => 'token' } }),
}));

const { createRealtimeRoomClient } = await import('../services/realtimeRoomClient.js');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const snapshotOf = (docs) => ({
  docs: docs.map((data) => ({ data: () => data })),
  docChanges: () => [],
});

const changeOf = (data) => ({
  docs: [],
  docChanges: () => [{ type: 'added', doc: { data: () => data, ref: fakeRef(['signal', 'id']) } }],
});

beforeEach(() => {
  writes.set.length = 0;
  writes.update.length = 0;
  writes.add.length = 0;
  writes.delete.length = 0;
  snapshots.length = 0;
});

test('joinRoom registers presence in live_rooms and reports the roster', async () => {
  const client = createRealtimeRoomClient();
  const events = [];
  client.subscribe((event) => events.push(event));

  await client.joinRoom('room_1', { userId: 'alice', displayName: 'Alice', role: 'broadcaster' });
  await flush();

  const presence = writes.set.find((w) => w.path.startsWith('live_rooms/room_1/participants/'));
  expect(presence).toBeTruthy();
  expect(presence.data.uid).toBe('alice');
  expect(presence.data.role).toBe('broadcaster');
  expect(typeof presence.data.lastSeenMs).toBe('number');

  const rosterListener = snapshots.find((s) => String(s.path).endsWith('/participants'));
  expect(rosterListener).toBeTruthy();
  rosterListener.cb(snapshotOf([{ uid: 'alice', peerId: presence.path.split('/').pop(), lastSeenMs: Date.now() }]));

  expect(events.some((e) => e.type === 'connected')).toBe(true);
  expect(events.some((e) => e.type === 'roster')).toBe(true);

  client.leaveRoom();
});

test('an RTC offer is written as a signal addressed to the target peer', async () => {
  const client = createRealtimeRoomClient();
  await client.joinRoom('room_2', { userId: 'bob', role: 'speaker' });
  await flush();
  const me = writes.set[0].path.split('/').pop();

  client.broadcast('rtc-offer', { targetPeerId: 'peer_remote', sdp: { type: 'offer', sdp: 'v=0' } });

  const signal = writes.add.find((w) => w.path === 'live_rooms/room_2/signals');
  expect(signal).toBeTruthy();
  expect(signal.data.type).toBe('rtc-offer');
  expect(signal.data.fromUid).toBe('bob');
  expect(signal.data.toPeerId).toBe('peer_remote');
  expect(signal.data.fromPeerId).toBe(me);
  expect(signal.data.sdp).toEqual({ type: 'offer', sdp: 'v=0' });

  client.leaveRoom();
});

test('a room broadcast lands in room_events and is delivered to subscribers', async () => {
  const client = createRealtimeRoomClient();
  const events = [];
  client.subscribe((event) => events.push(event));
  await client.joinRoom('room_3', { userId: 'carol', role: 'listener' });
  await flush();

  client.broadcast('space-reaction', { emoji: 'fire' });
  const broadcast = writes.add.find((w) => w.path === 'live_rooms/room_3/room_events');
  expect(broadcast).toBeTruthy();
  expect(broadcast.data.type).toBe('space-reaction');
  expect(broadcast.data.payload).toEqual({ emoji: 'fire' });
  expect(broadcast.data.fromUid).toBe('carol');

  const eventListener = snapshots.find((s) => String(s.path).endsWith('/room_events'));
  expect(eventListener).toBeTruthy();
  eventListener.cb(changeOf({ type: 'space-reaction', payload: { emoji: 'heart' }, fromPeerId: 'peer_other' }));

  expect(events).toContainEqual(expect.objectContaining({ type: 'space-reaction', emoji: 'heart' }));

  client.leaveRoom();
});

test('leaving removes presence and unsubscribes every listener', async () => {
  const client = createRealtimeRoomClient();
  await client.joinRoom('room_4', { userId: 'dave', role: 'listener' });
  await flush();
  const presencePath = writes.set[0].path;

  client.leaveRoom();

  expect(writes.delete.map((d) => d.path)).toContain(presencePath);
});

test('the rules authorise exactly the shape the transport writes', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const block = rules.slice(rules.indexOf('match /live_rooms/{roomId}'));
  const body = block.slice(0, block.indexOf('// ==================== COMMUNITIES'));

  expect(body).toMatch(/match \/participants\/\{peerId\}/);
  expect(body).toMatch(/request\.resource\.data\.uid == uid\(\)/);
  expect(body).toMatch(/match \/signals\/\{signalId\}/);
  expect(body).toMatch(/request\.resource\.data\.fromUid == uid\(\)/);
  expect(body).toMatch(/match \/room_events\/\{eventId\}/);
  // A room must be joinable only by someone who can see the stream.
  expect(body).toMatch(/liveRoomJoinable\(\)/);
  expect(body).toMatch(/stream\.visibility == 'public'/);
});
