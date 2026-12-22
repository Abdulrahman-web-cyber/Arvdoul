import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createReportThreshold } = require('../../functions/moderation.js');

function makeStore(initial = {}) {
  const store = JSON.parse(JSON.stringify(initial));
  const db = {
    runTransaction: async (fn) => fn({
      get: async (ref) => ({
        exists: Object.prototype.hasOwnProperty.call(store, ref.id),
        data: () => store[ref.id],
      }),
      update: (ref, patch) => {
        const next = { ...store[ref.id] };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        store[ref.id] = next;
      },
    }),
  };
  const resolveSnapshot = async (type, id) => ({
    exists: Object.prototype.hasOwnProperty.call(store, id),
    ref: { id, type },
    data: () => store[id],
  });
  return { store, db, resolveSnapshot };
}

const fieldValue = { serverTimestamp: () => 'SERVER_TS', delete: () => undefined };

describe('report threshold auto-hide', () => {
  test('a post is hidden on the third distinct report', async () => {
    const { store, db, resolveSnapshot } = makeStore({
      p1: { status: 'published', reportCount: 0 },
    });
    const { countReportAndMaybeHide } = createReportThreshold({ db, fieldValue, resolveSnapshot });

    expect(await countReportAndMaybeHide('post', 'p1')).toMatchObject({ reportCount: 1, autoHidden: false });
    expect(await countReportAndMaybeHide('post', 'p1')).toMatchObject({ reportCount: 2, autoHidden: false });
    expect(await countReportAndMaybeHide('post', 'p1')).toMatchObject({ reportCount: 3, autoHidden: true });
    expect(store.p1.status).toBe('under_review');
    expect(store.p1.moderationStatus).toBe('pending_review');
    expect(store.p1.autoHiddenReason).toBe('report_threshold');
  });

  test('a comment flips isHidden, not status', async () => {
    const { store, db, resolveSnapshot } = makeStore({ c1: { isHidden: false, reportCount: 2 } });
    const { countReportAndMaybeHide } = createReportThreshold({ db, fieldValue, resolveSnapshot });
    expect(await countReportAndMaybeHide('comment', 'c1')).toMatchObject({ reportCount: 3, autoHidden: true });
    expect(store.c1.isHidden).toBe(true);
  });

  test('a dismissal restores content hidden only by the threshold', async () => {
    const { store, db, resolveSnapshot } = makeStore({
      p1: {
        status: 'under_review',
        reportCount: 3,
        moderationStatus: 'pending_review',
        autoHiddenReason: 'report_threshold',
        autoHiddenAt: 'TS',
      },
    });
    const { releaseReport } = createReportThreshold({ db, fieldValue, resolveSnapshot });
    expect(await releaseReport('post', 'p1')).toMatchObject({ reportCount: 2, restored: true });
    expect(store.p1.status).toBe('published');
    expect(store.p1.moderationStatus).toBe('approved');
    expect(store.p1.autoHiddenReason).toBeUndefined();
  });

  test('a human removal is never undone by a dismissal', async () => {
    const { store, db, resolveSnapshot } = makeStore({
      p1: { status: 'under_review', reportCount: 3, moderationStatus: 'removed' },
    });
    const { releaseReport } = createReportThreshold({ db, fieldValue, resolveSnapshot });
    expect(await releaseReport('post', 'p1')).toMatchObject({ reportCount: 2, restored: false });
    expect(store.p1.status).toBe('under_review');
  });

  test('types with no reversible read gate are counted but not half-hidden', async () => {
    const { store, db, resolveSnapshot } = makeStore({ s1: { reportCount: 0 } });
    const { countReportAndMaybeHide } = createReportThreshold({ db, fieldValue, resolveSnapshot });
    expect(await countReportAndMaybeHide('story', 's1')).toMatchObject({ reportCount: 1, autoHidden: false });
    expect(store.s1.status).toBeUndefined();
    expect(store.s1.isHidden).toBeUndefined();
  });
});
