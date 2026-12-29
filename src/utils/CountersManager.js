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

import { logIgnored } from './logIgnored.js';
import cacheManager from './CacheManager.js';
import { Logger, logger as fallbackLogger } from './Logger.js';

const COUNTER_SHARDS_COLLECTION = 'counter_shards';
const SUM_CACHE_TTL_MS = 10 * 60 * 1000; // 10m L1 cache for summed counters (optimistic pending delta TTL protects live writes)
const PENDING_DELTA_TTL_MS = 12 * 1000; // Protect just-committed writes from read lag
const L2_STORAGE_KEY = 'arvdoul_counter_swr_v1';
const L2_TTL_MS = 10 * 60 * 1000;
const L2_ZERO_TTL_MS = 60 * 60 * 1000; // Verified un-sharded zero counters (e.g. gifts/saves on cold posts) stay fresh for 60m unless mutated
const L2_STALE_MAX_MS = 24 * 60 * 60 * 1000;
const L2_MAX_ENTRIES = 2500;
const APPLY_CHUNK_CONCURRENCY = 8;
const MAX_CONCURRENT_BG_REFRESH = 3;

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
   * @param {boolean} [opts.persist=false]
   */
  constructor({ shards = 10, collection = COUNTER_SHARDS_COLLECTION, persist = false } = {}) {
    this.shards = shards;
    this.collection = collection;
    this._persist = Boolean(persist);
    this.logger = typeof Logger === 'function' ? new Logger({ name: 'counters' }) : (fallbackLogger || console);
    this._firestore = null;
    this._methods = null;
    this._ensurePromise = null;
    this._sumCache = new Map();
    this._inflightApply = new Map();
    this._inflightGet = new Map();
    this._inflightBgRefresh = new Map();
    this._bgRefreshQueue = [];
    this._activeBgRefreshCount = 0;
    this._pendingDeltas = new Map();
    this._l2MemMap = null;
    this._l2FlushTimer = null;
  }

  _docKey(docPath, field) {
    return `${docPath}:${field}`;
  }

  _readL2Map() {
    if (!this._persist || typeof window === 'undefined' || !window.localStorage) return {};
    if (this._l2MemMap) return this._l2MemMap;
    try {
      const raw = window.localStorage.getItem(L2_STORAGE_KEY);
      if (!raw) {
        this._l2MemMap = {};
        return this._l2MemMap;
      }
      const parsed = JSON.parse(raw);
      this._l2MemMap = parsed && typeof parsed === 'object' ? parsed : {};
      return this._l2MemMap;
    } catch {
      this._l2MemMap = {};
      return this._l2MemMap;
    }
  }

  _flushL2ToStorage() {
    this._l2FlushTimer = null;
    if (!this._persist || !this._l2MemMap || typeof window === 'undefined' || !window.localStorage) return;
    try {
      let map = this._l2MemMap;
      const entries = Object.entries(map);
      if (entries.length > L2_MAX_ENTRIES) {
        entries.sort((a, b) => (a[1]?.ts || 0) - (b[1]?.ts || 0));
        map = Object.fromEntries(entries.slice(entries.length - L2_MAX_ENTRIES));
        this._l2MemMap = map;
      }
      window.localStorage.setItem(L2_STORAGE_KEY, JSON.stringify(map));
    } catch (error) { logIgnored('src/utils/CountersManager.js:96')(error);
      /* localStorage quota / private browsing best-effort */
    }
  }

  _writeL2Map(map) {
    if (!this._persist || typeof window === 'undefined' || !window.localStorage) return;
    this._l2MemMap = map;
    if (this._l2FlushTimer) return;
    this._l2FlushTimer = setTimeout(() => {
      this._flushL2ToStorage();
    }, 120);
  }

  _readL2(docKey, { allowStale = false } = {}) {
    const map = this._readL2Map();
    const entry = map[docKey];
    if (!entry || typeof entry.value !== 'number') return null;
    const ageMs = Date.now() - (entry.ts || 0);
    const freshTtl = (!entry.found && entry.value === 0) ? L2_ZERO_TTL_MS : L2_TTL_MS;
    if (ageMs <= freshTtl) return entry;
    if (allowStale && ageMs <= L2_STALE_MAX_MS) {
      return { ...entry, stale: true };
    }
    return null;
  }

  _writeL2(docKey, value, found = true) {
    if (!this._persist || !Number.isFinite(Number(value))) return;
    const map = this._readL2Map();
    map[docKey] = { value: Math.max(0, Number(value)), found: Boolean(found), ts: Date.now() };
    this._writeL2Map(map);
  }

  _deleteL2(docKey) {
    if (!this._persist) return;
    const map = this._readL2Map();
    if (docKey in map) {
      delete map[docKey];
      this._writeL2Map(map);
    }
  }

  _getPendingDelta(docKey) {
    const pending = this._pendingDeltas.get(docKey);
    if (!pending) return null;
    if (Date.now() - pending.ts > PENDING_DELTA_TTL_MS) {
      this._pendingDeltas.delete(docKey);
      return null;
    }
    return pending;
  }

  /**
   * Shift cached counter totals immediately after a committed write so rapid
   * subsequent reads reflect the new value without snapping back to stale shards.
   */
  recordOptimisticDelta({ docPath, field, delta = 0, seedHint = null }) {
    if (!docPath || !field) return;
    const docKey = this._docKey(docPath, field);
    const numericDelta = Number(delta) || 0;
    const now = Date.now();
    const cachedL1 = this._persist ? cacheManager.get('counters', docKey) : null;
    const cachedSum = this._sumCache.get(docKey);
    const cachedL2 = this._readL2(docKey);
    const pending = this._getPendingDelta(docKey);

    let currentBase = null;
    if (pending && Number.isFinite(pending.expectedValue)) {
      currentBase = pending.expectedValue;
    } else if (cachedL1 !== null && cachedL1 !== undefined && Number.isFinite(Number(cachedL1))) {
      currentBase = Number(cachedL1);
    } else if (cachedSum && (now - (cachedSum.ts || 0) < SUM_CACHE_TTL_MS) && Number.isFinite(cachedSum.value)) {
      currentBase = cachedSum.value;
    } else if (cachedL2 && Number.isFinite(cachedL2.value)) {
      currentBase = cachedL2.value;
    } else if (seedHint !== null && seedHint !== undefined && Number.isFinite(Number(seedHint))) {
      currentBase = Number(seedHint);
    }

    if (currentBase !== null) {
      const nextValue = Math.max(0, currentBase + numericDelta);
      if (this._persist) cacheManager.set('counters', docKey, nextValue, SUM_CACHE_TTL_MS);
      this._sumCache.set(docKey, { found: true, value: nextValue, ts: now });
      this._writeL2(docKey, nextValue, true);
      this._pendingDeltas.set(docKey, {
        delta: (pending?.delta || 0) + numericDelta,
        expectedValue: nextValue,
        ts: now,
      });
    } else {
      this._pendingDeltas.set(docKey, {
        delta: (pending?.delta || 0) + numericDelta,
        expectedValue: null,
        ts: now,
      });
    }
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
  async increment({ docPath, field, amount = 1, seedHint = null }) {
    const { firestore, m } = await this._ensure();
    const shardIndex = Math.floor(Math.random() * this.shards);
    const ref = this._shardRef(firestore, docPath, field, shardIndex);
    await m.setDoc(ref, { value: m.increment(amount) }, { merge: true });
    this.recordOptimisticDelta({ docPath, field, delta: amount, seedHint });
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

  _drainBgRefreshQueue() {
    while (this._activeBgRefreshCount < MAX_CONCURRENT_BG_REFRESH && this._bgRefreshQueue.length > 0) {
      const next = this._bgRefreshQueue.shift();
      if (!next) break;
      this._activeBgRefreshCount += 1;
      next();
    }
  }

  _refreshInBackground({ docPath, field, fallback = 0 }) {
    const docKey = this._docKey(docPath, field);
    if (this._inflightBgRefresh.has(docKey)) return this._inflightBgRefresh.get(docKey);
    const task = new Promise((resolve) => {
      const run = () => {
        this.get({ docPath, field, fallback, force: true })
          .catch(() => fallback)
          .then(resolve)
          .finally(() => {
            this._activeBgRefreshCount = Math.max(0, this._activeBgRefreshCount - 1);
            this._inflightBgRefresh.delete(docKey);
            this._drainBgRefreshQueue();
          });
      };
      this._bgRefreshQueue.push(run);
      this._drainBgRefreshQueue();
    });
    this._inflightBgRefresh.set(docKey, task);
    return task;
  }

  /**
   * Read the current counter value.
   * @param {Object} opts
   * @param {string} opts.docPath
   * @param {string} opts.field
   * @param {number} [opts.fallback] legacy value used when no shards exist
   * @param {boolean} [opts.force] bypass L1/SWR fast-paths and fetch shards
   * @returns {Promise<number>}
   */
  async get({ docPath, field, fallback = 0, force = false }) {
    const docKey = this._docKey(docPath, field);
    const pending = this._getPendingDelta(docKey);
    if (pending && Number.isFinite(pending.expectedValue)) {
      return pending.expectedValue;
    }

    if (!force) {
      if (this._persist) {
        const cached = cacheManager.get('counters', docKey);
        if (cached !== null && cached !== undefined) {
          const cachedValue = Math.max(0, Number(cached));
          const cachedEntry = this._sumCache.get(docKey);
          if (cachedEntry && !cachedEntry.found && fallback > cachedValue) {
            const updated = Math.max(0, Number(fallback));
            this._sumCache.set(docKey, { found: false, verified: true, value: updated, ts: Date.now() });
            cacheManager.set('counters', docKey, updated, SUM_CACHE_TTL_MS);
            return updated;
          }
          if (Number.isFinite(cachedValue)) return cachedValue;
        }
      }

      const sumCached = this._sumCache.get(docKey);
      if (sumCached && Date.now() - (sumCached.ts || 0) < SUM_CACHE_TTL_MS && (sumCached.found || sumCached.verified)) {
        if (!sumCached.found && fallback > sumCached.value) {
          const updated = Math.max(0, Number(fallback));
          this._sumCache.set(docKey, { found: false, verified: true, value: updated, ts: Date.now() });
          if (this._persist) cacheManager.set('counters', docKey, updated, SUM_CACHE_TTL_MS);
          return updated;
        }
        if (this._persist) cacheManager.set('counters', docKey, sumCached.value, SUM_CACHE_TTL_MS);
        return sumCached.value;
      }
    }

    const l2 = this._readL2(docKey);
    if (!force && this._persist && l2 && (l2.found || l2.verified)) {
      const effectiveL2 = !l2.found && fallback > l2.value ? Math.max(0, Number(fallback)) : l2.value;
      this._sumCache.set(docKey, { found: Boolean(l2.found), verified: true, value: effectiveL2, ts: l2.ts || Date.now() });
      cacheManager.set('counters', docKey, effectiveL2, SUM_CACHE_TTL_MS);
      const freshTtl = (!l2.found && effectiveL2 === 0) ? L2_ZERO_TTL_MS : SUM_CACHE_TTL_MS;
      if (Date.now() - (l2.ts || 0) >= freshTtl) {
        Promise.resolve().then(() => this._refreshInBackground({ docPath, field, fallback: effectiveL2 }));
      }
      return effectiveL2;
    }

    const existing = this._inflightGet.get(docKey);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const { firestore, m } = await this._withTimeout(
          this._ensure(),
          3000,
          () => ({ timedOut: true })
        );
        if (!firestore || !m) {
          return l2 ? l2.value : fallback;
        }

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
        if (timedOut || !Array.isArray(reads)) {
          return l2 ? l2.value : fallback;
        }

        let total = 0;
        let found = 0;
        reads.forEach((d) => {
          if (d.exists()) { total += (d.data().value || 0); found++; }
        });

        if (found === 0 && fallback) total = fallback;
        const resolved = Math.max(0, total);
        if (this._persist) cacheManager.set('counters', docKey, resolved, SUM_CACHE_TTL_MS);
        this._sumCache.set(docKey, { found: found > 0, verified: true, value: resolved, ts: Date.now() });
        this._writeL2(docKey, resolved, found > 0);
        return resolved;
      } catch (e) {
        this.logger.warn('Counter shard read failed; falling back to legacy count', { docPath, field, error: e?.message });
        return l2 ? l2.value : fallback;
      } finally {
        this._inflightGet.delete(docKey);
      }
    })();

    this._inflightGet.set(docKey, promise);
    return promise;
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

  /** Drop or shift cached counter sums after writes. */
  invalidate({ docPath, field, preserveOptimistic = false, delta = 0, seedHint = null }) {
    if (!docPath || !field) return;
    const docKey = this._docKey(docPath, field);
    if (preserveOptimistic) {
      if (delta) {
        this.recordOptimisticDelta({ docPath, field, delta, seedHint });
      }
      return;
    }
    if (this._persist) cacheManager.delete('counters', docKey);
    this._sumCache.delete(docKey);
    this._pendingDeltas.delete(docKey);
    this._deleteL2(docKey);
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
  async applyAll({ items, collection, idField = 'id', fields, scope = 'top', chunkSize, fieldAliases = {}, maxSyncItems = null, syncTimeoutMs = 5000, skipDeferred = false }) {
    if (!Array.isArray(items) || items.length === 0 || !Array.isArray(fields) || fields.length === 0) {
      return items;
    }
    try {
      const hasSyncCap = maxSyncItems !== null && maxSyncItems !== undefined && Number.isFinite(Number(maxSyncItems)) && Number(maxSyncItems) >= 0;
      const syncCap = hasSyncCap
        ? Math.min(items.length, Math.floor(Number(maxSyncItems)))
        : items.length;
      if (syncCap === 0) {
        return this.hydrateFromCache({ items, collection, idField, fields, scope, fieldAliases });
      }

      const { firestore, m } = await this._withTimeout(
        this._ensure(),
        3000,
        () => ({ timedOut: true })
      );
      if (!firestore || !m) return items;

      const syncItems = items.slice(0, syncCap);
      const deferredItems = syncCap < items.length ? items.slice(syncCap) : [];
      if (deferredItems.length > 0) {
        this.hydrateFromCache({ items: deferredItems, collection, idField, fields, scope, fieldAliases });
      }

      // Keep each batched read to ~400 refs (Firestore getAll is happiest well
      // under 500) regardless of how many fields/shards are in play.
      const refsPerItem = fields.length * this.shards;
      const effectiveChunk = chunkSize || Math.max(1, Math.floor(400 / refsPerItem));

      const chunks = [];
      for (let start = 0; start < syncItems.length; start += effectiveChunk) {
        chunks.push(syncItems.slice(start, start + effectiveChunk));
      }

      const effectiveTimeoutMs = Math.max(1200, Number(syncTimeoutMs) || 5000);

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
            const pending = this._getPendingDelta(docKey);
            if (pending && Number.isFinite(pending.expectedValue)) {
              cachedHits.set(`${localIdx}\u0000${field}`, { found: true, value: pending.expectedValue, ts: pending.ts });
              return;
            }
            const rawLegacy = scope === 'stats'
              ? (item.stats && item.stats[field])
              : (item[field] ?? (item.stats && item.stats[field]));
            const legacy = Number.isFinite(Number(rawLegacy)) ? Math.max(0, Number(rawLegacy)) : 0;
            const cached = this._sumCache.get(docKey);
            if (cached && now - cached.ts < SUM_CACHE_TTL_MS && (cached.found || cached.verified)) {
              const eff = !cached.found && legacy > cached.value ? legacy : cached.value;
              const nextEntry = eff !== cached.value ? { ...cached, value: eff } : cached;
              cachedHits.set(`${localIdx}\u0000${field}`, nextEntry);
              return;
            }
            if (this._persist) {
              const l1Cached = cacheManager.get('counters', docKey);
              if (l1Cached !== null && l1Cached !== undefined && Number.isFinite(Number(l1Cached))) {
                const l2Check = this._readL2(docKey);
                const l1Found = l2Check ? Boolean(l2Check.found) : false;
                const val = Math.max(0, Number(l1Cached));
                const eff = !l1Found && legacy > val ? legacy : val;
                const entry = { found: l1Found, verified: true, value: eff, ts: now };
                this._sumCache.set(docKey, entry);
                cachedHits.set(`${localIdx}\u0000${field}`, entry);
                return;
              }
              const l2 = this._readL2(docKey, { allowStale: true });
              if (l2) {
                const eff = !l2.found && legacy > l2.value ? legacy : l2.value;
                const entry = { found: Boolean(l2.found), verified: true, value: eff, ts: l2.ts };
                this._sumCache.set(docKey, entry);
                cacheManager.set('counters', docKey, eff, SUM_CACHE_TTL_MS);
                cachedHits.set(`${localIdx}\u0000${field}`, entry);
                // Revalidate stale-while-revalidate entries quietly via bounded deduped helper
                const freshTtl = (!l2.found && eff === 0) ? L2_ZERO_TTL_MS : SUM_CACHE_TTL_MS;
                if (
                  (l2.stale || now - (l2.ts || 0) >= freshTtl) &&
                  !this._inflightApply.has(docKey)
                ) {
                  this._refreshInBackground({ docPath: `${collection}/${id}`, field, fallback: eff });
                }
                return;
              }
            }
            const inflight = this._inflightApply.get(docKey);
            if (inflight) {
              inflightPairs.push({ localIdx, field, promise: inflight });
              return;
            }
            let resolvePair;
            const pairPromise = new Promise((res) => { resolvePair = res; });
            this._inflightApply.set(docKey, pairPromise);
            uncachedPairs.push({ localIdx, field, docKey, legacy, resolvePair });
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
              effectiveTimeoutMs,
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
              uncachedPairs.forEach(({ localIdx, field, docKey, legacy, resolvePair }) => {
                const key = `${localIdx}\u0000${field}`;
                const pending = this._getPendingDelta(docKey);
                const hasShards = sums.has(key);
                const resolvedValue = (pending && Number.isFinite(pending.expectedValue))
                  ? pending.expectedValue
                  : (hasShards ? Math.max(0, sums.get(key)) : legacy);
                const found = hasShards || Boolean(pending && Number.isFinite(pending.expectedValue));
                const entry = {
                  found,
                  verified: true,
                  value: resolvedValue,
                  ts: writeTs,
                };
                this._sumCache.set(docKey, entry);
                if (this._persist) cacheManager.set('counters', docKey, resolvedValue, SUM_CACHE_TTL_MS);
                this._writeL2(docKey, resolvedValue, found);
                resolvePair(entry);
              });
            } else {
              uncachedPairs.forEach(({ localIdx, field, docKey, resolvePair }) => {
                const l2 = this._readL2(docKey);
                if (l2) {
                  cachedHits.set(`${localIdx}\u0000${field}`, { found: l2.found, value: l2.value, ts: l2.ts });
                }
                resolvePair(null);
              });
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
              value = (cached.found || cached.verified) ? cached.value : legacy;
            } else if (sums.has(key)) {
              value = sums.get(key);
            } else if (this._persist) {
              const id = item && item[idField];
              const l2 = id ? this._readL2(`${collection}/${id}:${field}`) : null;
              if (l2 && (l2.found || l2.verified)) value = l2.value;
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
      if (!skipDeferred && deferredItems.length > 0 && typeof setTimeout === 'function') {
        setTimeout(() => {
          const deferredChunks = [];
          for (let start = 0; start < deferredItems.length; start += effectiveChunk) {
            deferredChunks.push(deferredItems.slice(start, start + effectiveChunk));
          }
          Promise.all(deferredChunks.slice(0, APPLY_CHUNK_CONCURRENCY).map(processChunk))
            .then(async () => {
              for (let i = APPLY_CHUNK_CONCURRENCY; i < deferredChunks.length; i += APPLY_CHUNK_CONCURRENCY) {
                await Promise.all(deferredChunks.slice(i, i + APPLY_CHUNK_CONCURRENCY).map(processChunk));
              }
            })
            .catch(logIgnored('src/utils/CountersManager.js:665'));
        }, 0);
      }
    } catch (e) {
      this.logger.warn('applyAll shard read skipped; keeping legacy counts', { collection, error: e?.message });
    }
    return items;
  }

  /**
   * Synchronously overlay cached/optimistic counter values (0 network reads)
   * onto warm/IDB-hydrated items so cached posts retain real engagement counts.
   */
  hydrateFromCache({ items, collection, idField = 'id', fields, scope = 'stats', fieldAliases = {} }) {
    if (!Array.isArray(items) || items.length === 0 || !Array.isArray(fields) || fields.length === 0) {
      return items;
    }
    items.forEach((item) => {
      const id = item && item[idField];
      if (!id) return;
      fields.forEach((field) => {
        const docKey = `${collection}/${id}:${field}`;
        let cachedValue = null;
        let hasCached = false;

        const pending = this._getPendingDelta(docKey);
        if (pending && Number.isFinite(pending.expectedValue)) {
          cachedValue = Math.max(0, pending.expectedValue);
          hasCached = true;
        }
        if (!hasCached) {
          const sumEntry = this._sumCache.get(docKey);
          if (sumEntry && (sumEntry.found || sumEntry.verified) && Number.isFinite(sumEntry.value)) {
            cachedValue = Math.max(0, sumEntry.value);
            hasCached = true;
          }
        }
        if (!hasCached && this._persist) {
          const l1 = cacheManager.get('counters', docKey);
          if (l1 !== null && l1 !== undefined && Number.isFinite(Number(l1))) {
            cachedValue = Math.max(0, Number(l1));
            hasCached = true;
          } else {
            const l2 = this._readL2(docKey, { allowStale: true });
            if (l2 && (l2.found || l2.verified) && Number.isFinite(l2.value)) {
              cachedValue = Math.max(0, l2.value);
              hasCached = true;
            }
          }
        }

        if (!hasCached) return;
        if (scope === 'stats') {
          item.stats = item.stats || {};
          item.stats[field] = cachedValue;
        } else {
          item[fieldAliases[field] || field] = cachedValue;
        }
      });
    });
    return items;
  }

  /**
   * Seed L1/L2 SWR counter caches from authoritative live stats (e.g. subscribeToPostStats)
   * without overriding any active optimistic delta.
   */
  seedCachedCounts({ docPath, stats }) {
    if (!docPath || !stats || typeof stats !== 'object') return;
    const now = Date.now();
    Object.entries(stats).forEach(([field, raw]) => {
      if (raw === null || raw === undefined) return;
      const numeric = Number(raw);
      if (!Number.isFinite(numeric) || numeric < 0) return;
      const docKey = this._docKey(docPath, field);
      if (this._getPendingDelta(docKey)) return;
      const value = Math.max(0, numeric);
      this._sumCache.set(docKey, { found: value > 0, verified: true, value, ts: now });
      if (this._persist) {
        cacheManager.set('counters', docKey, value, SUM_CACHE_TTL_MS);
      }
      this._writeL2(docKey, value, value > 0);
    });
  }

  clearCache() {
    this._sumCache.clear();
    this._pendingDeltas.clear();
    this._inflightApply.clear();
    this._inflightGet.clear();
    this._inflightBgRefresh.clear();
    this._bgRefreshQueue = [];
    this._activeBgRefreshCount = 0;
    this._l2MemMap = {};
    if (this._l2FlushTimer) {
      clearTimeout(this._l2FlushTimer);
      this._l2FlushTimer = null;
    }
    if (this._persist && typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(L2_STORAGE_KEY);
      } catch (error) { logIgnored('src/utils/CountersManager.js:732')(error);
        /* ignore */
      }
    }
  }
}

export { CountersManager };
export const countersManager = new CountersManager({ persist: true });
export default countersManager;
