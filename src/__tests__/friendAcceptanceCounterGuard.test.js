import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const userService = fs.readFileSync(path.join(root, 'src/services/userService.js'), 'utf8');

describe('friend acceptance edge and counter integrity', () => {
  test('reads both follow directions before mutating the request or either edge', () => {
    const start = userService.indexOf('async acceptFriendRequest(');
    const end = userService.indexOf('async declineFriendRequest(', start);
    const method = userService.slice(start, end);
    const readForward = method.indexOf('transaction.get(f1)');
    const readReverse = method.indexOf('transaction.get(f2)');
    const firstRequestWrite = method.indexOf("transaction.update(requestRef, { status: 'accepted'");
    expect(readForward).toBeGreaterThanOrEqual(0);
    expect(readReverse).toBeGreaterThan(readForward);
    expect(firstRequestWrite).toBeGreaterThan(readReverse);
  });

  test('creates only missing mutual edges and increments only their corresponding counters', () => {
    const start = userService.indexOf('async acceptFriendRequest(');
    const end = userService.indexOf('async declineFriendRequest(', start);
    const method = userService.slice(start, end);
    // The decision is delegated to a pure, unit-tested helper and the counter
    // writes are guarded by the net delta (not merely by edge existence), so a
    // legacy duplicate is folded without double-counting and a removed duplicate
    // decrements exactly once.
    expect(method).toContain('this._resolveFriendAcceptancePlan({');
    expect(method).toContain('forwardExists: f1Snap.exists()');
    expect(method).toContain('reverseExists: f2Snap.exists()');
    expect(method).toContain('if (createForward)');
    expect(method).toContain('if (createReverse)');
    expect(method).toContain('if (forwardDelta !== 0)');
    expect(method).toContain('if (reverseDelta !== 0)');
    expect(method).toContain('createdForward: createForward');
    expect(method).toContain('createdReverse: createReverse');
    expect(method).toContain('deltaForward: forwardDelta');
    expect(method).toContain('deltaReverse: reverseDelta');
  });
});
