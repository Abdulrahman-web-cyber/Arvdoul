import { logger as __log } from './Logger.js';
import { logIgnored } from './logIgnored.js';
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

export const QUEUE_DB = 'arvdoul_offline_queue';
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
    this._syncingIds = new Set();
    this._recentCompleted = [];
    this._statusListeners = new Set();
    this._draining = false;
    this._onlineHandler = null;
    this._tabId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(`${QUEUE_DB}_sync`)
        : null;
  }

  subscribeStatus(listener) {
    if (typeof listener !== 'function') return () => {};
    this._statusListeners.add(listener);
    return () => this._statusListeners.delete(listener);
  }

  _emitStatus(ownerUid = null) {
    if (this._statusListeners.size === 0) return;
    this.getStatusSummary({ ownerUid })
      .then((summary) => {
        this._statusListeners.forEach((fn) => {
          try {
            fn(summary);
          } catch (error) { logIgnored('src/utils/OfflineQueue.js:88')(error);
            // ignore listener errors
          }
        });
      })
      .catch(logIgnored('src/utils/OfflineQueue.js:92'));
  }

  _resolveInverseSignature(type, payload = {}, ownerUid = null) {
    const actor = ownerUid || payload?.followerId || payload?.fromUserId || payload?.userId || '';
    if ((type === 'user.follow' || type === 'user.unfollow' || type === 'user.cancelFollowRequest') && (payload?.followingId || payload?.toUserId)) {
      const target = payload.followingId || payload.toUserId;
      return {
        inverseType: type === 'user.follow' ? 'user.unfollow' : 'user.follow',
        scopeKey: `follow:${actor}:${target}`,
      };
    }
    if ((type === 'post.like' || type === 'post.unlike') && payload?.postId) {
      return {
        inverseType: type === 'post.like' ? 'post.unlike' : 'post.like',
        scopeKey: `like:${actor}:${payload.postId}`,
      };
    }
    if ((type === 'post.save' || type === 'post.unsave') && payload?.postId) {
      return {
        inverseType: type === 'post.save' ? 'post.unsave' : 'post.save',
        scopeKey: `save:${actor}:${payload.postId}`,
      };
    }
    return null;
  }

  _isLiveSessionAuthorizedFor(opOwnerUid) {
    if (typeof window === 'undefined' || !window._arvdoul_auth) return true;
    const liveUid = window._arvdoul_auth.currentUser?.uid || null;
    if (opOwnerUid) return liveUid === opOwnerUid;
    return true;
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
    if (!Object.prototype.hasOwnProperty.call(PRIORITY_RANK, priority)) priority = 'medium';
    // Partition key: queued writes are scoped to the account that created
    // them so a drained queue can never replay account A's actions as B. When a
    // caller does not name an owner, bind the op to the live Firebase session
    // rather than leaving it unowned (an unowned op would be skipped by every
    // scoped drain and never delivered).
    const sessionUid =
      typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null;
    const effectiveOwner = ownerUid || sessionUid;
    const inverseMeta = this._resolveInverseSignature(type, payload, effectiveOwner);
    const effectiveIdempotencyKey =
      idempotencyKey || (inverseMeta ? `${type}:${inverseMeta.scopeKey}` : null);

    const entry = {
      type,
      payload,
      idempotencyKey: effectiveIdempotencyKey,
      priority,
      ownerUid: effectiveOwner,
      attempts: 0,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    const db = await this._db();
    if (db) {
      if (inverseMeta) {
        const pendingAll = await db.getAllFromIndex(QUEUE_STORE, 'status', 'pending');
        const inverseMatches = pendingAll.filter((o) => {
          const sig = this._resolveInverseSignature(o.type, o.payload, o.ownerUid);
          return (
            o.ownerUid === effectiveOwner &&
            o.type === inverseMeta.inverseType &&
            sig?.scopeKey === inverseMeta.scopeKey
          );
        });
        if (inverseMatches.length > 0) {
          await Promise.all(inverseMatches.map((o) => db.delete(QUEUE_STORE, o.id)));
        }
      }
      // Idempotency: skip if an identical pending op is already queued.
      if (effectiveIdempotencyKey) {
        const existing = await db.getFromIndex(QUEUE_STORE, 'idempotencyKey', effectiveIdempotencyKey);
        if (existing && existing.status === 'pending' && existing.ownerUid === effectiveOwner) {
          return existing.id;
        }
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
      const addedId = await db.add(QUEUE_STORE, entry);
      this._emitStatus(effectiveOwner);
      return addedId;
    }
    // Memory fallback
    if (inverseMeta) {
      this._memory = this._memory.filter((o) => {
        if (o.status !== 'pending' || o.ownerUid !== effectiveOwner || o.type !== inverseMeta.inverseType) {
          return true;
        }
        const sig = this._resolveInverseSignature(o.type, o.payload, o.ownerUid);
        return sig?.scopeKey !== inverseMeta.scopeKey;
      });
    }
    const dup =
      effectiveIdempotencyKey &&
      this._memory.find(
        (o) =>
          o.idempotencyKey === effectiveIdempotencyKey &&
          o.status === 'pending' &&
          o.ownerUid === effectiveOwner
      );
    if (dup) return dup.id || 0;
    const assignedId = entry.id || Date.now() + Math.floor(Math.random() * 1000);
    entry.id = assignedId;
    this._memory.push(entry);
    if (this._memory.length > MAX_QUEUE_SIZE) this._memory.shift();
    this._emitStatus(effectiveOwner);
    return assignedId;
  }

  async _tryClaim(db) {
    if (!db) return true; // single-instance (memory) mode
    const now = Date.now();
    // get-then-put across two transactions is a race: two tabs can both see no
    // claim and both start draining. Keep the check and the claim in one
    // readwrite transaction so IndexedDB serialises the decision.
    const tx = db.transaction(META_STORE, 'readwrite');
    const claim = await tx.store.get('drain_claim');
    if (claim && claim.expiresAt > now && claim.tabId !== this._tabId) {
      await tx.done;
      return false;
    }
    await tx.store.put(
      { tabId: this._tabId, expiresAt: now + CLAIM_TTL_MS },
      'drain_claim'
    );
    await tx.done;
    return true;
  }

  async _refreshClaim(db) {
    if (!db) return false;
    // Never steal a claim another tab acquired after our TTL expired.
    const tx = db.transaction(META_STORE, 'readwrite');
    const claim = await tx.store.get('drain_claim');
    if (!claim || claim.tabId !== this._tabId) {
      await tx.done;
      return false;
    }
    await tx.store.put(
      { tabId: this._tabId, expiresAt: Date.now() + CLAIM_TTL_MS },
      'drain_claim'
    );
    await tx.done;
    return true;
  }

  async _releaseClaim(db) {
    if (!db) return;
    const tx = db.transaction(META_STORE, 'readwrite');
    const claim = await tx.store.get('drain_claim');
    if (claim && claim.tabId === this._tabId) await tx.store.delete('drain_claim');
    await tx.done;
  }

  /**
   * Drain the queue: run `handler(operation)` for each pending op (priority
   * order, concurrent batches), removing on success and retrying with backoff
   * on failure. Only one tab drains at a time (TTL claim).
   * @param {(op: Object) => Promise<any>} handler
   * @param {{ownerUid?: string|null, validateAuth?: (ownerUid: string|null) => Promise<boolean>|boolean}} [opts]
   * @returns {Promise<{processed: number, failed: number, skipped: number}>}
   */
  async process(handler, { ownerUid = null, validateAuth = null } = {}) {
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
    let claimLost = false;
    // A handler can legitimately take longer than the 30 s claim TTL. Refresh
    // while work is in flight; otherwise a second tab takes the expired claim
    // and replays the same operations concurrently.
    const claimHeartbeat = db
      ? setInterval(() => {
          this._refreshClaim(db)
            .then((stillOwner) => {
              if (!stillOwner) claimLost = true;
            })
            .catch((err) => __log.warn('Offline queue claim refresh failed', err?.message));
        }, Math.max(1000, Math.floor(CLAIM_TTL_MS / 2)))
      : null;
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
        if (claimLost) break;
        const batch = pending.slice(i, i + DRAIN_CONCURRENCY);
        await Promise.all(
          batch.map(async (op) => {
            if (!belongsToSession(op)) {
              skipped++;
              return;
            }
            if (!this._isLiveSessionAuthorizedFor(op.ownerUid)) {
              skipped++;
              return;
            }
            if (typeof validateAuth === 'function') {
              const allowed = await validateAuth(op.ownerUid).catch(() => false);
              if (!allowed) {
                skipped++;
                return;
              }
            }
            this._syncingIds.add(op.id);
            this._emitStatus(ownerUid);
            try {
              await handler(op);
              if (db) await db.delete(QUEUE_STORE, op.id);
              else op.status = 'done';
              this._recentCompleted.unshift({
                id: op.id,
                type: op.type,
                ownerUid: op.ownerUid || null,
                status: 'completed',
                completedAt: new Date().toISOString(),
              });
              if (this._recentCompleted.length > 50) {
                this._recentCompleted.length = 50;
              }
              processed++;
            } catch (err) {
              op.attempts = (op.attempts || 0) + 1;
              if (isPermanentQueueError(err) || op.attempts >= this.maxAttempts) {
                op.status = 'failed';
                op.lastError = err?.code || err?.message || 'failed';
                op.failedAt = new Date().toISOString();
                if (db) await db.put(QUEUE_STORE, op);
                else {
                  const idx = this._memory.indexOf(op);
                  if (idx !== -1) this._memory[idx] = op;
                }
                failed++;
              } else {
                op.status = 'pending';
                op.lastError = err?.code || err?.message || null;
                if (db) await db.put(QUEUE_STORE, op);
                await new Promise((r) => setTimeout(r, this.baseDelayMs * op.attempts));
              }
            } finally {
              this._syncingIds.delete(op.id);
            }
          })
        );
        const stillOwner = await this._refreshClaim(db);
        if (!stillOwner) {
          // Another tab acquired the claim while this batch ran. Do not start
          // the next batch under an ownership we no longer hold.
          claimLost = true;
          break;
        }
        this._emitStatus(ownerUid);
      }
    } finally {
      if (claimHeartbeat) clearInterval(claimHeartbeat);
      this._syncingIds.clear();
      this._draining = false;
      await this._releaseClaim(db);
      this._emitStatus(ownerUid);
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
    all.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    return all;
  }

  /** Failed operations requiring safe user review/retry or discard. */
  async getFailed({ ownerUid = null } = {}) {
    const db = await this._db();
    let all = db
      ? await db.getAllFromIndex(QUEUE_STORE, 'status', 'failed')
      : this._memory.filter((o) => o.status === 'failed');
    if (ownerUid) all = all.filter((o) => o.ownerUid === ownerUid);
    all.sort((a, b) => new Date(b.failedAt || b.createdAt || 0) - new Date(a.failedAt || a.createdAt || 0));
    return all;
  }

  /** Recently completed operations in this session. */
  getCompleted({ ownerUid = null } = {}) {
    return ownerUid
      ? this._recentCompleted.filter((o) => o.ownerUid === ownerUid)
      : [...this._recentCompleted];
  }

  /** Full lifecycle status snapshot (`queued`, `syncing`, `failed`, `completed`, `idle`). */
  async getStatusSummary({ ownerUid = null } = {}) {
    const [pendingOps, failedOps] = await Promise.all([
      this.getPending({ ownerUid }),
      this.getFailed({ ownerUid }),
    ]);
    const completedOps = this.getCompleted({ ownerUid });
    const syncingCount = pendingOps.filter((o) => this._syncingIds.has(o.id)).length +
      (this._draining && pendingOps.length === 0 ? this._syncingIds.size : 0);
    const queuedCount = pendingOps.length;
    const failedCount = failedOps.length;
    const completedCount = completedOps.length;

    let status = 'idle';
    if (this._draining || syncingCount > 0) status = 'syncing';
    else if (failedCount > 0) status = 'failed';
    else if (queuedCount > 0) status = 'queued';
    else if (completedCount > 0) status = 'completed';

    return {
      status,
      queuedCount,
      syncingCount,
      failedCount,
      completedCount,
      totalPending: queuedCount,
      queuedOps: pendingOps,
      failedOps,
    };
  }

  /** Safely requeue a failed op belonging to `ownerUid` (never cross-account). */
  async retryFailed(id, { ownerUid = null } = {}) {
    if (id === null || id === undefined) return false;
    const db = await this._db();
    if (db) {
      const op = await db.get(QUEUE_STORE, id);
      if (!op || op.status !== 'failed') return false;
      if (ownerUid && op.ownerUid !== ownerUid) return false;
      op.status = 'pending';
      op.attempts = 0;
      op.lastError = null;
      await db.put(QUEUE_STORE, op);
      this._emitStatus(op.ownerUid || ownerUid);
      return true;
    }
    const op = this._memory.find((o) => o.id === id && o.status === 'failed');
    if (!op) return false;
    if (ownerUid && op.ownerUid !== ownerUid) return false;
    op.status = 'pending';
    op.attempts = 0;
    op.lastError = null;
    this._emitStatus(op.ownerUid || ownerUid);
    return true;
  }

  /** Safely discard a single op owned by `ownerUid`. */
  async discardOp(id, { ownerUid = null } = {}) {
    if (id === null || id === undefined) return false;
    const db = await this._db();
    if (db) {
      const op = await db.get(QUEUE_STORE, id);
      if (!op) return false;
      if (ownerUid && op.ownerUid !== ownerUid) return false;
      await db.delete(QUEUE_STORE, id);
      this._emitStatus(op.ownerUid || ownerUid);
      return true;
    }
    const idx = this._memory.findIndex((o) => o.id === id && (!ownerUid || o.ownerUid === ownerUid));
    if (idx === -1) return false;
    this._memory.splice(idx, 1);
    this._emitStatus(ownerUid);
    return true;
  }

  /**
   * Drop every queued/failed op owned by `uid`. Called on account change so the next
   * session cannot drain the previous account's pending writes.
   */
  async purgeOwner(uid) {
    if (!uid) return 0;
    this._recentCompleted = this._recentCompleted.filter((o) => o.ownerUid !== uid);
    const db = await this._db();
    if (db) {
      const [pending, failed] = await Promise.all([
        db.getAllFromIndex(QUEUE_STORE, 'status', 'pending'),
        db.getAllFromIndex(QUEUE_STORE, 'status', 'failed'),
      ]);
      const owned = [...pending, ...failed].filter((o) => o.ownerUid === uid);
      await Promise.all(owned.map((o) => db.delete(QUEUE_STORE, o.id)));
      this._emitStatus(uid);
      return owned.length;
    }
    const before = this._memory.length;
    this._memory = this._memory.filter((o) => o.ownerUid !== uid);
    this._emitStatus(uid);
    return before - this._memory.length;
  }

  /** Drop every queued op regardless of owner (full sign-out reset). */
  async purgeAll() {
    this._recentCompleted = [];
    const res = await this.clear();
    this._emitStatus(null);
    return res;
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
    this._emitStatus(null);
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
        __log.warn('Offline queue process failed', e?.message);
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
