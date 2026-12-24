// Direct story publishes (the callable-unavailable fallback) cannot write
// `fanout_tasks`, because the rules make that collection server-only. This
// trigger closes the gap: every published public story gets a fanout task,
// and the transaction leaves the callable's task untouched.
function createStoryFanoutTaskEnsurer(firestore, { Timestamp } = {}) {
  if (!Timestamp || typeof Timestamp.now !== 'function') {
    throw new Error('createStoryFanoutTaskEnsurer requires a Timestamp implementation');
  }
  return async function ensureStoryFanoutTask(snap) {
    const story = snap.data();
    if (!story || story.isDeleted === true) return { created: false };
    if (story.status && story.status !== 'published') return { created: false };
    if (story.visibility === 'private') return { created: false };

    const nowTs = Timestamp.now();
    const createdAt = typeof story.createdAt?.toMillis === 'function' ? story.createdAt : nowTs;
    const expiresAt = typeof story.expiresAt?.toMillis === 'function'
      ? story.expiresAt
      : Timestamp.fromMillis(createdAt.toMillis() + 24 * 60 * 60 * 1000);
    const taskRef = firestore.collection('fanout_tasks').doc(`story_${snap.id}`);

    return firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(taskRef);
      if (existing.exists) return { created: false };
      transaction.set(taskRef, {
        storyId: snap.id,
        ownerId: story.userId,
        snapshot: {
          id: snap.id,
          userId: story.userId,
          type: story.type,
          visibility: story.visibility,
          createdAt,
          expiresAt,
        },
        status: 'pending',
        retries: 0,
        createdAt: nowTs,
        updatedAt: nowTs,
      });
      return { created: true };
    });
  };
}

module.exports = { createStoryFanoutTaskEnsurer };
