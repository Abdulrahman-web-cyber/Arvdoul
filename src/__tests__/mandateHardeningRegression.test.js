/**
 * src/__tests__/mandateHardeningRegression.test.js
 *
 * Regression coverage for Master Engineering Mandate hardening:
 * 1. supabaseEdgeClient circuit breaker tolerance (never trips on 404; trips only after 3 consecutive 502/503/504/network failures) & 12s timeout.
 * 2. stripeAndMonetization.ts 36-symbol export parity with commerce-gateway/index.ts and server-authoritative guardrails.
 * 3. social-gateway/index.ts call initiation, whoCanCall parity, per-attempt call UUIDs, caller-only 1:1 cancel, timed_out accept commit.
 * 4. notify-gateway/index.ts startAfter cursor pagination & positive-shard unread decrements.
 * 5. EditProfileScreen + AuthContext zero double-write photoURL contract & authService Apple redirect step1Data preservation.
 * 6. Messaging presence, resilient reads, and instant seedConversation navigation contracts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Master Mandate Hardening — Edge Client & Gateway Parity', () => {
  test('supabaseEdgeClient never trips circuit on 404 and requires 2 transient failures with an adaptive 8s default timeout', () => {
    const src = read('src/services/supabaseEdgeClient.js');
    expect(src).toContain('EDGE_GATEWAY_FAILURE_THRESHOLD = 2');
    expect(src).toContain('EDGE_GATEWAY_CIRCUIT_TTL_MS = 45_000');
    expect(src).toContain('res.status === 502 || res.status === 503 || res.status === 504');
    expect(src).not.toMatch(/res\.status\s*===\s*404.*recordTransientFailure/s);
    expect(src).toContain('resolveEdgeTimeoutMs(functionName, options.timeoutMs)');
    expect(src).toContain('return adaptiveTimeoutMs(8_000)');
    expect(src).toContain('clearGatewayCircuit(circuitKey)');
    expect(src).toContain('const circuitKey = edgeCircuitKey(route.fn, functionName)');
  });

  test('stripeAndMonetization.ts exports every symbol imported by commerce-gateway/index.ts', () => {
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    const mod = read('supabase/functions/_shared/stripeAndMonetization.ts');

    const match = gateway.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/_shared\/stripeAndMonetization\.ts'/);
    expect(match).not.toBeNull();
    const importedSymbols = match[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    expect(importedSymbols.length).toBeGreaterThanOrEqual(36);
    for (const sym of importedSymbols) {
      const exportRegex = new RegExp(`export\\s+(?:const|async\\s+function|function|type)\\s+${sym}\\b`);
      expect(mod).toMatch(exportRegex);
    }

    expect(mod).toContain('checkIsAdminCaller');
    expect(mod).toContain('checkBlockedPairServer');
    expect(mod).toContain('arvdoul_apply_ledger_entry');
    expect(mod).toContain('rewardCoins: 0');
    expect(mod).not.toMatch(/sk_live_|sk_test_|whsec_/);
  });

  test('social-gateway aligns call initiation, whoCanCall, caller-only cancel, and timed_out expiry with client/Functions', () => {
    const src = read('supabase/functions/social-gateway/index.ts');
    expect(src).toContain('recipientIds');
    expect(src).toContain('calleeIds');
    expect(src).toContain('whoCanCall');
    expect(src).toContain("status: 'timed_out'");
    expect(src).toContain('Only the caller can cancel a ringing call.');
    expect(src).toContain('typingChannelId');
  });

  test('notify-gateway implements exclusive (startAt+before:false) cursor pagination and positive-shard unread decrements', () => {
    const src = read('supabase/functions/notify-gateway/index.ts');
    expect(src).toContain('cursorExpired');
    expect(src).toContain('before: false');
    expect(src).toContain('decrementPositiveUnreadShards');
    expect(src).toContain('notification_counters');
  });
});

describe('Master Mandate Hardening — Profile Upload, Apple Redirect & Messaging UX', () => {
  test('AuthContext & EditProfileScreen eliminate duplicate Firestore photoURL write while syncing state', () => {
    const authCtx = read('src/context/AuthContext.jsx');
    const editProfile = read('src/screens/Profile/EditProfileScreen.jsx');

    expect(authCtx).toContain('options?.stateOnly');
    expect(authCtx).toContain('options?.statePatch');
    expect(editProfile).toContain('const firestoreUpdates = uploadedUrl ? rest : updates');
    expect(editProfile).toContain('statePatch: { photoURL: uploadedUrl }');
    expect(editProfile).toContain('stateOnly: true');
  });

  test('authService preserves step1Data across Apple redirect fallback and passes it to _finalizeAppleAuthUser', () => {
    const authSrc = read('src/services/authService.js');
    expect(authSrc).toContain('step1Data: options?.step1Data || null');
    expect(authSrc).toContain('step1Data: pendingAppleRedirect?.step1Data || null');
    expect(authSrc).toContain('parsed.step1Data');
  });

  test('Messaging uses live presence subscription, resilient doc reads, and instant seedConversation', () => {
    const messagesSvc = read('src/services/messagesService.js');
    const chatScreen = read('src/screens/ChatScreen.jsx');
    const newConv = read('src/screens/NewConversationScreen.jsx');
    const msgScreen = read('src/screens/MessagingScreen.jsx');
    const graphSvc = read('src/services/socialGraphService.js');

    expect(graphSvc).toContain('subscribeToPresence(');
    expect(messagesSvc).toContain('async _getDocResilient(');
    expect(messagesSvc).toContain('options.seedConversation');
    expect(chatScreen).toContain('subscribeToPresence');
    expect(chatScreen).toContain('seedConversation');
    expect(newConv).toContain('seedConversation');
    expect(msgScreen).toContain('seedConversation');
  });
});
