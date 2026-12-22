import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPostAccess } = require('../../functions/postAccess.js');

function fakeDb() {
  const query = (name, filters = []) => ({
    __name: name,
    __filters: filters,
    where(field, op, value) {
      return query(name, [...filters, { field, op, value }]);
    },
    limit() {
      return this;
    },
    doc(id) {
      return { path: `${name}/${id}` };
    },
  });
  return { collection: (name) => query(name) };
}

function fakeTx(docs) {
  return {
    get: async (ref) => {
      if (ref.__filters) {
        const rows = Object.entries(docs).filter(([path, data]) => (
          path.startsWith(`${ref.__name}/`) &&
          ref.__filters.every(({ field, value }) => data?.[field] === value)
        ));
        return {
          empty: rows.length === 0,
          docs: rows.map(([path, data]) => ({ path, data: () => data })),
        };
      }
      return {
        exists: Object.prototype.hasOwnProperty.call(docs, ref.path),
        data: () => docs[ref.path],
      };
    },
  };
}

const basePost = {
  authorId: 'author',
  isDeleted: false,
  status: 'published',
  visibility: 'public',
  authorIsPrivate: false,
};

async function decide({ post = basePost, docs = {}, uid = 'viewer', now = () => Date.now() } = {}) {
  const access = createPostAccess({ db: fakeDb(), now });
  await access.assertVisible(fakeTx(docs), post, uid);
}

async function expectCode(promise, code) {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('post access for callables', () => {
  test('a public published poll is votable by a signed-in non-author', async () => {
    await expect(decide()).resolves.toBeUndefined();
  });

  test('deleted, unpublished and expired posts fail closed', async () => {
    await expectCode(decide({ post: { ...basePost, isDeleted: true } }), 'not-found');
    await expectCode(decide({ post: { ...basePost, isDeleted: undefined } }), 'not-found');
    await expectCode(decide({ post: { ...basePost, status: 'scheduled' } }), 'not-found');
    await expectCode(decide({ post: { ...basePost, expiresAt: new Date(Date.now() - 1000) } }), 'not-found');
  });

  test('a block in either direction denies the vote', async () => {
    await expectCode(decide({ docs: { 'blocks/viewer_author': { blockerId: 'viewer', blockedId: 'author' } } }), 'permission-denied');
    await expectCode(decide({ docs: { 'blocks/author_viewer': { blockerId: 'author', blockedId: 'viewer' } } }), 'permission-denied');
  });

  test('a private author requires an approved follow edge', async () => {
    const post = { ...basePost, authorIsPrivate: true };
    await expectCode(decide({ post }), 'permission-denied');
    await expect(decide({ post, docs: { 'follows/viewer_author': { followerId: 'viewer', followingId: 'author' } } })).resolves.toBeUndefined();
  });

  test('followers and friends visibility require the matching edges', async () => {
    const followers = { ...basePost, visibility: 'followers' };
    await expectCode(decide({ post: followers }), 'permission-denied');
    await expect(decide({ post: followers, docs: { 'follows/viewer_author': { followerId: 'viewer', followingId: 'author' } } })).resolves.toBeUndefined();

    const friends = { ...basePost, visibility: 'friends' };
    await expectCode(decide({ post: friends, docs: { 'follows/viewer_author': { followerId: 'viewer', followingId: 'author' } } }), 'permission-denied');
    await expect(decide({
      post: friends,
      docs: {
        'follows/viewer_author': { followerId: 'viewer', followingId: 'author' },
        'follows/author_viewer': { followerId: 'author', followingId: 'viewer' },
      },
    })).resolves.toBeUndefined();
  });

  test('skipBlocks is only for a caller that already proved the pair unblocked', async () => {
    const access = createPostAccess({ db: fakeDb() });
    const blocked = fakeTx({ 'blocks/viewer_author': { blockerId: 'viewer', blockedId: 'author' } });
    await expect(access.assertVisible(blocked, basePost, 'viewer', { skipBlocks: true }))
      .resolves.toBeUndefined();
    // A private author still fails closed even when the block reads are skipped.
    await expectCode(
      access.assertVisible(blocked, { ...basePost, authorIsPrivate: true }, 'viewer', { skipBlocks: true }),
      'permission-denied'
    );
  });

  test('the post view counter gates on the same visibility decision', () => {
    const analytics = fs.readFileSync(path.resolve(process.cwd(), 'functions/analytics.js'), 'utf8');
    expect(analytics).toMatch(/createPostAccess\(\{ db \}\)\.assertVisible\(/);
    expect(analytics).toMatch(/skipBlocks: true/);
  });

  test('community polls follow the community privacy and membership', async () => {
    const post = { ...basePost, visibility: 'community', communityId: 'c1' };
    await expect(decide({
      post,
      docs: { 'communities/c1': { privacy: 'public', members: {} } },
    })).resolves.toBeUndefined();
    await expectCode(decide({
      post,
      docs: { 'communities/c1': { privacy: 'private', members: {} } },
    }), 'permission-denied');
    await expect(decide({
      post,
      docs: { 'communities/c1': { privacy: 'private', members: { viewer: 'member' } } },
    })).resolves.toBeUndefined();
    await expectCode(decide({ post, docs: {} }), 'not-found');
  });

  test('an unknown visibility fails closed', async () => {
    await expectCode(decide({ post: { ...basePost, visibility: undefined } }), 'permission-denied');
    await expectCode(decide({ post: { ...basePost, visibility: 'unlisted' } }), 'permission-denied');
  });

  test('the author may vote on their own published, visible poll', async () => {
    await expect(decide({ uid: 'author', post: { ...basePost, authorIsPrivate: true, visibility: 'friends' } }))
      .resolves.toBeUndefined();
  });

  test('the poll and Q&A callables are wired to the visibility check', () => {
    const polls = fs.readFileSync(path.resolve(process.cwd(), 'functions/polls.js'), 'utf8');
    expect(polls).toContain('postAccess.assertVisible(t, post, uid)');
    const questions = fs.readFileSync(path.resolve(process.cwd(), 'functions/questions.js'), 'utf8');
    expect(questions).toContain('postAccess.assertVisible(t, postData, uid)');
    expect(questions).toContain('loadQuestionAnswers(postId, t, uid)');
    expect(questions).toContain('skipVisibility: true');
  });
});
