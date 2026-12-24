import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createStoryFanoutTaskEnsurer } = require('../../functions/storyFanout.js');

const Timestamp = {
  now: () => ({ _ms: 1_700_000_000_000, toMillis: () => 1_700_000_000_000 }),
  fromMillis: (ms) => ({ _ms: ms, toMillis: () => ms }),
};

function makeFirestore() {
  const docs = new Map();
  const firestore = {
    collection: () => ({ doc: (id) => ({ id, path: `fanout_tasks/${id}` }) }),
    runTransaction: async (fn) => fn({
      get: async (ref) => ({ exists: docs.has(ref.id) }),
      set: (ref, data) => docs.set(ref.id, data),
    }),
  };
  return { firestore, docs };
}

describe('N670 — direct story publishes still fan out', () => {
  test('a public direct-publish story creates one pending fanout task', async () => {
    const { firestore, docs } = makeFirestore();
    const ensure = createStoryFanoutTaskEnsurer(firestore, { Timestamp });
    const result = await ensure({
      id: 'story_1',
      data: () => ({
        userId: 'author_1',
        type: 'image',
        visibility: 'public',
        status: 'published',
        createdAt: Timestamp.fromMillis(1_700_000_000_000),
        expiresAt: Timestamp.fromMillis(1_700_086_400_000),
      }),
    });

    expect(result).toEqual({ created: true });
    expect(docs.get('story_story_1')).toMatchObject({
      storyId: 'story_1',
      ownerId: 'author_1',
      status: 'pending',
      retries: 0,
      snapshot: { id: 'story_1', userId: 'author_1', visibility: 'public' },
    });
  });

  test('the callable task is left untouched', async () => {
    const { firestore, docs } = makeFirestore();
    docs.set('story_story_2', { storyId: 'story_2', status: 'pending', marker: 'callable' });
    const ensure = createStoryFanoutTaskEnsurer(firestore, { Timestamp });
    const result = await ensure({
      id: 'story_2',
      data: () => ({ userId: 'author_2', visibility: 'public', status: 'published' }),
    });

    expect(result).toEqual({ created: false });
    expect(docs.get('story_story_2').marker).toBe('callable');
  });

  test('private and removed stories do not fan out', async () => {
    const { firestore, docs } = makeFirestore();
    const ensure = createStoryFanoutTaskEnsurer(firestore, { Timestamp });
    expect(await ensure({ id: 'p', data: () => ({ userId: 'u', visibility: 'private', status: 'published' }) }))
      .toEqual({ created: false });
    expect(await ensure({ id: 'd', data: () => ({ userId: 'u', visibility: 'public', isDeleted: true }) }))
      .toEqual({ created: false });
    expect(docs.size).toBe(0);
  });
});
