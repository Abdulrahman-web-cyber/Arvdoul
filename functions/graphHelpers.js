// Bounded graph-edge reads shared by the server feed/story/video paths.
//
// `blocks`/`mutes`/`restricts` are per-user and unbounded in principle. A
// single `.limit(500)` read silently stopped hiding after the 500th edge, so a
// heavily-blocked viewer saw content from accounts they had blocked. Page the
// query with a cursor instead: every edge is read, but each request stays
// bounded.
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const PAGE_SIZE = 500;

async function readAllEdgeIds(collectionName, actorField, idField, uid, pageSize = PAGE_SIZE) {
  const ids = new Set();
  if (!uid) return ids;
  let cursor = null;
  for (;;) {
    let query = db.collection(collectionName)
      .where(actorField, '==', uid)
      .limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    snap.forEach((docSnap) => {
      const value = docSnap.data()?.[idField];
      if (typeof value === 'string' && value) ids.add(value);
    });
    if (snap.size < pageSize) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  return ids;
}

/** Both directions of the block graph for one viewer. */
async function readMutualBlockIds(uid) {
  const [outgoing, incoming] = await Promise.all([
    readAllEdgeIds('blocks', 'blockerId', 'blockedId', uid),
    readAllEdgeIds('blocks', 'blockedId', 'blockerId', uid),
  ]);
  const ids = new Set([...outgoing, ...incoming]);
  ids.delete(uid);
  return ids;
}

module.exports = { readAllEdgeIds, readMutualBlockIds };
