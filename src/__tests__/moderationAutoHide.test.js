import { beforeAll, describe, expect, test } from '@jest/globals';

/**
 * Report-threshold auto-hide.
 *
 * `reportCount` used to be incremented on the target and never read: three
 * people could report a post and it stayed live until a moderator opened the
 * queue. The hide is only honest if it (a) uses the field every read path
 * already gates on, (b) is reversible when the reports are dismissed, and
 * (c) never resurrects content a human removed.
 *
 * No Firestore emulator is required (and none is available in every CI image),
 * so the module runs against a small in-memory Firestore double that implements
 * exactly the surface it uses: `doc().get()/update()`, `runTransaction`,
 * `FieldValue.serverTimestamp()` and `FieldValue.delete()`. The assertions are
 * on the resulting document state, which is what the read rules see.
 */

const SERVER_TS = Symbol('serverTimestamp');
const DELETE = Symbol('delete');

const docs = new Map();

function makeRef(path) {
  return {
    path,
    get id() { return path.split('/').pop(); },
    async get() {
      const data = docs.get(path);
      return {
        exists: data !== undefined,
        data: () => data,
        ref: makeRef(path),
      };
    },
    async set(value, options = {}) {
      const current = options.merge ? { ...(docs.get(path) || {}) } : {};
      docs.set(path, mergePatch(current, value));
    },
    async update(patch) {
      const current = docs.get(path);
      if (!current) throw new Error(`No document to update: ${path}`);
      docs.set(path, mergePatch(current, patch));
    },
  };
}

function applySentinels(patch) {
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === SERVER_TS) out[key] = new Date();
    else if (value === DELETE) out[key] = DELETE;
    else out[key] = value;
  }
  return out;
}

/** Merge a patch into the stored document, honouring FieldValue.delete(). */
function mergePatch(base, patch) {
  const next = { ...base, ...applySentinels(patch) };
  for (const [key, value] of Object.entries(next)) {
    if (value === DELETE) delete next[key];
  }
  return next;
}

const fakeDb = {
  doc: (path) => makeRef(path),
  runTransaction: async (fn) => fn({
    get: (ref) => ref.get(),
    update: (ref, patch) => ref.update(patch),
    set: (ref, value, options) => ref.set(value, options),
  }),
};

// The module exports the factory the production helpers are built from, so the
// decision runs against the double above with no emulator and no mock of the
// code under test.
let moderation;
let threshold;

beforeAll(async () => {
  moderation = await import('../../functions/moderation.js');
  threshold = moderation.createReportThreshold({
    db: fakeDb,
    fieldValue: {
      serverTimestamp: () => SERVER_TS,
      delete: () => DELETE,
    },
    resolveSnapshot: async (type, targetId) => {
      const collection = { post: 'posts', comment: 'comments', video: 'posts', story: 'stories' }[type];
      if (!collection) return null;
      return makeRef(`${collection}/${targetId}`).get();
    },
  });
});

const seedPost = (id, extra = {}) => {
  docs.set(`posts/${id}`, {
    authorId: 'author-1',
    status: 'published',
    moderationStatus: 'approved',
    isDeleted: false,
    content: 'hello',
    ...extra,
  });
};

describe('report threshold auto-hide', () => {
  test('three reports hide a published post, a fourth is idempotent', async () => {
    seedPost('auto-hide-post');
    expect(await threshold.countReportAndMaybeHide('post', 'auto-hide-post'))
      .toEqual({ reportCount: 1, autoHidden: false });
    await threshold.countReportAndMaybeHide('post', 'auto-hide-post');
    expect(await threshold.countReportAndMaybeHide('post', 'auto-hide-post'))
      .toEqual({ reportCount: 3, autoHidden: true });

    const hidden = docs.get('posts/auto-hide-post');
    expect(hidden.status).toBe('under_review');
    expect(hidden.moderationStatus).toBe('pending_review');
    expect(hidden.autoHiddenReason).toBe('report_threshold');

    const fourth = await threshold.countReportAndMaybeHide('post', 'auto-hide-post');
    expect(fourth).toEqual({ reportCount: 4, autoHidden: false });
    expect(docs.get('posts/auto-hide-post').status).toBe('under_review');
  });

  test('a dismissed report restores content hidden only by the threshold', async () => {
    seedPost('restore-post');
    for (let i = 0; i < 3; i += 1) await threshold.countReportAndMaybeHide('post', 'restore-post');
    expect(docs.get('posts/restore-post').status).toBe('under_review');

    const released = await threshold.releaseReport('post', 'restore-post');
    expect(released).toEqual({ reportCount: 2, restored: true });
    const restored = docs.get('posts/restore-post');
    expect(restored.status).toBe('published');
    expect(restored.moderationStatus).toBe('approved');
    expect(restored.autoHiddenReason).toBeUndefined();
  });

  test('a human removal is never undone by a dismissal', async () => {
    seedPost('removed-post');
    for (let i = 0; i < 3; i += 1) await threshold.countReportAndMaybeHide('post', 'removed-post');
    Object.assign(docs.get('posts/removed-post'), { isDeleted: true, moderationStatus: 'removed' });

    expect((await threshold.releaseReport('post', 'removed-post')).restored).toBe(false);
    const removed = docs.get('posts/removed-post');
    expect(removed.isDeleted).toBe(true);
    expect(removed.moderationStatus).toBe('removed');
  });

  test('comments are hidden with the flag the comment readers filter on', async () => {
    docs.set('comments/auto-hide-comment', { userId: 'author-1', content: 'rude', isHidden: false });
    for (let i = 0; i < 3; i += 1) await threshold.countReportAndMaybeHide('comment', 'auto-hide-comment');
    expect(docs.get('comments/auto-hide-comment').isHidden).toBe(true);

    expect((await threshold.releaseReport('comment', 'auto-hide-comment')).restored).toBe(true);
    expect(docs.get('comments/auto-hide-comment').isHidden).toBe(false);
  });

  test('targets without a reversible read gate are counted but not half-hidden', async () => {
    docs.set('stories/auto-hide-story', { userId: 'author-1', isDeleted: false });
    for (let i = 0; i < 3; i += 1) await threshold.countReportAndMaybeHide('story', 'auto-hide-story');
    const story = docs.get('stories/auto-hide-story');
    expect(story.reportCount).toBe(3);
    expect(story.isHidden).toBeUndefined();
    expect(story.status).toBeUndefined();
  });

  test('a missing target is a no-op, not an error', async () => {
    expect(await threshold.countReportAndMaybeHide('post', 'ghost-post'))
      .toEqual({ reportCount: 0, autoHidden: false });
  });
});
