/**
 * Calls are server-authoritative, and a missed-call notification must survive an
 * outbox retry exactly once. These are static contract guards because the
 * Deno worker and the Firebase callable cannot run in this Jest environment.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('call document authority', () => {
  it('does not let a client create a call document', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(rules.indexOf('match /calls/{callId}'));
    const create = block.slice(block.indexOf('allow create:'), block.indexOf('allow update:'));
    expect(create).toContain('allow create: if false;');
  });

  it('has no client-side call-document fallback', () => {
    const service = read('src/services/callService.js');
    expect(service).not.toContain("_startCallDirectFallback");
    expect(service).not.toContain("addDoc(collection(db, 'calls')");
    expect(service).toContain('Calling is temporarily unavailable');
  });

  it('does not let the client reproduce server-only call outcomes', () => {
    const service = read('src/services/callService.js');
    expect(service).toContain("if (action === 'miss' || action === 'timeout') throw err;");
    expect(service).not.toContain("miss: CALL_STATUS.MISSED");
    expect(service).not.toContain("timeout: CALL_STATUS.TIMED_OUT");
  });

  it('only reuses a ringing call for the same caller', () => {
    const calls = read('functions/calls.js');
    expect(calls).toContain('if (existing.callerId !== uid) return false;');
  });

  it('pins role-specific call transitions in the rules', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(rules.indexOf('match /calls/{callId}'));
    expect(block).toContain("request.resource.data.get('status', null) == resource.data.status");
    expect(block).toContain("request.resource.data.status in ['accepted', 'rejected', 'cancelled', 'connected', 'ended']");
    expect(block).toContain("request.resource.data.status in ['accepted', 'rejected']");
    expect(block).toContain("request.resource.data.status != 'connected'");
    expect(block).toContain("request.resource.data.status != 'cancelled'");
    expect(block).toContain("in ['timed_out', 'missed']");
    expect(block).toContain("resource.data.status in ['accepted', 'connecting', 'connected', 'active', 'reconnecting']");
  });

  it('allows a non-status update after the call was accepted', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(rules.indexOf('match /calls/{callId}'));
    expect(block).toContain("request.resource.data.get('status', null) == resource.data.status");
    expect(block).toContain('the current status alone must not deny a non-status write');
  });

  it('does not let the session-state callable mint accept/reject/miss/timeout', () => {
    const calls = read('functions/calls.js');
    const body = calls.slice(calls.indexOf('exports.updateCallSessionState'));
    expect(body).toContain("if (state !== 'connected' && state !== 'ended')");
    expect(body).toContain("if (state === 'connected' && !['accepted', 'connecting', 'active'].includes(current))");
    expect(body).toContain("if (state === 'ended' && !['accepted', 'connecting', 'connected', 'active', 'reconnecting'].includes(current))");
    const edge = read('supabase/functions/social-gateway/index.ts');
    expect(edge).toContain("if (rpc === 'updateCallSessionState' && !['connected', 'ended'].includes(targetState))");
  });

  it('requires the ring deadline before a caller can time out a call', () => {
    const calls = read('functions/calls.js');
    expect(calls).toContain('This call has not reached its ring deadline yet.');
    expect(calls).toContain("Only a callee can mark this call missed.");
  });

  it('writes the call-log message from the Edge gateway too', () => {
    const edge = read('supabase/functions/social-gateway/index.ts');
    expect(edge).toContain('async function writeEdgeCallLog');
    expect(edge).toContain('await writeEdgeCallLog(callId, callDoc');
    expect(edge).toContain('call_${callId}');
    expect(edge).toContain("['ended', 'rejected', 'cancelled', 'missed', 'timed_out']");
  });

  it('enforces the same role-specific call transitions on the Edge gateway', () => {
    const edge = read('supabase/functions/social-gateway/index.ts');
    expect(edge).toContain("['accepted', 'rejected', 'missed'].includes(mapped) && !isCallee");
    expect(edge).toContain("mapped === 'cancelled' && callDoc.callerId !== caller.uid");
    expect(edge).toContain("mapped === 'timed_out'");
    expect(edge).toContain('This call has not reached its ring deadline yet.');
    expect(edge).toContain("['missed', 'timed_out'].includes(mapped)");
    expect(edge).toContain('missed_call_${callId}_${calleeId}');
  });

  it('uses a deterministic missed-call notification id', () => {
    const calls = read('functions/calls.js');
    expect(calls).toContain('id: `missed_call_${callId}_${calleeId}`');
  });
});

describe('outbox call timeout recovery', () => {
  it('retries notifications for a call already marked timed_out', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain('needsNotificationRetry');
    expect(worker).toContain('notificationsRetried');
    expect(worker).toContain("status === 'timed_out'");
  });

  it('does not time out a call before its expiresAt', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain('const expiresAtMs = callDoc?.expiresAt');
    expect(worker).toContain('&& expired');
  });

  it('does not swallow missed-call delivery errors', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const block = worker.slice(worker.indexOf('if (stillRingable || needsNotificationRetry)'));
    const end = block.indexOf('resultSummary =');
    expect(block.slice(0, end)).not.toContain('.catch(() => null)');
  });
});
