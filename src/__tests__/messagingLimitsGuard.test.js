import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import limits from '../shared/messagingLimits.cjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

describe('messaging limits have one source of truth', () => {
  test('the shared module defines the bounds used by every layer', () => {
    expect(limits.DIRECT_MAX_PARTICIPANTS).toBe(2);
    expect(limits.GROUP_MAX_PARTICIPANTS).toBe(250);
    expect(limits.GROUP_INVITE_BATCH_MAX).toBeLessThanOrEqual(limits.GROUP_MAX_PARTICIPANTS);
    expect(limits.UNREAD_INCREMENT_MAX_PARTICIPANTS).toBe(limits.GROUP_MAX_PARTICIPANTS);
    expect(limits.MAX_PENDING_JOIN_REQUESTS).toBeGreaterThan(0);
  });

  test('Cloud Functions read the shared module instead of literals', () => {
    const src = read('functions/messaging.js');
    expect(src).toContain("require('./messagingLimits.cjs')");
    expect(src).toContain('GROUP_INVITE_BATCH_MAX');
    // The invite batch was a bare 50 and the unread fan-out a bare 200.
    expect(src).toContain('.slice(0, GROUP_INVITE_BATCH_MAX)');
    expect(src).not.toMatch(/UNREAD_INCREMENT_MAX_PARTICIPANTS\s*=\s*200/);
  });

  test('every membership path refuses a full group', () => {
    const src = read('functions/messaging.js');
    const caps = src.match(/resource-exhausted', 'This group is full\.'/g) || [];
    // createGroupConversation (batch), requestGroupJoin, joinGroupViaInvite,
    // respondGroupJoinRequest, manageGroupMember.
    expect(caps.length).toBeGreaterThanOrEqual(4);
  });

  test('an unattended join-request queue cannot grow the conversation document', () => {
    const src = read('functions/messaging.js');
    const guards = src.match(/MAX_PENDING_JOIN_REQUESTS/g) || [];
    // import + two write paths (requestGroupJoin, joinGroupViaInvite).
    expect(guards.length).toBeGreaterThanOrEqual(3);
  });

  test('the client no longer carries a second, unread cap', () => {
    const src = read('src/services/messagesService.js');
    expect(src).not.toContain('CLIENT_SIDE_MAX_PARTICIPANTS');
    expect(src).not.toMatch(/GROUP_MAX_PARTICIPANTS:\s*250/);
    expect(src).toContain("from '../shared/messagingLimits.cjs'");
  });

  test('firestore.rules enforces the same number', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain(
      `request.resource.data.get('participants', []).size() <= ${limits.GROUP_MAX_PARTICIPANTS}`,
    );
  });
});
