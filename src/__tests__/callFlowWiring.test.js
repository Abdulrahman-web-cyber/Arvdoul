/**
 * 1:1 call signalling guards (N114).
 *
 * The bug: callService.createCall used addDoc (a random id), so when both peers
 * opened the call screen each created its OWN calls/{id} document, subscribed
 * to its own doc, and never saw the other's offer/answer — a 1:1 call could not
 * connect. Nothing listened for an incoming call either, so the callee only
 * ever rang if they were already on the call route.
 *
 * These assertions fail on the pre-fix code so the regression cannot return.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('1:1 calls share one server-issued signalling document', () => {
  const svc = read('src/services/callService.js');

  test('the client never derives or overwrites a call id', () => {
    expect(svc).not.toContain('deriveCallId');
    expect(svc).not.toMatch(/setDoc\(ref/);
  });

  test('ensureCall only joins an existing live call', () => {
    expect(svc).toContain('ensureCall');
    expect(svc).toMatch(/getDoc\(doc\(db, 'calls', explicitCallId\)\)/);
    expect(svc).toMatch(/no longer exists/);
  });

  test('CallScreen opens the shared doc', () => {
    const screen = read('src/screens/CallScreen.jsx');
    expect(screen).toContain('ensureCall');
    expect(screen).not.toContain('createCall');
  });
});

describe('callee receives the same ICE/TURN configuration as the caller', () => {
  const screen = read('src/screens/CallScreen.jsx');

  test('the callee accepts before creating the peer connection and uses returned ICE servers', () => {
    expect(screen).toContain("const accepted = await svc.respondToCall(callId, 'accept')");
    expect(screen).toContain('accepted?.iceServers');
    expect(screen).toContain('serverIceConfig = {');
  });

  test('an accepted but not connected call is ended, not rejected', () => {
    const svc = read('src/services/callService.js');
    expect(svc).toContain('if (connected || accepted)');
    expect(svc).toContain('hangup_before_connected');
    expect(screen).toContain('peerAcceptedRef.current');
  });

  test('ensureCall rejects a call that is not addressed to this callee', () => {
    const svc = read('src/services/callService.js');
    expect(svc).toContain('This call is not addressed to you.');
    expect(svc).toContain('This call was already answered elsewhere.');
    expect(svc).toContain('acceptedBy.filter((id) => id !== data.callerId)');
  });
});

describe('call surfaces use the shared liquid-glass tiers', () => {
  test('CallScreen, incoming banner and call history do not use one-off blur fills', () => {
    const screen = read('src/screens/CallScreen.jsx');
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');
    const messaging = read('src/screens/MessagingScreen.jsx');
    expect(screen).toContain('arv-glass-d');
    expect(screen).toContain('arv-glass-e');
    expect(screen).toContain('arv-glass-f');
    expect(banner).toContain('arv-glass-f');
    expect(messaging).toContain('arv-glass-c p-3 rounded-2xl');
  });
});

describe('call entry points expose both call types', () => {
  test('profile options offer audio and video calls', () => {
    const menu = read('src/components/profile/ProfileOptionsMenu.jsx');
    expect(menu).toContain('label="Audio Call"');
    expect(menu).toContain('label="Video Call"');
    expect(menu).toContain("navigate(`/call/${result.conversationId}?type=video`)");
  });
});

describe('incoming calls ring the callee (N114)', () => {
  const svc = read('src/services/callService.js');

  test('a bounded listener rings instantly and falls back to polling', () => {
    expect(svc).toContain('watchIncomingCalls');
    expect(svc).toMatch(/limit\(/);
    expect(svc).toMatch(/onSnapshot\(ringQuery/);
    expect(svc).toMatch(/startPolling\(\)/);
  });

  test('the query is provable by the read rule (array-contains participants)', () => {
    expect(svc).toMatch(/where\('participants', 'array-contains', selfUid\)/);
  });

  test('a different active call does not suppress a new ring', () => {
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(banner).toContain('activeCallIdRef.current === call.callId');
    expect(banner).not.toContain('if (cancelled || onCallRouteRef.current) return;');
  });

  test('the ring is mounted app-wide and routed by conversation', () => {
    const boot = read('src/app/AppBootstrap.jsx');
    expect(boot).toContain('IncomingCallBanner');
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(banner).toContain('watchIncomingCalls');
    expect(banner).toMatch(/\/call\/\$\{/);
  });
});
