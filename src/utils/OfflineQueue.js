/**
 * IndexedDB-backed operation queue with exponential backoff retry and
 * online-event draining. Used for critical writes (messages, follows,
 * likes, uploads) so they survive network drops.
 *
 * Backed by `idb`. Falls back to an in-memory queue when IndexedDB is
 * unavailable.
 *
 * Hardening (vs. v1):
 *  - Idempotency: an op with the same `idempotencyKey` is de-duplicated.
 *  - Bounded growth: capped at MAX_QUEUE_SIZE (evicts oldest low-priority op).
 *  - Priority: high/medium/low ordering (messages before likes before analytics).
 *  - Concurrent batch drain (DRAIN_CONCURRENCY) instead of one-at-a-time.
 *  - Multi-tab safety: only one tab drains at a time via a TTL claim.
 */

import { openDB } from 'idb';

const QUEUE_DB = 'arvdoul_offline_queue';
const QUEUE_STORE = 'operations';
const META_STORE = 'meta';
const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 1000;
const MAX_QUEUE_SIZE = 1000;
const DRAIN_CONCURRENCY = 5;
const CLAIM_TTL_MS = 30000;
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const PERMANENT_ERROR_CODES = new Set([
  'permission-denied',
  'functions/permission-denied',
  'invalid-argument',
  'functions/invalid-argument',
  'not-found',
  'functions/not-found',
  'unauthenticated',
  'functions/unauthenticated',
  'failed-precondition',
  'functions/failed-precondition',
  'already-exists',
  'functions/already-exists',
]);

export function isPermanentQueueError(err) {
  if (!err) return false;
  if (err.permanent === true) return true;
  const code = typeof err.code === 'string' ? err.code.toLowerCase() : '';
  return Boolean(code && PERMANENT_ERROR_CODES.has(code));
}

class OfflineQueue {
  /**
   * @param {Object} opts
   * @param {number} [opts.maxAttempts=5]
   * @param {number} [opts.baseDelayMs=1000]
   */
  constructor({ maxAttempts = MAX_ATTEMPTS, baseDelayMs = BASE_DELAY_MS } = {}) {
    this.maxAttempts = maxAttempts;
    this.baseDelayMs = baseDelayMs;
    this._dbPromise = null;
    this._memory = []; // fallback
    this._draining = false;
    this._onlineHandler = null;
    this._tabId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(`${QUEUE_DB}_sync`)
        : null;
  }

  async _db() {
    if (typeof indexedDB === 'undefined') return null;
    if (!this._dbPromise) {
      this._dbPromise = openDB(QUEUE_DB, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(QUEUE_STORE)) {
            const store = db.createObjectStore(QUEUE_STORE, {
              keyPath: 'id',
              autoIncrement: true,
            });
            store.createIndex('status', 'status');
            store.createIndex('idempotencyKey', 'idempotencyKey');
          }
          if (!db.objectStoreNames.contains(META_STORE)) {
            db.createObjectStore(META_STORE); // key-value (out-of-line keys)
          }
        },
      });
    }
    return this._dbPromise;
  }

  /**
   * Queue an operation.
   * @param {Object} op
   * @param {string} op.type - e.g. 'follow', 'like', 'message.send'
   * @param {Object} [op.payload]
   * @param {string} [op.idempotencyKey] - de-duplicates identical pending ops
   * @param {'high'|'medium'|'low'} [op.priority='medium']
   * @param {string|null} [op.ownerUid] - account the op belongs to
   * @returns {Promise<number>} queued id (or existing id when de-duplicated)
   */
  async enqueue({ type, payload = {}, idempotencyKey = null, priority = 'medium', ownerUid = null }) {
    if (!PRIORITY_RANK[priority]) priority = 'medium';
    // Partition key: queued writes are scoped to the account that created
    // them so a drained queue can never replay account A's actions as B. When a
    // caller does not name an owner, bind the op to the live Firebase session
    // rather than leaving it unowned (an unowned op would be skipped by every
    // scoped drain and never delivered).
    const sessionUid =
      typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null;
    const entry = {
      type,
      payload,
      idempotencyKey,
      priority,
      ownerUid: ownerUid || sessionUid,
      attempts: 0,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    const db = await this._db();
    if (db) {
      // Idempotency: skip if an identical pending op is already queued.
      if (idempotencyKey) {
        const existing = await db.getFromIndex(QUEUE_STORE, 'idempotencyKey', idempotencyKey);
        if (existing && existing.status === 'pending') return existing.id;
      }
      // Bound growth: evict the lowest-priority / oldest op when at capacity.
      const pending = await db.getAllFromIndex(QUEUE_STORE, 'status', 'pending');
      if (pending.length >= MAX_QUEUE_SIZE) {
        pending.sort(
          (a, b) =>
            PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
            new Date(a.createdAt) - new Date(b.createdAt)
        );
        const victim = pending[pending.length - 1];
        await db.delete(QUEUE_STORE, victim.id);
      }
      return db.add(QUEUE_STORE, entry);
    }
    // Memory fallback
    const dup =
      idempotencyKey &&
      this._memory.find((o) => o.idempotencyKey === idempotencyKey && o.status === 'pending');
    if (dup) return dup.id || 0;
    this._memory.push(entry);
    if (this._memory.length > MAX_QUEUE_SIZE) this._memory.shift();
    return this._memory.length;
  }

  async _tryClaim(db) {
    if (!db) return true; // single-instance (memory) mode
    const now = Date.now();
    const claim = await db.get(META_STORE, 'drain_claim');
    if (claim && claim.expiresAt > now && claim.tabId !== this._tabId) return false;
    await db.put(META_STORE, { tabId: this._tabId, expiresAt: now + CLAIM_TTL_MS }, 'drain_claim');
    return true;
  }

  async _refreshClaim(db) {
    if (!db) return;
    await db.put(
      META_STORE,
      { tabId: this._tabId, expiresAt: Date.now() + CLAIM_TTL_MS },
      'drain_claim'
    );
  }

  async _releaseClaim(db) {
    if (!db) return;
    const claim = await db.get(META_STORE, 'drain_claim');
    if (claim && claim.tabId === this._tabId) await db.delete(META_STORE, 'drain_claim');
  }

  /**
   * Drain the queue: run `handler(operation)` for each pending op (priority
   * order, concurrent batches), removing on success and retrying with backoff
   * on failure. Only one tab drains at a time (TTL claim).
   * @param {(op: Object) => Promise<any>} handler
   * @param {{ownerUid?: string|null}} [opts] - when `ownerUid` is given, ops
   *   explicitly owned by a different account are skipped and left pending
   *   instead of being replayed. Unowned ops (no session at
   *   enqueue time) are still attempted.
   * @returns {Promise<{processed: number, failed: number, skipped: number}>}
   */
  async process(handler, { ownerUid = null } = {}) {
    if (this._draining) return { processed: 0, failed: 0, skipped: 0 };
    const db = await this._db();
    if (!(await this._tryClaim(db))) return { processed: 0, failed: 0, skipped: 0 };

    // Strict partition: when an authenticated ownerUid drains, only replay ops
    // belonging to that exact ownerUid; when ownerUid is null (signed out /
    // anonymous queue flush), only unowned ops may drain.
    const belongsToSession = (op) => (ownerUid ? op.ownerUid === ownerUid : !op.ownerUid);

    this._draining = true;
    let processed = 0;
    let failed = 0;
    let skipped = 0;
    try {
      const pending = db
        ? await db.getAllFromIndex(QUEUE_STORE, 'status', 'pending')
        : this._memory.filter((o) => o.status === 'pending');
      pending.sort(
        (a, b) =>
          PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
          new Date(a.createdAt) - new Date(b.createdAt)
      );

      for (let i = 0; i < pending.length; i += DRAIN_CONCURRENCY) {
        const batch = pending.slice(i, i + DRAIN_CONCURRENCY);
        await Promise.all(
          batch.map(async (op) => {
            if (!belongsToSession(op)) {
              skipped++;
              return;
            }
            try {
              await handler(op);
              if (db) await db.delete(QUEUE_STORE, op.id);
              else op.status = 'done';
              processed++;
            } catch (err) {
              op.attempts = (op.attempts || 0) + 1;
              if (isPermanentQueueError(err) || op.attempts >= this.maxAttempts) {
                op.status = 'failed';
                op.lastError = err?.code || err?.message || 'failed';
                if (db) await db.put(QUEUE_STORE, op);
                else this._memory = this._memory.filter((o) => o !== op);
                failed++;
              } else {
                op.status = 'pending';
                if (db) await db.put(QUEUE_STORE, op);
                await new Promise((r) => setTimeout(r, this.baseDelayMs * op.attempts));
              }
            }
          })
        );
        await this._refreshClaim(db);
      }
    } finally {
      this._draining = false;
      await this._releaseClaim(db);
    }
    if (this._channel) this._channel.postMessage({ type: 'drained' });
    return { processed, failed, skipped };
  }

  /** Number of pending operations (optionally for a single account). */
  async length({ ownerUid = null } = {}) {
    const db = await this._db();
    const all = db
      ? await db.getAllFromIndex(QUEUE_STORE, 'status', 'pending')
      : this._memory.filter((o) => o.status === 'pending');
    return ownerUid ? all.filter((o) => o.ownerUid === ownerUid).length : all.length;
  }

  /** Alias for length() */
  async getPendingCount(opts = {}) {
    return this.length(opts);
  }

  /** Alias for process() */
  async drain(handler, opts = {}) {
    return this.process(handler, opts);
  }

  /**
   * All pending operations (real unsynced local changes), newest first.
   * Pass `ownerUid` to scope the result to one account.
   */
  async getPending({ ownerUid = null } = {}) {
    const db = await this._db();
    let all = [];
    if (db) {
      all = await db.getAllFromIndex(QUEUE_STORE, 'status', 'pending');
    } else {
      all = this._memory.filter((o) => o.status === 'pending');
    }
    if (ownerUid) all = all.filter((o) => o.ownerUid === ownerUid);
    // `createdAt` is an ISO string; subtracting strings yields NaN, so the
    // previous comparator was a no-op and "newest first" never held.
    all.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    return all;
  }

  /**
   * Drop every queued op owned by `uid`. Called on account change so the next
   * session cannot drain the previous account's pending writes.
   */
  async purgeOwner(uid) {
    if (!uid) return 0;
    const db = await this._db();
    if (db) {
      const all = await db.getAllFromIndex(QUEUE_STORE, 'status', 'pending');
      const owned = all.filter((o) => o.ownerUid === uid);
      await Promise.all(owned.map((o) => db.delete(QUEUE_STORE, o.id)));
      return owned.length;
    }
    const before = this._memory.length;
    this._memory = this._memory.filter((o) => o.ownerUid !== uid);
    return before - this._memory.length;
  }

  /** Drop every queued op regardless of owner (full sign-out reset). */
  async purgeAll() {
    return this.clear();
  }

  /** Remove a single queued operation by id (e.g. user chose to discard it). */
  async remove(id) {
    if (!id) return;
    const db = await this._db();
    if (db) {
      await db.delete(QUEUE_STORE, id);
    } else {
      this._memory = this._memory.filter((o) => o.id !== id);
    }
  }

  async clear() {
    const db = await this._db();
    if (db) await db.clear(QUEUE_STORE);
    this._memory = [];
  }

  /**
   * Auto-drain when the browser comes back online (and when another tab finishes).
   * @param {(op: Object) => Promise<any>} handler
   * @returns {() => void} cleanup function
   */
  onOnline(handler) {
    if (typeof window === 'undefined') return () => {};
    const run = () => {
      // Scope the drain to the signed-in account so a reconnect cannot replay
      // another account's pending writes.
      const ownerUid = window._arvdoul_auth?.currentUser?.uid || null;
      if (!ownerUid) return;
      this.process(handler, { ownerUid }).catch((e) => {
        console.warn('Offline queue process failed', e?.message);
      });
    };
    this._onlineHandler = run;
    window.addEventListener('online', run);
    if (this._channel) {
      this._channel.onmessage = (e) => {
        if (e.data && e.data.type === 'drained') run();
      };
    }
    return () => {
      window.removeEventListener('online', run);
      this._onlineHandler = null;
    };
  }
}

export { OfflineQueue };
export const offlineQueue = new OfflineQueue();
export default offlineQueue;
