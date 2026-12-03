/**
 * Account-deletion truthfulness guard (N652).
 *
 * The cascade offloads work past 2,000 documents and returns BEFORE deleting
 * `users/{uid}` and the auth user. When the offload was silently skipped (no
 * worker URL configured) the account survived intact while the UI announced
 * "Account deleted." These assertions keep the report honest and the work item
 * durable.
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
    expect(svc).toMatch(/status !== 'partial_with_offload'/);
    expect(svc).toMatch(/if \(!completed\) \{/);
    // The partial branch must come before the success return.
    expect(svc.indexOf('if (!completed) {')).toBeLessThan(svc.indexOf("message: 'Account deleted.'"));
  });

  test('the settings screen does not toast success on a partial result', () => {
    expect(screen).toMatch(/if \(result\?\.success === false\) \{/);
    expect(screen).toMatch(/toast\.error\(result\.message \|\| t\('settings\.accountDeleteFailed'\)\);/);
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
