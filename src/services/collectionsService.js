// src/services/collectionsService.js
//
// User-curated collections of saved posts. Cursor-paginated, owner-scoped,
// with cache invalidation via the central CacheManager.

import { getFirestoreInstance } from '../firebase/firebase.js';
import { cacheManager } from '../utils/CacheManager.js';
import { auditLogger } from '../utils/AuditLogger.js';

const PAGE_SIZE = 20;

class CollectionsService {
  constructor() {
    this.firestore = null;
    this.initialized = false;
    this.cache = cacheManager.namespace('collections', 5 * 60 * 1000);
  }

  async ensureInitialized() {
    if (this.initialized) return;
    this.firestore = await getFirestoreInstance();
    this.initialized = true;
  }

  _invalidate(userId) {
    this.cache.invalidatePattern(`*${userId}*`);
  }

  async createCollection(userId, { name, description = '' }) {
    await this.ensureInitialized();
    const { collection, addDoc, serverTimestamp } = await import('firebase/firestore');
    const nameClean = String(name || '').trim().slice(0, 60);
    if (!nameClean) throw new Error('Collection name is required.');
    const ref = await addDoc(collection(this.firestore, 'collections'), {
      userId,
      name: nameClean,
      description: String(description || '').slice(0, 200),
      itemCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    this._invalidate(userId);
    auditLogger.log('collections.create', { userId, meta: { collectionId: ref.id } });
    return { success: true, collectionId: ref.id };
  }

  async getCollections(userId, options = {}) {
    await this.ensureInitialized();
    const { collection, query, where, orderBy, limit, startAfter, getDocs, doc, getDoc } = await import('firebase/firestore');
    const pageSize = options.limit || PAGE_SIZE;
    const cacheKey = `user_${userId}_${pageSize}_${options.cursor || ''}`;
    if (options.cacheFirst !== false) {
      const cached = this.cache.get(cacheKey);
      if (cached) return { ...cached, cached: true };
    }
    let q = query(
      collection(this.firestore, 'collections'),
      where('userId', '==', userId),
      orderBy('updatedAt', 'desc'),
      limit(pageSize)
    );
    if (options.cursor) {
      const cursorRef = doc(this.firestore, 'collections', options.cursor);
      const cursorSnap = await getDoc(cursorRef);
      if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
    }
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const hasMore = snap.docs.length === pageSize;
    const nextCursor = hasMore && snap.docs.length ? snap.docs[snap.docs.length - 1].id : null;
    const result = { success: true, collections: items, hasMore, nextCursor };
    this.cache.set(cacheKey, result);
    return result;
  }

  async deleteCollection(userId, collectionId) {
    await this.ensureInitialized();
    const { doc, getDoc, writeBatch, collection, query, limit, getDocs } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'collections', collectionId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return { success: false, error: 'Collection not found.' };
    if (snap.data().userId !== userId) throw new Error('Not authorized.');

    const itemsCol = collection(this.firestore, 'collections', collectionId, 'items');
    while (true) {
      const itemsSnap = await getDocs(query(itemsCol, limit(450)));
      if (itemsSnap.empty || itemsSnap.docs.length === 0) break;
      const itemsBatch = writeBatch(this.firestore);
      itemsSnap.docs.forEach((d) => itemsBatch.delete(d.ref));
      await itemsBatch.commit();
      if (itemsSnap.docs.length < 450) break;
    }

    const batch = writeBatch(this.firestore);
    batch.delete(ref);
    await batch.commit();
    this._invalidate(userId);
    auditLogger.log('collections.delete', { userId, meta: { collectionId } });
    return { success: true };
  }

  async addToCollection(userId, collectionId, post) {
    await this.ensureInitialized();
    const { collection, doc, runTransaction, increment, serverTimestamp } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'collections', collectionId);
    // Deterministic item id makes a duplicate submit idempotent instead of
    // adding the same post twice and double-counting `itemCount`.
    const itemRef = post?.id
      ? doc(collection(this.firestore, 'collections', collectionId, 'items'), String(post.id))
      : doc(collection(this.firestore, 'collections', collectionId, 'items'));

    // `itemCount` is the size of the `items` subcollection, so the item write
    // and the counter bump must be one atomic unit. A read-modify-write
    // (`(data.itemCount || 0) + 1` from a stale `getDoc`) lost an update under
    // two concurrent adds, and a duplicate submit double-counted — the
    // transaction re-reads the counter and `increment` is atomic, so N
    // concurrent adds land on exactly N.
    const result = await runTransaction(this.firestore, async (tx) => {
      const [snap, existingItem] = await Promise.all([tx.get(ref), tx.get(itemRef)]);
      if (!snap.exists()) throw new Error('Collection not found.');
      const data = snap.data();
      if (data.userId !== userId) throw new Error('Not authorized.');
      if (existingItem.exists()) return { success: true, alreadyAdded: true, itemId: itemRef.id };
      tx.set(itemRef, {
        postId: post.id,
        snapshot: post,
        addedAt: serverTimestamp(),
      });
      tx.update(ref, { itemCount: increment(1), updatedAt: serverTimestamp() });
      return { success: true, alreadyAdded: false, itemId: itemRef.id };
    });
    this._invalidate(userId);
    return result;
  }

  async removeFromCollection(userId, collectionId, itemId) {
    await this.ensureInitialized();
    const { doc, runTransaction, increment, serverTimestamp } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'collections', collectionId);
    const itemRef = doc(this.firestore, 'collections', collectionId, 'items', itemId);

    // Idempotent + atomic: only decrement when the item actually existed, so a
    // retry (or two concurrent removes of the same item) cannot drive the
    // counter negative. The previous `Math.max(0, …)` clamp hid that drift
    // instead of preventing it.
    const result = await runTransaction(this.firestore, async (tx) => {
      const [colSnap, itemSnap] = await Promise.all([tx.get(ref), tx.get(itemRef)]);
      if (!colSnap.exists()) return { success: false };
      const data = colSnap.data();
      if (data.userId !== userId) throw new Error('Not authorized.');
      if (!itemSnap.exists()) return { success: true, alreadyRemoved: true };
      tx.delete(itemRef);
      tx.update(ref, { itemCount: increment(-1), updatedAt: serverTimestamp() });
      return { success: true };
    });
    this._invalidate(userId);
    return result;
  }

  async getCollectionItems(userId, collectionId, options = {}) {
    await this.ensureInitialized();
    const { collection, query, orderBy, limit, startAfter, getDocs, doc, getDoc } = await import('firebase/firestore');
    const pageSize = options.limit || PAGE_SIZE;
    let q = query(
      collection(this.firestore, 'collections', collectionId, 'items'),
      orderBy('addedAt', 'desc'),
      limit(pageSize)
    );
    if (options.cursor) {
      const cursorRef = doc(this.firestore, 'collections', collectionId, 'items', options.cursor);
      const cursorSnap = await getDoc(cursorRef);
      if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
    }
    const snap = await getDocs(q);
    let items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (userId && items.length > 0) {
      // A collection row is a saved snapshot, not a grant of access. Re-resolve
      // each live post so a post made private/deleted after it was collected
      // disappears, and hidden authors are dropped by the same helper.
      const { getFirestoreService } = await import('./firestoreService.js');
      const candidates = items
        .map((item) => {
          const snapshot = item.snapshot && typeof item.snapshot === 'object' ? item.snapshot : {};
          const postId = snapshot.id || item.postId || item.id;
          return postId ? { ...snapshot, id: postId } : null;
        })
        .filter(Boolean);
      const livePosts = await getFirestoreService()._revalidateViewerListPosts(candidates, userId);
      const liveById = new Map(livePosts.map((post) => [post.id, post]));
      items = items
        .map((item) => {
          const snapshot = item.snapshot && typeof item.snapshot === 'object' ? item.snapshot : {};
          const postId = snapshot.id || item.postId || item.id;
          const live = postId ? liveById.get(postId) : null;
          if (!live) return null;
          return { ...item, snapshot: { ...snapshot, ...live } };
        })
        .filter(Boolean);
    }
    const hasMore = snap.docs.length === pageSize;
    const nextCursor = hasMore && snap.docs.length ? snap.docs[snap.docs.length - 1].id : null;
    return { success: true, items, hasMore, nextCursor };
  }

  /**
   * A `sharedWith` collaborative-list feature was never wired: nothing called
   * this method, the rules grant a collection read only to its `userId` owner
   * (so a "shared" user could never read it), and the UI rendered only the
   * owner's own collections. The method is removed rather than left as a
   * control that cannot work.
   */
}

export function getCollectionsService() {
  if (!collectionsServiceInstance) collectionsServiceInstance = new CollectionsService();
  return collectionsServiceInstance;
}
let collectionsServiceInstance = null;

export default getCollectionsService;
