import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Phase 2 identity, profile and social graph contracts', () => {
  test('the app shell cannot render protected children before auth resolves', () => {
    const guard = read('src/app/AppStateGuard.jsx');
    expect(guard).not.toContain('hasStoredAuthSession');
    expect(guard).toContain('if (decision.wait)');
    expect(guard).toContain('<AuthPendingCanvas');
    expect(guard).not.toMatch(/if \(!onSpecialAuthRoute && \(isAuthenticated \|\|/);
  });

  test('relationship resolution fails closed instead of fabricating an empty edge', () => {
    const service = read('src/services/userService.js');
    const start = service.indexOf('async getRelationshipState(');
    const end = service.indexOf('\n  peekRelationshipState(', start);
    const method = service.slice(start, end);
    expect(method).toContain("unresolved.code = 'relationship/unresolved'");
    expect(method).toContain('throw unresolved');
    expect(method).not.toContain('canMessage: false, canViewPrivate: false');
  });

  test('friend removal removes both directions atomically and has a real surface', () => {
    const service = read('src/services/userService.js');
    const start = service.indexOf('async removeFriend(');
    const end = service.indexOf('async getFriendRequests(', start);
    const method = service.slice(start, end);
    expect(method).toContain("`${userId}_${friendId}`");
    expect(method).toContain("`${friendId}_${userId}`");
    expect(method).toContain('removedForward');
    expect(method).toContain('removedReverse');
    expect(method).toContain("action: 'unfriend'");
    expect(method).toContain('{ strict: true }');
    expect(read('src/screens/Profile/ConnectionsScreen.jsx')).toContain('handleRemoveFriend');
    expect(read('src/screens/Profile/ProfilePublicScreen.jsx')).toContain('handleRemoveFriend');
    expect(read('src/components/profile/ProfileOptionsMenu.jsx')).toContain('Remove Friend');
    expect(read('src/services/messagesService.js')).toContain('return us.removeFriend(uid, fid);');
    expect(service).toContain("['declined', 'cancelled', 'accepted']");
    expect(read('firestore.rules')).toContain("status in ['cancelled', 'declined', 'accepted']");
  });

  test('QR identity resolution is verified server-side before the profile read', () => {
    const handler = read('supabase/functions/_shared/profileIdentityHandlers.ts');
    expect(handler).toContain('checkBlockedPairServer');
    expect(handler).toContain('profile.isPrivate === true');
    expect(handler).toContain('available: false');
    expect(handler).toContain('users/${uid}');
    expect(handler).toContain('firestoreRunQuery');
    expect(handler).toContain("fieldPath: 'followingId'");
    expect(read('supabase/functions/social-gateway/index.ts')).toContain("rpc === 'resolveProfileIdentity'");
    expect(read('src/services/supabaseEdgeClient.js')).toContain("resolveProfileIdentity: { fn: 'social-gateway'");
    expect(read('src/components/profile/ProfileQRScannerModal.jsx')).toContain('await userService.resolveQrIdentity(');
  });


  test('suspended and banned accounts land on an explicit status screen', () => {
    const guard = read('src/app/AppStateGuard.jsx');
    expect(guard).toContain('getAccountRestriction()');
    expect(guard).toContain("authState === 'banned'");
    expect(guard).toContain('to="/account-status"');
    expect(read('src/context/AuthContext.jsx')).toContain('setAccountRestriction(status');
    expect(read('src/routes/AppRoutes.jsx')).toContain('path="/account-status"');
    expect(read('src/screens/AccountStatusScreen.jsx')).toContain('Contact support');
    expect(read('src/utils/accountRestriction.js')).toContain("parsed.status !== 'banned'");
  });

  test('the profile editor exposes first and last name as scoped identity fields', () => {
    const editor = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(editor).toContain("'displayName', 'firstName', 'lastName', 'username'");
    expect(editor).toContain('name="firstName"');
    expect(editor).toContain('name="lastName"');
    expect(editor).toContain('firstName: singleLine(form.firstName)');
  });

  test('first and last names remain a fallback public display identity', () => {
    const readModel = read('src/services/profileReadModel.js');
    expect(readModel).toContain('const composedName = [profile.firstName, profile.lastName]');
    expect(readModel).toContain('...displayCandidates, composedName');
  });
});
