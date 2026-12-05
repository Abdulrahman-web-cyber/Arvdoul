/**
 * Replaces direct `increment()` on hot documents (likes, follows, views,
 * saves, gifts) with sharded counters. Each logical counter is spread over
 * N shard documents; writes hit a random shard (spreading write contention),
 * reads sum all shards and cache the result for a short TTL.
 *
 * Backward compatibility:
 * - If no shards exist for a counter, reads fall back to the legacy value
 *   on the source document (e.g. `post.stats.likes`), so existing data and
 *   callers keep working during migration.
 * - `incrementInTransaction()` lets callers keep their existing Firestore
 *   transaction while routing the counter write to a shard.
 *
 * New collection: `counter_shards` (migration plan in REFACTOR_PROGRESS.md).
 *
 * Zero new npm dependencies.
 */

import cacheManager from './CacheManager.js';
import { Logger } from './Logger.js';

const COUNTER_SHARDS_COLLECTION = 'counter_shards';
const SUM_CACHE_TTL_MS = 45 * 1000; // 45s cache for summed counters
const APPLY_CHUNK_CONCURRENCY = 8;

function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

class CountersManager {
  /**
   * @param {Object} opts
   * @param {number} [opts.shards=10]
   * @param {string} [opts.collection='counter_shards']
   */
  constructor({ shards = 10, collection = COUNTER_SHARDS_COLLECTION } = {}) {
    this.shards = shards;
    this.collection = collection;
    this.logger = new Logger({ name: 'counters' });
    this._firestore = null;
    this._methods = null;
    this._ensurePromise = null;
    this._sumCache = new Map();
    this._inflightApply = new Map();
  }

  async _ensure() {
    if (this._methods && this._firestore) return { firestore: this._firestore, m: this._methods };
    if (!this._ensurePromise) {
      this._ensurePromise = Promise.all([
        import('../firebase/firebase.js'),
        import('firebase/firestore'),
      ])
        .then(async ([{ getFirestoreInstance }, firestoreModule]) => {
          this._firestore = await getFirestoreInstance();
          this._methods = firestoreModule;
          return { firestore: this._firestore, m: this._methods };
        })
        .catch((err) => {
          this._ensurePromise = null;
          throw err;
        });
    }
    return this._ensurePromise;
  }

  _shardKey(docPath, field, shardIndex) {
    return `${hashString(docPath)}__${field}__${shardIndex}`;
  }

  _shardRef(firestore, docPath, field, shardIndex) {
    if (!this._methods?.doc) {
      throw new Error('CountersManager not initialized before _shardRef');
    }
    const { doc } = this._methods;
    return doc(firestore, this.collection, this._shardKey(docPath, field, shardIndex));
  }

  /**
   * Increment a sharded counter.
   * @param {Object} opts
   * @param {string} opts.docPath - full path of logical doc, e.g. 'posts/abc123'
   * @param {string} opts.field - counter field, e.g. 'likes'
   * @param {number} [opts.amount=1]
   * @returns {Promise<void>}
   */
  async increment({ docPath, field, amount = 1 }) {
    const { firestore, m } = await this._ensure();
    const shardIndex = Math.floor(Math.random() * this.shards);
    const ref = this._shardRef(firestore, docPath, field, shardIndex);
    await m.setDoc(ref, { value: m.increment(amount) }, { merge: true });
    cacheManager.delete('counters', `${docPath}:${field}`);
    this._sumCache.delete(`${docPath}:${field}`);
  }

  /**
   * Increment a sharded counter inside an existing Firestore transaction.
   * Use inside the transaction callback: `counters.incrementInTransaction(transaction, {...})`.
   * @param {Object} transaction - Firestore Transaction
   * @param {Object} opts - same as increment()
   */
  async incrementInTransaction(transaction, { docPath, field, amount = 1 }) {
    const { firestore, m } = await this._ensure();
    const shardIndex = Math.floor(Math.random() * this.shards);
    const ref = this._shardRef(firestore, docPath, field, shardIndex);
    transaction.set(ref, { value: m.increment(amount) }, { merge: true });
    cacheManager.delete('counters', `${docPath}:${field}`);
    this._sumCache.delete(`${docPath}:${field}`);
  }

  async _withTimeout(promise, ms, onTimeout) {
    let timerId;
    try {
      return await Promise.race([
        promise,
        new Promise((resolve) => {
          timerId = setTimeout(() => resolve(onTimeout()), ms);
        }),
      ]);
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }

  /**
   * Read the current counter value.
   * @param {Object} opts
   * @param {string} opts.docPath
   * @param {string} opts.field
   * @param {number} [opts.fallback] legacy value used when no shards exist
   * @returns {Promise<number>}
   */
  async get({ docPath, field, fallback = 0 }) {
    const cached = cacheManager.get('counters', `${docPath}:${field}`);
    if (cached !== null && cached !== undefined) return cached;

    try {
      const { firestore, m } = await this._withTimeout(
        this._ensure(),
        3000,
        () => ({ timedOut: true })
      );
      if (!firestore || !m) return fallback;

      const refs = [];
      for (let i = 0; i < this.shards; i++) refs.push(this._shardRef(firestore, docPath, field, i));

      let timedOut = false;
      // Read all shards in parallel (10 reads, cached for SUM_CACHE_TTL_MS).
      const reads = await this._withTimeout(
        Promise.all(refs.map((r) => m.getDoc(r))),
        3000,
        () => {
          timedOut = true;
          return null;
        }
      );
      if (timedOut || !Array.isArray(reads)) return fallback;

      let total = 0;
      let found = 0;
      reads.forEach((d) => {
        if (d.exists()) { total += (d.data().value || 0); found++; }
      });

      if (found === 0 && fallback) total = fallback;
      cacheManager.set('counters', `${docPath}:${field}`, total, SUM_CACHE_TTL_MS);
      return total;
    } catch (e) {
      this.logger.warn('Counter shard read failed; falling back to legacy count', { docPath, field, error: e?.message });
      return fallback;
    }
  }

  /**
   * Overlay shard-backed counter values onto a fetched document object.
   * Mutates counters only when shards exist (else keeps legacy value).
   * @param {Object} opts
   * @param {Object} opts.data - fetched document data (may contain .stats)
   * @param {string} opts.docPath
   * @param {string[]} opts.fields - counter fields
   * @param {string} [opts.scope='stats'] - 'stats' writes data.stats[field],
   *   'top' writes data[field] (e.g. user.followerCount)
   * @returns {Promise<Object>} same data object
   */
  async apply({ data, docPath, fields, scope = 'stats' }) {
    if (!data || !Array.isArray(fields) || fields.length === 0) return data;
    if (scope === 'stats') data.stats = data.stats || {};
    await Promise.all(
      fields.map(async (field) => {
        const legacy = (scope === 'stats' ? data.stats[field] : data[field]) || 0;
        const value = await this.get({ docPath, field, fallback: legacy });
        if (scope === 'stats') data.stats[field] = value;
        else data[field] = value;
      })
    );
    return data;
  }

  /** Drop the cached sum (call after writes if you need immediate reads). */
  invalidate({ docPath, field }) {
    cacheManager.delete('counters', `${docPath}:${field}`);
    this._sumCache.delete(`${docPath}:${field}`);
  }

  /**
   * Overlay shard-backed counters onto a batch of documents from one
   * collection in as few `getAll` calls as possible (chunks of `chunkSize`
   * documents, each chunk one batched read of docs × shards refs) instead of
   * one `get` per document. Falls back to each document's legacy value when no
   * shards exist, exactly like `apply`. Used by list surfaces (comments) where
   * per-item reads would multiply. Mutates each item in place.
   * @param {Object} opts
   * @param {Array} opts.items
   * @param {string} opts.collection - e.g. 'comments'
   * @param {string} [opts.idField='id']
   * @param {string[]} opts.fields
   * @param {string} [opts.scope='top'] - 'stats' writes item.stats[field]
   * @param {number} [opts.chunkSize]
   * @param {Object} [opts.fieldAliases] - shard field → target field on the item
   *   (e.g. `{ replies: 'repliesCount' }`, because the drawer's reply count is a
   *   derived field, not the `replies` array `_buildNestedComments` writes).
   * @returns {Promise<Array>} the same items array
   */
  async applyAll({ items, collection, idField = 'id', fields, scope = 'top', chunkSize, fieldAliases = {} }) {
    if (!Array.isArray(items) || items.length === 0 || !Array.isArray(fields) || fields.length === 0) {
      return items;
    }
    try {
      const { firestore, m } = await this._withTimeout(
        this._ensure(),
        2000,
        () => ({ timedOut: true })
      );
      if (!firestore || !m) return items;

      // Keep each batched read to ~400 refs (Firestore getAll is happiest well
      // under 500) regardless of how many fields/shards are in play.
      const refsPerItem = fields.length * this.shards;
      const effectiveChunk = chunkSize || Math.max(1, Math.floor(400 / refsPerItem));

      const chunks = [];
      for (let start = 0; start < items.length; start += effectiveChunk) {
        chunks.push(items.slice(start, start + effectiveChunk));
      }

      const processChunk = async (chunk) => {
        const now = Date.now();
        const refs = [];
        const meta = [];
        const cachedHits = new Map();
        const uncachedPairs = [];
        const inflightPairs = [];
        chunk.forEach((item, localIdx) => {
          const id = item && item[idField];
          if (!id) return;
          fields.forEach((field) => {
            const docKey = `${collection}/${id}:${field}`;
            const cached = this._sumCache.get(docKey);
            if (cached && now - cached.ts < SUM_CACHE_TTL_MS) {
              cachedHits.set(`${localIdx}\u0000${field}`, cached);
              return;
            }
            const inflight = this._inflightApply.get(docKey);
            if (inflight) {
              inflightPairs.push({ localIdx, field, promise: inflight });
              return;
            }
            let resolvePair;
            const pairPromise = new Promise((res) => { resolvePair = res; });
            this._inflightApply.set(docKey, pairPromise);
            uncachedPairs.push({ localIdx, field, docKey, resolvePair });
            for (let s = 0; s < this.shards; s++) {
              refs.push(this._shardRef(firestore, `${collection}/${id}`, field, s));
              meta.push({ localIdx, field });
            }
          });
        });

        const sums = new Map();
        if (refs.length > 0) {
          try {
            // Web SDK v12 has no getAll(); read bounded chunk refs concurrently via getDoc.
            const snaps = await this._withTimeout(
              Promise.all(refs.map((r) => m.getDoc(r))),
              1800,
              () => null
            );
            if (Array.isArray(snaps)) {
              snaps.forEach((snap, k) => {
                if (!snap.exists()) return;
                const { localIdx, field } = meta[k];
                const key = `${localIdx}\u0000${field}`;
                sums.set(key, (sums.get(key) || 0) + (snap.data().value || 0));
              });
              const writeTs = Date.now();
              uncachedPairs.forEach(({ localIdx, field, docKey, resolvePair }) => {
                const key = `${localIdx}\u0000${field}`;
                const entry = {
                  found: sums.has(key),
                  value: sums.get(key) ?? 0,
                  ts: writeTs,
                };
                this._sumCache.set(docKey, entry);
                resolvePair(entry);
              });
            } else {
              uncachedPairs.forEach(({ resolvePair }) => resolvePair(null));
            }
          } finally {
            uncachedPairs.forEach(({ docKey, resolvePair }) => {
              this._inflightApply.delete(docKey);
              resolvePair(null);
            });
          }
        }

        if (inflightPairs.length > 0) {
          const awaited = await Promise.all(inflightPairs.map((p) => p.promise));
          inflightPairs.forEach(({ localIdx, field }, idx) => {
            if (awaited[idx]) cachedHits.set(`${localIdx}\u0000${field}`, awaited[idx]);
          });
        }

        chunk.forEach((item, localIdx) => {
          fields.forEach((field) => {
            const key = `${localIdx}\u0000${field}`;
            const rawLegacy = scope === 'stats'
              ? (item.stats && item.stats[field])
              : (item[field] ?? (item.stats && item.stats[field]));
            // Coerce: a non-numeric legacy (e.g. `replies` after a nested build
            // turned it into an array) is not a count and falls back to 0.
            const legacy = Number.isFinite(Number(rawLegacy)) ? Number(rawLegacy) : 0;
            let value = legacy;
            const cached = cachedHits.get(key);
            if (cached) {
              value = cached.found ? cached.value : legacy;
            } else if (sums.has(key)) {
              value = sums.get(key);
            }
            if (scope === 'stats') {
              item.stats = item.stats || {};
              item.stats[field] = value;
            } else {
              item[fieldAliases[field] || field] = value;
            }
          });
        });
      };

      for (let i = 0; i < chunks.length; i += APPLY_CHUNK_CONCURRENCY) {
        await Promise.all(chunks.slice(i, i + APPLY_CHUNK_CONCURRENCY).map(processChunk));
      }
    } catch (e) {
      this.logger.warn('applyAll shard read skipped; keeping legacy counts', { collection, error: e?.message });
    }
    return items;
  }
}

export { CountersManager };
export const countersManager = new CountersManager();
export default countersManager;
