/**
 * Live screen wiring guard.
 *
 * The watch view polled `getLiveStream` every 2.5s into `watching`, but the
 * viewer-count badges rendered `watching.viewerCount ?? 0` — a value that was
 * only whatever the discover list happened to carry at click time. The live
 * count was polled and then thrown away, so the header showed a frozen number
 * while the stream was actually being watched.
 *
 * The count now lives in a dedicated `watchViewers` state, seeded on watch
 * start and refreshed by the same poll that keeps `watching` current. This
 * guard pins that: the badge must not read the stale stream object, and every
 * place that refreshes the stream must refresh the count too.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = fs.readFileSync(path.join(root, 'src/screens/LiveScreen.jsx'), 'utf8');

describe('LiveScreen viewer count is the polled value, not the stale stream object', () => {
  test('the watching header never renders watching.viewerCount', () => {
    expect(src).not.toMatch(/watching\.viewerCount/);
  });

  test('a dedicated watchViewers state drives the badge', () => {
    // An absent count is unknown (null -> '—'), never a fabricated 0.
    expect(src).toMatch(/const \[watchViewers, setWatchViewers\] = useState\(null\)/);
    expect(src).toMatch(/\{watchViewers \?\? '—'\}/);
  });

  test('the count is seeded when a stream is opened', () => {
    const start = src.indexOf('const handleWatch');
    const body = src.slice(start, src.indexOf('};', start));
    expect(body).toMatch(/setWatchViewers\(stream\?\.viewerCount \?\? stream\?\.stats\?\.totalViewers \?\? null\)/);
  });

  test('every stream refresh also refreshes the count', () => {
    const start = src.indexOf('watchPollRef.current = setInterval');
    const body = src.slice(start, src.indexOf('}, POLL_MS)', start));
    expect(body).toMatch(/getLiveStream/);
    expect(body).toMatch(/setWatchViewers\(fresh\.viewerCount \?\? fresh\.stats\?\.totalViewers \?\? null\)/);
  });

  test('the discover list only shows genuinely live, non-deleted streams', () => {
    const service = fs.readFileSync(path.join(root, 'src/services/liveService.js'), 'utf8');
    const start = service.indexOf('async getActiveLiveStreams');
    const body = service.slice(start, service.indexOf('\n  }', start));
    expect(body).toMatch(/where\('status', '==', 'live'\)/);
    expect(body).toMatch(/where\('isDeleted', '==', false\)/);
  });

  test('join/leave never write the owner-only live_streams doc from a viewer', () => {
    // `live_streams/{id}` is owner-write-only. The old join/leave transaction
    // did `transaction.update(streamRef, …)`, which the rules denied for every
    // non-owner viewer — failing the WHOLE transaction, so the viewer was never
    // recorded or counted. The viewer record + sharded count are the viewer's
    // to write; the stream aggregate is derived server-side (functions/live.js).
    const service = fs.readFileSync(path.join(root, 'src/services/liveService.js'), 'utf8');
    for (const method of ['async joinLiveStream', 'async leaveLiveStream']) {
      const start = service.indexOf(method);
      const body = service.slice(start, service.indexOf('\n  async ', start + 1));
      expect(body).not.toMatch(/transaction\.update\(streamRef/);
    }
  });

  test('a server trigger maintains stats.totalViewers', () => {
    const live = fs.readFileSync(path.join(root, 'functions/live.js'), 'utf8');
    expect(live).toMatch(/onLiveViewerCreate/);
    expect(live).toMatch(/'stats\.totalViewers'/);
    const index = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    expect(index).toContain("merge(require('./live.js'))");
  });
});

describe('WebRTC signaling lives in the room client, not the services (N674)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  for (const [label, file] of [
    ['liveService', 'src/services/liveService.js'],
    ['spacesService', 'src/services/spacesService.js'],
  ]) {
    test(`${label} does not re-implement peer connections or candidate listeners`, () => {
      const service = read(file);
      expect(service).not.toMatch(/new RTCPeerConnection/);
      expect(service).not.toMatch(/candidateUnsubs/);
      expect(service).not.toMatch(/_applyIceCandidates/);
      expect(service).not.toMatch(/_teardownSignaling/);
    });
  }

  test('realtimeRoomClient owns peers, ICE candidates and teardown', () => {
    const room = read('src/services/realtimeRoomClient.js');
    expect(room).toMatch(/new RTCPeerConnection/);
    expect(room).toMatch(/pendingIce/);
    expect(room).toMatch(/closePeer\(/);
  });
});

describe('live viewer admission is server-authoritative and idempotent (N677)', () => {
  const service = fs.readFileSync(path.join(root, 'src/services/liveService.js'), 'utf8');
  const live = fs.readFileSync(path.join(root, 'functions/live.js'), 'utf8');

  test('the client routes join/leave through the server callables', () => {
    expect(service).toMatch(/FUNCTIONS\.JOIN_LIVE_STREAM/);
    expect(service).toMatch(/FUNCTIONS\.LEAVE_LIVE_STREAM/);
    expect(service).not.toMatch(/countersManager\.incrementInTransaction\(transaction, \{ docPath: `live_streams\/\$\{streamId\}`, field: 'viewerCount'/);
  });

  test('the server enforces the level viewer cap and idempotent rejoin', () => {
    const start = live.indexOf('exports.joinLiveStream');
    const body = live.slice(start, live.indexOf('exports.leaveLiveStream', start));
    expect(body).toMatch(/alreadyWatching/);
    expect(body).toMatch(/getLiveViewerLimit/);
    expect(body).toMatch(/resource-exhausted/);
    expect(body).toMatch(/viewerCount: activeViewers \+ 1/);
  });

  test('the server decrements once and never re-adds watch minutes', () => {
    const start = live.indexOf('exports.leaveLiveStream');
    const body = live.slice(start, live.indexOf('exports.sendLiveComment', start));
    expect(body).toMatch(/if \(viewer\.leftAt\) return/);
    expect(body).toMatch(/viewerCount: Math\.max\(0,/);
    expect(body).toMatch(/awardXpSafe\(uid, 'live_minute'/);
  });
});
