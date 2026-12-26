/**
 * Account-deletion truthfulness guard (N652).
 *
 * Account deletion may return while durable cleanup is pending. The client
 * must not claim full erasure, but it must sign out if the server already
 * deleted the Firebase Auth identity (the Supabase handler can do this before
 * the remaining Firestore/media cleanup is complete).
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('account deletion', () => {
  const fn = read('functions/user.js');
  const svc = read('src/services/userService.js');
  const screen = read('src/screens/SettingsScreen.jsx');

  test('the work item is persisted before the worker is attempted', () => {
    const start = fn.indexOf('async function enqueueDeletionTask');
    expect(start).toBeGreaterThan(-1);
    const body = fn.slice(start, start + 2000);
    const persistAt = body.indexOf("db.collection('deletion_tasks').doc(`user_${userId}`)");
    const workerGateAt = body.indexOf('if (!deletionWorkerUrl) {');
    expect(persistAt).toBeGreaterThan(-1);
    expect(workerGateAt).toBeGreaterThan(persistAt);
    // The old shape returned before persisting anything; the comment above the
    // fix quotes it, so assert on the ordering only.
  });

  test('a partial cascade is not reported as a successful deletion', () => {
    expect(svc).toMatch(/status === 'completely_deleted'/);
    expect(svc).toMatch(/if \(!completed\) \{/);
    // The partial branch must come before the success return.
    expect(svc.indexOf('if (!completed) {')).toBeLessThan(svc.indexOf("message: 'Account deleted.'"));
  });

  test('a deleted Auth identity is signed out even while data cleanup remains pending', () => {
    expect(svc).toContain('const authIdentityDeleted = data?.authUserDeleted === true || data?.deleted === true;');
    expect(svc).toMatch(/if \(completed \|\| authIdentityDeleted\) \{/);
    expect(svc).toContain('authIdentityDeleted,');
    expect(svc.indexOf('if (completed || authIdentityDeleted)')).toBeLessThan(svc.indexOf('if (!completed) {'));
  });

  test('the settings screen does not toast success on a partial result', () => {
    expect(screen).toMatch(/if \(result\?\.success === false\) \{/);
    expect(screen).toMatch(/toast\.error\(result\.message \|\| t\('settings\.accountDeleteFailed'\)\);/);
  });

  test('deleting users/{uid} also removes its own subcollections', () => {
    expect(fn).toContain('USER_SUBCOLLECTIONS');
    for (const name of ['notifications', 'liked_posts', 'saved_posts', 'saved_videos', 'profile_info', 'feeds']) {
      expect(fn).toContain(`'${name}'`);
    }
    expect(fn).toMatch(/deleteSubcollectionsSequentially\(userDocRef, USER_SUBCOLLECTIONS\)/);
  });

  test('a failed subcollection cleanup is retried instead of reported complete', () => {
    expect(fn).toContain("recordCleanupFailure('users_subcollections')");
    expect(fn).toContain("recordCleanupFailure('users_private')");
    expect(fn).toContain("recordCleanupFailure('user_settings')");
    expect(fn).toContain('if (remaining.length > 0) await enqueueDeletionTask(userId, remaining, cursors);');
    expect(fn).not.toMatch(/cleanup hit safety limit/);
    expect(fn).toContain('pageQuery.startAfter(last)');
  });

  test('the auth credential is deleted by default, not left behind', () => {
    expect(fn).toContain("process.env.PRESERVE_AUTH_USER === 'true'");
    expect(fn).toMatch(/await admin\.auth\(\)\.deleteUser\(userId\)/);
    expect(fn).toContain("'data_deleted_auth_pending'");
    expect(fn).toContain('return { success: status === \'completely_deleted\', status, totalDeleted };');
  });

  test('a durable deletion task is drained by a scheduled consumer (T01)', () => {
    expect(fn).toContain('exports.processDeletionTasks = functions.pubsub');
    expect(fn).toMatch(/where\('status', '==', 'pending'\)/);
    expect(fn).toMatch(/await deleteUserDataHandler\(/);
    // A resumed run must not be throttled by the caller's hourly limit.
    expect(fn).toMatch(/if \(!context\?\.arvdoulSystem\) \{/);
    // The task id is deterministic, so re-enqueueing cannot grow the queue.
    expect(fn).toContain('doc(`user_${userId}`)');
  });
});
