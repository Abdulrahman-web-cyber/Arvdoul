import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPostExpirySweeper } = require('../../functions/postLifecycle.js');

function makeDb(rows) {
  const updates = [];
  const constraints = [];
  const buildSnapshot = (matchingRows) => ({
    size: matchingRows.length,
    docs: matchingRows.map((row) => ({
      id: row.id,
      data: () => row.data,
      ref: { update: async (patch) => updates.push({ id: row.id, patch }) },
    })),
  });
  const query = {
    where: (field, op, value) => {
      constraints.push({ field, op, value });
      return query;
    },
    orderBy: () => query,
    limit: () => query,
    get: async () => buildSnapshot(rows.filter((row) => constraints.every(({ field, op, value }) => {
      const actual = row.data[field];
      if (op === '==') return actual === value;
      if (op === '<=') return actual <= value;
      return true;
    }))),
  };
  return {
    updates,
    db: { collection: () => query },
  };
}

describe('expired post sweeper', () => {
  test('soft-deletes only expired, live posts and records the reason', async () => {
    const { db, updates } = makeDb([
      { id: 'expired', data: { isDeleted: false, expiresAt: 50 } },
      { id: 'live', data: { isDeleted: false, expiresAt: 150 } },
      { id: 'already-gone', data: { isDeleted: true, expiresAt: 50 } },
    ]);
    const sweep = createPostExpirySweeper({
      database: db,
      fieldValue: { serverTimestamp: () => 'SERVER_TS' },
      now: () => 100,
    });

    await expect(sweep()).resolves.toMatchObject({ scanned: 1, archived: 1, failed: 0 });
    expect(updates).toEqual([
      {
        id: 'expired',
        patch: {
          isDeleted: true,
          deletionReason: 'expired',
          deletedAt: 'SERVER_TS',
          updatedAt: 'SERVER_TS',
        },
      },
    ]);
  });

  test('a failed archive is counted without stopping the batch', async () => {
    const { db } = makeDb([
      { id: 'first', data: { isDeleted: false, expiresAt: 50 } },
      { id: 'second', data: { isDeleted: false, expiresAt: 50 } },
    ]);
    const original = db.collection;
    let call = 0;
    const failingDb = {
      collection: (...args) => {
        const query = original(...args);
        const baseGet = query.get;
        query.get = async () => {
          const snapshot = await baseGet();
          call += 1;
          snapshot.docs[0].ref.update = async () => { throw new Error('write failed'); };
          return snapshot;
        };
        return query;
      },
    };
    const sweep = createPostExpirySweeper({
      database: failingDb,
      fieldValue: { serverTimestamp: () => 'SERVER_TS' },
      now: () => 100,
    });

    await expect(sweep()).resolves.toMatchObject({ scanned: 2, archived: 1, failed: 1 });
    expect(call).toBe(1);
  });
});
