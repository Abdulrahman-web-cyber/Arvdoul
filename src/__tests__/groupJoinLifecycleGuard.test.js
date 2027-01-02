/**
 * Group join lifecycle (N621-N625).
 *
 * An approval-required group could not be joined at all: the client wrote
 * `groupSettings.joinRequests` on a conversation the caller is not a member of,
 * which the `conversations` update rule refuses, and the field it targeted is
 * not the one the server reads. There was also no surface to review a request.
 * These assertions pin the single server-authoritative path.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const server = read('functions/messaging.js');
const callableBody = (name) => {
  const start = server.indexOf(`exports.${name}`);
  expect(start).toBeGreaterThan(-1);
  const rest = server.slice(start + 10);
  const next = rest.indexOf('\nexports.');
  return next === -1 ? rest : rest.slice(0, next);
};

describe('N621 · requestGroupJoin is the only way to ask to join', () => {
  const fn = callableBody('requestGroupJoin');

  test('it is a callable with an auth check and a rate limit', () => {
    expect(server).toMatch(/exports\.requestGroupJoin = functions\.https\.onCall\(/);
    expect(fn).toMatch(/getUserIdFromContext\(context\)/);
    expect(fn).toMatch(/checkRateLimit\(uid, 'requestGroupJoin'/);
  });

  test('it writes the canonical joinRequests map gated by settings.approvalRequired', () => {
    expect(fn).toMatch(/conv\.settings\?\.approvalRequired === true/);
    expect(fn).toMatch(/\[`joinRequests\.\$\{uid\}`\]/);
    expect(fn).not.toMatch(/groupSettings/);
  });

  test('an open group adds the member directly and counts them', () => {
    expect(fn).toMatch(/participants: FieldValue\.arrayUnion\(uid\)/);
    expect(fn).toMatch(/participantCount: FieldValue\.increment\(1\)/);
  });

  test('a blocked owner cannot be joined', () => {
    expect(fn).toMatch(/isPairBlocked\(uid, ownerUid, tx\)/);
    // The helper checks both directions with actor fields, so a legacy block at
    // an arbitrary document id still denies the join.
    const src = read('functions/messaging.js');
    expect(src).toMatch(/collection\('blocks'\)\.where\('blockerId', '==', a\)\.where\('blockedId', '==', b\)/);
    expect(src).toMatch(/collection\('blocks'\)\.where\('blockerId', '==', b\)\.where\('blockedId', '==', a\)/);
  });
});

describe('N622 · the client delegates instead of writing a foreign document', () => {
  const client = read('src/services/messagesService.js');
  const body = client.slice(client.indexOf('async requestToJoinGroup('));
  const fn = body.slice(0, body.indexOf('async ', 10));

  test('it calls the callable', () => {
    expect(fn).toMatch(/FUNCTIONS\.REQUEST_GROUP_JOIN/);
    expect(read('src/services/callableService.js')).toMatch(/REQUEST_GROUP_JOIN: 'requestGroupJoin'/);
  });

  test('it no longer writes groupSettings.joinRequests or reads a legacy approval flag', () => {
    expect(fn).not.toMatch(/groupSettings/);
    expect(fn).not.toMatch(/updateDoc/);
  });

  test('it reports pendingApproval instead of claiming a completed join', () => {
    expect(fn).toMatch(/pendingApproval: Boolean\(res\?\.pendingApproval\)/);
  });
});

describe('N622b · an invite join propagates the pending-approval result', () => {
  const client = read('src/services/messagesService.js');
  const body = client.slice(client.indexOf('async joinGroupViaInvite('));
  const fn = body.slice(0, body.indexOf('async ', 10));

  test('the service returns the callable pendingApproval flag instead of dropping it', () => {
    expect(fn).toMatch(/pendingApproval: res\?\.pendingApproval === true/);
  });
});

describe('N623 · an invite that needs approval is not reported as joined', () => {
  const screen = read('src/screens/JoinGroupScreen.jsx');

  test('pendingApproval short-circuits before the success toast and navigation', () => {
    const idxPending = screen.indexOf('if (res.pendingApproval)');
    const idxNavigate = screen.indexOf("navigate(`/messages/${res.conversationId}`");
    expect(idxPending).toBeGreaterThan(-1);
    expect(idxNavigate).toBeGreaterThan(idxPending);
  });

  test('a pending state is rendered with a real destination', () => {
    expect(screen).toMatch(/status === 'pending'/);
    expect(screen).toMatch(/Request sent/);
  });
});

describe('N624 · reviewers can act on a pending request', () => {
  const screen = read('src/screens/GroupInfoScreen.jsx');

  test('the screen reads the canonical joinRequests map', () => {
    expect(screen).toMatch(/conv\.joinRequests/);
    expect(screen).toMatch(/setJoinRequests/);
  });

  test('approve/decline call the server callable through the service', () => {
    expect(screen).toMatch(/respondGroupJoinRequest\(conversationId, requesterId, decision\)/);
    expect(read('src/services/messagesService.js')).toMatch(/FUNCTIONS\.RESPOND_GROUP_JOIN_REQUEST/);
  });

  test('the section is gated on a reviewer role, not on every member', () => {
    expect(screen).toMatch(/canReviewJoins/);
    expect(screen).toMatch(/conv\.moderators\?\.includes\(user\.uid\)/);
  });
});

describe('N625 · group settings are written where the server reads them', () => {
  const client = read('src/services/messagesService.js');
  const body = client.slice(client.indexOf('async updateGroupInfo('));
  const fn = body.slice(0, body.indexOf('async setUserRole('));

  test('a settings edit is merged onto `settings`, not a parallel map', () => {
    expect(fn).toMatch(/payload\.settings = normalized/);
    expect(fn).toContain('this.updateGroupSettings(conversationId, payload)');
    expect(fn).not.toMatch(/payload\.groupSettings\s*=/);
  });
});

describe('join decisions route the requester somewhere they can open', () => {
  test('a declined request does not open the members-only conversation', () => {
    expect(server).toContain("actionUrl: approved ? `/messages/${conversationId}` : '/messages'");
    expect(server).toContain("type: 'group_join_decision'");
  });
});

describe('Edge gateway must enforce the same group consent contract', () => {
  const edge = read('supabase/functions/social-gateway/index.ts');

  test('create/manage paths check whoCanAddToGroups and the group cap', () => {
    // Both the create and manage paths must consult the same consent helper.
    const consentCalls = edge.match(/canAddTargetToGroupEdge\(caller\.uid, targetUid, caller\.token\)/g) || [];
    expect(consentCalls.length).toBeGreaterThanOrEqual(2);
    expect(edge).toMatch(/GROUP_MAX_PARTICIPANTS/);
    expect(edge).toMatch(/whoCanAddToGroups/);
  });

  test('the canonical joinRequests map is the Edge queue, not a separate collection', () => {
    expect(edge).toMatch(/fieldPaths: \[`joinRequests\.\$\{caller\.uid\}`/);
    expect(edge).toContain('`joinRequests.${requesterId}`');
    // The PATCH body must be a nested map, not a literal dotted field name.
    expect(edge).toContain('joinRequests: { [caller.uid]:');
    expect(edge).not.toMatch(/\[`joinRequests\.\$\{caller\.uid\}`\]:/);
    expect(edge).not.toMatch(/group_join_requests/);
    expect(edge).toContain('pendingJoinRequestCount(conv) >= MAX_PENDING_JOIN_REQUESTS');
    expect(edge).not.toContain('Object.keys(conv.joinRequests || {}).length');
    expect(edge).toContain('await firestoreCommitWrites([');
    expect(edge).toContain('currentDocument: invitePrecondition');
    expect(edge).toContain('isFirestoreConflictError(err)');
  });

  test('an approval-required invite join stays pending', () => {
    expect(edge).toMatch(/pendingApproval: true/);
    expect(edge).toMatch(/readConversationSettings\(conv\)\.approvalRequired === true/);
  });
});
