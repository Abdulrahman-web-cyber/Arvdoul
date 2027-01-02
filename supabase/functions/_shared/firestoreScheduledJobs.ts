import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreRunAggregationQuery,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
} from './firebaseAdminRest.ts';
import {
  dispatchAuthoritativeNotification,
  shouldDeliverNotification,
} from './notificationPipeline.ts';

type AnySupabaseClient = SupabaseClient<any, any, any>;
type FirestoreDoc = Record<string, unknown> & {
  __id?: string;
  __path?: string;
  __updateTime?: string;
};

const SCHEDULED_POST_BATCH = 50;
const EXPIRED_POST_BATCH = 100;
const SCHEDULED_EVENT_BATCH = 50;

function postDocPath(doc: FirestoreDoc): string {
  return String(doc.__path || (doc.__id ? `posts/${doc.__id}` : ''));
}

function updateWrite(
  path: string,
  values: Record<string, unknown>,
  updateTime?: string,
): Record<string, unknown> {
  const fieldPaths = Object.keys(values);
  return {
    update: {
      name: fullFirestoreDocResourceName(path),
      fields: encodeFirestoreFields(values),
    },
    updateMask: { fieldPaths },
    currentDocument: updateTime ? { updateTime } : { exists: true },
  };
}

export async function publishDueScheduledPosts(): Promise<{
  scanned: number;
  published: number;
  skipped: number;
  failed: number;
}> {
  const now = new Date();
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'posts' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'scheduled' } } },
          { fieldFilter: { field: { fieldPath: 'scheduledTime' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: now.toISOString() } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'scheduledTime' }, direction: 'ASCENDING' }],
    limit: SCHEDULED_POST_BATCH,
  }) as FirestoreDoc[];

  let published = 0;
  let skipped = 0;
  let failed = 0;

  for (const post of rows) {
    const id = String(post.__id || '');
    const path = postDocPath(post);
    if (!id || !path) {
      failed += 1;
      continue;
    }

    const cancelled = post.isDeleted === true ||
      post.moderationStatus === 'removed' ||
      post.moderationStatus === 'rejected' ||
      post.isHidden === true;
    const authorId = String(post.authorId || '').trim();
    const values: Record<string, unknown> = cancelled
      ? {
          status: 'cancelled',
          schedulePublishSkippedReason: post.isDeleted === true
            ? 'post_deleted'
            : post.isHidden === true ? 'post_hidden' : 'moderation_removed',
          updatedAt: now,
        }
      : {
          status: 'published',
          publishedAt: now,
          updatedAt: now,
        };

    const writes: Array<Record<string, unknown>> = [
      updateWrite(path, values, typeof post.__updateTime === 'string' ? post.__updateTime : undefined),
    ];

    // Publishing a scheduled public post is a visibility transition. Enqueue
    // its feed task in the same Firestore commit as the status change so the
    // scheduled-post path does not depend on a Firebase onUpdate trigger.
    const fanoutEligible = !cancelled &&
      authorId &&
      post.visibility === 'public';
    const fanoutTaskPath = fanoutEligible ? `fanout_tasks/${id}_${authorId}` : '';
    if (fanoutEligible) {
      const existingFanoutTask = await firestoreGetDoc(fanoutTaskPath, { useAdmin: true });
      if (!existingFanoutTask) {
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(fanoutTaskPath),
            fields: encodeFirestoreFields({
              postId: id,
              authorId,
              snapshot: {
                type: String(post.type || 'post'),
                content: String(post.content || ''),
                media: Array.isArray(post.media) ? post.media : [],
                tags: Array.isArray(post.tags) ? post.tags : [],
                createdAt: post.createdAt || now,
              },
              status: 'pending',
              retries: 0,
              createdAt: now,
              updatedAt: now,
            }),
          },
          currentDocument: { exists: false },
        });
      }
    }

    if (!cancelled && authorId) {
      const eventId = `scheduled_published_${id}`;
      const eventPath = `scheduled_post_events/${eventId}`;
      const existingEvent = await firestoreGetDoc(eventPath, { useAdmin: true }).catch(() => null);
      if (!existingEvent) {
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(eventPath),
            fields: encodeFirestoreFields({
              eventId,
              eventType: 'scheduled_post_published',
              postId: id,
              authorId,
              status: 'pending',
              attempts: 0,
              createdAt: now,
              updatedAt: now,
            }),
          },
          currentDocument: { exists: false },
        });
      }
    }

    try {
      await firestoreCommitWrites(writes);
      if (cancelled) skipped += 1;
      else published += 1;
    } catch (error) {
      if (isFirestoreConflictError(error)) {
        // A concurrent Firebase trigger may have created the deterministic
        // fan-out task first. Retry only the post/event writes without the
        // create-only task write; never overwrite the winner's task state.
        if (fanoutTaskPath) {
          try {
            const winner = await firestoreGetDoc(fanoutTaskPath, { useAdmin: true });
            if (winner) {
              const retryWrites: Array<Record<string, unknown>> = [
                updateWrite(path, values, typeof post.__updateTime === 'string' ? post.__updateTime : undefined),
              ];
              if (!cancelled && authorId) {
                const eventId = `scheduled_published_${id}`;
                const eventPath = `scheduled_post_events/${eventId}`;
                const existingEvent = await firestoreGetDoc(eventPath, { useAdmin: true });
                if (!existingEvent) {
                  retryWrites.push({
                    update: {
                      name: fullFirestoreDocResourceName(eventPath),
                      fields: encodeFirestoreFields({
                        eventId,
                        eventType: 'scheduled_post_published',
                        postId: id,
                        authorId,
                        status: 'pending',
                        attempts: 0,
                        createdAt: now,
                        updatedAt: now,
                      }),
                    },
                    currentDocument: { exists: false },
                  });
                }
              }
              await firestoreCommitWrites(retryWrites);
              published += 1;
              continue;
            }
          } catch (retryError) {
            if (!isFirestoreConflictError(retryError)) {
              failed += 1;
              continue;
            }
          }
        }
        skipped += 1;
        continue;
      }
      failed += 1;
    }
  }

  return { scanned: rows.length, published, skipped, failed };
}

export async function archiveExpiredPosts(): Promise<{
  scanned: number;
  archived: number;
  skipped: number;
  failed: number;
}> {
  const now = new Date();
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'posts' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
          { fieldFilter: { field: { fieldPath: 'expiresAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: now.toISOString() } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'expiresAt' }, direction: 'ASCENDING' }],
    limit: EXPIRED_POST_BATCH,
  }) as FirestoreDoc[];

  let archived = 0;
  let skipped = 0;
  let failed = 0;
  for (const post of rows) {
    const id = String(post.__id || '');
    const path = postDocPath(post);
    if (!id || !path) {
      failed += 1;
      continue;
    }
    try {
      const writes: Array<Record<string, unknown>> = [
        updateWrite(path, {
          isDeleted: true,
          deletionReason: 'expired',
          deletedAt: now,
          updatedAt: now,
        }, typeof post.__updateTime === 'string' ? post.__updateTime : undefined),
      ];
      const authorId = String(post.authorId || '').trim();
      if (authorId) {
        const authorDoc = await firestoreGetDoc(`users/${authorId}`, { useAdmin: true });
        if (authorDoc) {
          writes.push({
            transform: {
              document: fullFirestoreDocResourceName(`users/${authorId}`),
              fieldTransforms: [
                { fieldPath: 'postCount', increment: { integerValue: '-1' } },
                { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
              ],
            },
          });
        }
      }
      await firestoreCommitWrites(writes);
      archived += 1;
    } catch (error) {
      if (isFirestoreConflictError(error)) skipped += 1;
      else failed += 1;
    }
  }
  return { scanned: rows.length, archived, skipped, failed };
}

export async function dispatchScheduledPostNotifications(
  supabase: AnySupabaseClient,
): Promise<{ scanned: number; completed: number; skipped: number; failed: number }> {
  if (!getFirebaseAdminAvailability().configured) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_UNCONFIGURED: scheduled post notifications require authoritative Firestore writes');
  }

  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'scheduled_post_events' }],
    where: {
      fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } },
    },
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
    limit: SCHEDULED_EVENT_BATCH,
  }) as FirestoreDoc[];

  let completed = 0;
  let skipped = 0;
  let failed = 0;
  for (const event of rows) {
    const eventId = String(event.__id || '');
    const eventPath = String(event.__path || (eventId ? `scheduled_post_events/${eventId}` : ''));
    const postId = String(event.postId || '').trim();
    const authorId = String(event.authorId || '').trim();
    if (!eventId || !eventPath || !postId || !authorId) {
      failed += 1;
      continue;
    }

    try {
      const [inAppGate, pushGate] = await Promise.all([
        shouldDeliverNotification(authorId, 'system', 'inApp'),
        shouldDeliverNotification(authorId, 'system', 'push'),
      ]);
      const result = await dispatchAuthoritativeNotification(supabase, {
        recipientId: authorId,
        type: 'system',
        title: 'Your scheduled post is live',
        message: 'The post you scheduled has been published.',
        actionUrl: `/post/${postId}`,
        metadata: { postId },
        idempotencyKey: `scheduled_published_${postId}`,
        enqueuePush: true,
        immediateDrain: false,
      });

      if (inAppGate.deliver && !result.inAppPersisted) {
        throw new Error('Scheduled post in-app notification was not persisted');
      }
      if (pushGate.deliver && !result.pushQueued) {
        throw new Error(result.pushQueueReason || 'Scheduled post push was not queued');
      }
      const noChannel = !inAppGate.deliver && !pushGate.deliver;

      const patch = updateWrite(eventPath, {
        status: 'completed',
        completedAt: new Date(),
        updatedAt: new Date(),
        lastError: null,
      }, typeof event.__updateTime === 'string' ? event.__updateTime : undefined);
      await firestoreCommitWrites([patch]);
      if (noChannel) skipped += 1;
      else completed += 1;
    } catch (error) {
      const attempts = Number(event.attempts || 0) + 1;
      const terminal = attempts >= 12;
      const values = {
        status: terminal ? 'dead_letter' : 'pending',
        attempts,
        lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        updatedAt: new Date(),
      };
      try {
        await firestoreCommitWrites([
          updateWrite(eventPath, values, typeof event.__updateTime === 'string' ? event.__updateTime : undefined),
        ]);
      } catch {
        // Keep the original failure visible in the worker summary.
      }
      failed += 1;
    }
  }
  return { scanned: rows.length, completed, skipped, failed };
}

const USER_POST_COUNT_RECONCILE_BATCH = 300;

export async function reconcileUserPostCounts(): Promise<{
  processed: number;
  reconciled: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/user_post_count_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;

  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId: 'users' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: USER_POST_COUNT_RECONCILE_BATCH,
  };
  if (lastId) {
    structuredQuery.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`users/${lastId}`) }],
      before: false,
    };
  }

  const rows = await firestoreRunQuery('', structuredQuery) as FirestoreDoc[];
  if (rows.length === 0) {
    if (cursorDoc) {
      await firestoreCommitWrites([
        updateWrite(cursorPath, { lastId: null, updatedAt: new Date() },
          typeof cursorDoc.__updateTime === 'string' ? cursorDoc.__updateTime : undefined),
      ]);
    }
    return { processed: 0, reconciled: 0, nextCursor: null };
  }

  const userUpdates: Array<Record<string, unknown>> = [];
  let reconciled = 0;
  for (const user of rows) {
    const uid = String(user.__id || '');
    const userPath = String(user.__path || (uid ? `users/${uid}` : ''));
    if (!uid || !userPath) continue;

    const aggregate = await firestoreRunAggregationQuery('', {
      structuredQuery: {
        from: [{ collectionId: 'posts' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'authorId' }, op: 'EQUAL', value: { stringValue: uid } } },
              { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
            ],
          },
        },
      },
      aggregations: [{ count: {}, alias: 'count' }],
    });
    const actualCount = Math.max(0, Math.floor(Number(aggregate.count || 0)));
    if (Number(user.postCount || 0) !== actualCount) {
      userUpdates.push(updateWrite(userPath, {
        postCount: actualCount,
        updatedAt: new Date(),
      }, typeof user.__updateTime === 'string' ? user.__updateTime : undefined));
      reconciled += 1;
    }
  }

  const tailId = String(rows[rows.length - 1]?.__id || '');
  const nextCursor = rows.length < USER_POST_COUNT_RECONCILE_BATCH ? null : tailId;
  const cursorValues = { lastId: nextCursor, updatedAt: new Date() };
  if (cursorDoc) {
    userUpdates.push(updateWrite(cursorPath, cursorValues,
      typeof cursorDoc.__updateTime === 'string' ? cursorDoc.__updateTime : undefined));
  } else {
    userUpdates.push({
      update: {
        name: fullFirestoreDocResourceName(cursorPath),
        fields: encodeFirestoreFields(cursorValues),
      },
      currentDocument: { exists: false },
    });
  }

  if (userUpdates.length > 0) await firestoreCommitWrites(userUpdates);
  return { processed: rows.length, reconciled, nextCursor };
}

const USER_COUNTER_RECONCILE_BATCH = 100;
const USER_COUNTER_SHARDS = 10;
const USER_COUNTER_FIELDS = ['followerCount', 'followingCount'] as const;

function counterShardHash(value: string): string {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

function counterShardPath(uid: string, field: string, shard: number): string {
  return `counter_shards/${counterShardHash(`users/${uid}`)}__${field}__${shard}`;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function aggregateUserCounters(): Promise<{
  processed: number;
  mirrored: number;
  shardsReconciled: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/user_counter_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;

  const query: Record<string, unknown> = {
    from: [{ collectionId: 'users' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: USER_COUNTER_RECONCILE_BATCH,
  };
  if (lastId) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`users/${lastId}`) }],
      before: false,
    };
  }

  const users = await firestoreRunQuery('', query) as FirestoreDoc[];
  if (users.length === 0) {
    if (cursorDoc) {
      await firestoreCommitWrites([
        updateWrite(cursorPath, { lastId: null, updatedAt: new Date() },
          typeof cursorDoc.__updateTime === 'string' ? cursorDoc.__updateTime : undefined),
      ]);
    }
    return { processed: 0, mirrored: 0, shardsReconciled: 0, nextCursor: null };
  }

  const shardPaths = users.flatMap((user) => {
    const uid = String(user.__id || '');
    return uid
      ? USER_COUNTER_FIELDS.flatMap((field) =>
          Array.from({ length: USER_COUNTER_SHARDS }, (_, shard) => counterShardPath(uid, field, shard)),
        )
      : [];
  });
  const shardDocs: Record<string, Record<string, unknown> | null> = {};
  for (let index = 0; index < shardPaths.length; index += 500) {
    Object.assign(
      shardDocs,
      await firestoreBatchGetDocs(shardPaths.slice(index, index + 500), { useAdmin: true }),
    );
  }

  const authoritative = await mapWithConcurrency(users, 10, async (user) => {
    const uid = String(user.__id || '');
    if (!uid) return { uid, followerCount: 0, followingCount: 0 };
    const [followers, following] = await Promise.all([
      firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: 'follows' }],
          where: { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: uid } } },
        },
        aggregations: [{ count: {}, alias: 'count' }],
      }),
      firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: 'follows' }],
          where: { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: uid } } },
        },
        aggregations: [{ count: {}, alias: 'count' }],
      }),
    ]);
    return {
      uid,
      followerCount: Math.max(0, Math.floor(Number(followers.count || 0))),
      followingCount: Math.max(0, Math.floor(Number(following.count || 0))),
    };
  });

  const writes: Array<Record<string, unknown>> = [];
  let mirrored = 0;
  let shardsReconciled = 0;
  const now = new Date();

  for (let index = 0; index < users.length; index += 1) {
    const user = users[index];
    const uid = String(user.__id || '');
    if (!uid) continue;
    const counts = authoritative[index];
    const userPatch: Record<string, unknown> = {};

    for (const field of USER_COUNTER_FIELDS) {
      const value = field === 'followerCount' ? counts.followerCount : counts.followingCount;
      const paths = Array.from({ length: USER_COUNTER_SHARDS }, (_, shard) => counterShardPath(uid, field, shard));
      const existing = paths.map((path) => shardDocs[path] || null);
      const hasAnyShard = existing.some(Boolean);

      // Preserve legacy raw values only when no shard has ever existed and the
      // authoritative edge count is zero, matching the Firebase mirror contract.
      if (hasAnyShard || value > 0) {
        const shardZeroPath = paths[0];
        const shardZero = existing[0];
        const otherShardsExist = existing.slice(1).some(Boolean);
        const shardZeroValue = Number(shardZero?.value || 0);
        if (!shardZero || shardZeroValue !== value || otherShardsExist) {
          writes.push({
            update: {
              name: fullFirestoreDocResourceName(shardZeroPath),
              fields: encodeFirestoreFields({ value, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['value', 'updatedAt'] },
            currentDocument: shardZero && typeof shardZero.__updateTime === 'string'
              ? { updateTime: shardZero.__updateTime }
              : shardZero ? { exists: true } : { exists: false },
          });
          for (let shard = 1; shard < USER_COUNTER_SHARDS; shard += 1) {
            const existingShard = existing[shard];
            if (!existingShard) continue;
            writes.push({
              delete: fullFirestoreDocResourceName(paths[shard]),
              currentDocument: typeof existingShard.__updateTime === 'string'
                ? { updateTime: existingShard.__updateTime }
                : { exists: true },
            });
          }
          shardsReconciled += 1;
        }
        if (Number(user[field] || 0) !== value) userPatch[field] = value;
      }
    }

    if (Object.keys(userPatch).length > 0) {
      writes.push(updateWrite(String(user.__path || `users/${uid}`), {
        ...userPatch,
        updatedAt: now,
      }, typeof user.__updateTime === 'string' ? user.__updateTime : undefined));
      mirrored += 1;
    }
  }

  const tailId = String(users[users.length - 1]?.__id || '');
  const nextCursor = users.length < USER_COUNTER_RECONCILE_BATCH ? null : tailId;
  const cursorValues = { lastId: nextCursor, updatedAt: now };
  if (cursorDoc) {
    writes.push(updateWrite(cursorPath, cursorValues,
      typeof cursorDoc.__updateTime === 'string' ? cursorDoc.__updateTime : undefined));
  } else {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(cursorPath),
        fields: encodeFirestoreFields(cursorValues),
      },
      currentDocument: { exists: false },
    });
  }

  for (let index = 0; index < writes.length; index += 400) {
    await firestoreCommitWrites(writes.slice(index, index + 400));
  }
  return { processed: users.length, mirrored, shardsReconciled, nextCursor };
}

const RETENTION_PAGE_SIZE = 300;
const RETENTION_MAX_PAGES = 10;
const PUSH_SENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PUSH_DEAD_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function timestampMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === 'object') {
    const rec = value as { toMillis?: () => number; seconds?: unknown; _seconds?: unknown };
    if (typeof rec.toMillis === 'function') {
      const ms = rec.toMillis();
      return Number.isFinite(ms) ? ms : 0;
    }
    const rawSec = rec.seconds ?? rec._seconds;
    if (rawSec != null) {
      const s = Number(rawSec);
      return Number.isFinite(s) ? s * 1000 : 0;
    }
  }
  return 0;
}

async function drainExpiredFirestoreCollection(
  collectionId: string,
  now: Date,
  filter?: (doc: FirestoreDoc) => boolean,
): Promise<number> {
  let deleted = 0;
  let cursorExpireAt: string | null = null;
  let cursorPath: string | null = null;

  for (let page = 0; page < RETENTION_MAX_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'expireAt' },
          op: 'LESS_THAN',
          value: { timestampValue: now.toISOString() },
        },
      },
      orderBy: [
        { field: { fieldPath: 'expireAt' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: RETENTION_PAGE_SIZE,
    };
    if (cursorExpireAt && cursorPath) {
      query.startAt = {
        values: [
          { timestampValue: cursorExpireAt },
          { referenceValue: fullFirestoreDocResourceName(cursorPath) },
        ],
        before: false,
      };
    }

    const rows = await firestoreRunQuery('', query) as FirestoreDoc[];
    if (rows.length === 0) break;
    const eligible = rows.filter((doc) => !filter || filter(doc));
    const deletes = eligible
      .filter((doc) => typeof doc.__path === 'string')
      .map((doc) => ({
        delete: fullFirestoreDocResourceName(String(doc.__path)),
        ...(typeof doc.__updateTime === 'string'
          ? { currentDocument: { updateTime: doc.__updateTime } }
          : {}),
      }));

    for (let index = 0; index < deletes.length; index += 400) {
      try {
        await firestoreCommitWrites(deletes.slice(index, index + 400));
        deleted += deletes.slice(index, index + 400).length;
      } catch (error) {
        if (!isFirestoreConflictError(error)) throw error;
      }
    }

    const tail = rows[rows.length - 1];
    const tailExpMs = timestampMs(tail.expireAt);
    cursorExpireAt = typeof tail.expireAt === 'string'
      ? tail.expireAt
      : tailExpMs > 0 ? new Date(tailExpMs).toISOString() : null;
    cursorPath = typeof tail.__path === 'string' ? tail.__path : null;
    if (rows.length < RETENTION_PAGE_SIZE || !cursorExpireAt || !cursorPath) break;
  }
  return deleted;
}

export async function purgeExpiredOperationalRows(): Promise<{
  pushQueue: number;
  notificationDedupe: number;
  systemLoadShards: number;
  answerIdempotency: number;
  total: number;
}> {
  const now = new Date();
  const sentCutoff = now.getTime() - PUSH_SENT_TTL_MS;
  const deadCutoff = now.getTime() - PUSH_DEAD_TTL_MS;
  const [pushQueue, notificationDedupe, systemLoadShards, answerIdempotency] = await Promise.all([
    drainExpiredFirestoreCollection('push_queue', now, (doc) => {
      const status = String(doc.status || '').toLowerCase();
      if (status === 'pending' || status === 'processing') return false;
      const updated = timestampMs(doc.updatedAt) || timestampMs(doc.createdAt);
      if (status === 'dead_letter') return updated === 0 || updated < deadCutoff;
      return updated === 0 || updated < sentCutoff;
    }),
    drainExpiredFirestoreCollection('notification_dedupe', now),
    drainExpiredFirestoreCollection('system_load_shards', now),
    drainExpiredFirestoreCollection('answer_idempotency', now),
  ]);
  return {
    pushQueue,
    notificationDedupe,
    systemLoadShards,
    answerIdempotency,
    total: pushQueue + notificationDedupe + systemLoadShards + answerIdempotency,
  };
}

const LIVE_ROOM_PAGE_SIZE = 40;
const LIVE_ROOM_SUBCOLLECTION_PAGE_SIZE = 200;
const LIVE_ROOM_MAX_PAGES = 5;

async function sweepLiveRoomSubcollection(
  roomPath: string,
  collectionId: string,
  fieldPath: string,
  cutoff: Date,
): Promise<number> {
  let deleted = 0;
  let cursorTimestamp: string | null = null;
  let cursorPath: string | null = null;
  for (let page = 0; page < LIVE_ROOM_MAX_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: 'LESS_THAN',
          value: { timestampValue: cutoff.toISOString() },
        },
      },
      orderBy: [
        { field: { fieldPath }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: LIVE_ROOM_SUBCOLLECTION_PAGE_SIZE,
    };
    if (cursorTimestamp && cursorPath) {
      query.startAt = {
        values: [
          { timestampValue: cursorTimestamp },
          { referenceValue: fullFirestoreDocResourceName(cursorPath) },
        ],
        before: false,
      };
    }
    const rows = await firestoreRunQuery(roomPath, query) as FirestoreDoc[];
    if (rows.length === 0) break;
    const deletes = rows
      .filter((row) => typeof row.__path === 'string')
      .map((row) => ({
        delete: fullFirestoreDocResourceName(String(row.__path)),
        ...(typeof row.__updateTime === 'string'
          ? { currentDocument: { updateTime: row.__updateTime } }
          : {}),
      }));
    for (let index = 0; index < deletes.length; index += 400) {
      try {
        const batch = deletes.slice(index, index + 400);
        await firestoreCommitWrites(batch);
        deleted += batch.length;
      } catch (error) {
        if (!isFirestoreConflictError(error)) throw error;
      }
    }
    const tail = rows[rows.length - 1];
    const tailTsMs = timestampMs(tail[fieldPath]);
    cursorTimestamp = typeof tail[fieldPath] === 'string'
      ? String(tail[fieldPath])
      : tailTsMs > 0 ? new Date(tailTsMs).toISOString() : null;
    cursorPath = typeof tail.__path === 'string' ? tail.__path : null;
    if (rows.length < LIVE_ROOM_SUBCOLLECTION_PAGE_SIZE || !cursorTimestamp || !cursorPath) break;
  }
  return deleted;
}

export async function sweepLiveRoomTransport(): Promise<{
  roomsScanned: number;
  roomsDeleted: number;
  rowsDeleted: number;
  failures: number;
}> {
  const now = Date.now();
  const signalCutoff = new Date(now - 2 * 60 * 1000);
  const participantCutoff = new Date(now - 10 * 60 * 1000);
  const eventCutoff = new Date(now - 60 * 60 * 1000);
  const emptyRoomCutoff = now - 60 * 60 * 1000;
  let roomsScanned = 0;
  let roomsDeleted = 0;
  let rowsDeleted = 0;
  let failures = 0;
  let cursorPath: string | null = null;

  for (let page = 0; page < LIVE_ROOM_MAX_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      from: [{ collectionId: 'live_rooms' }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: LIVE_ROOM_PAGE_SIZE,
    };
    if (cursorPath) {
      query.startAt = {
        values: [{ referenceValue: fullFirestoreDocResourceName(cursorPath) }],
        before: false,
      };
    }
    const rooms = await firestoreRunQuery('', query) as FirestoreDoc[];
    if (rooms.length === 0) break;
    roomsScanned += rooms.length;
    const results = await mapWithConcurrency(rooms, 6, async (room) => {
      const roomPath = String(room.__path || '');
      if (!roomPath) return { rowsDeleted: 0, roomDeleted: 0, failed: 1 };
      try {
        const [signals, participants, events] = await Promise.all([
          sweepLiveRoomSubcollection(roomPath, 'signals', 'createdAt', signalCutoff),
          sweepLiveRoomSubcollection(roomPath, 'participants', 'updatedAt', participantCutoff),
          sweepLiveRoomSubcollection(roomPath, 'room_events', 'createdAt', eventCutoff),
        ]);
        let roomDeleted = 0;
        const lastActivity = timestampMs(room.updatedAt) || timestampMs(room.createdAt);
        if (lastActivity > 0 && lastActivity < emptyRoomCutoff) {
          const remaining = await firestoreRunQuery(roomPath, {
            from: [{ collectionId: 'participants' }],
            limit: 1,
          }) as FirestoreDoc[];
          if (remaining.length === 0) {
            try {
              await firestoreCommitWrites([{
                delete: fullFirestoreDocResourceName(roomPath),
                ...(typeof room.__updateTime === 'string'
                  ? { currentDocument: { updateTime: room.__updateTime } }
                  : {}),
              }]);
              roomDeleted = 1;
            } catch (error) {
              if (!isFirestoreConflictError(error)) throw error;
            }
          }
        }
        return { rowsDeleted: signals + participants + events, roomDeleted, failed: 0 };
      } catch {
        return { rowsDeleted: 0, roomDeleted: 0, failed: 1 };
      }
    });
    for (const result of results) {
      rowsDeleted += result.rowsDeleted;
      roomsDeleted += result.roomDeleted;
      failures += result.failed;
    }
    const tail = rooms[rooms.length - 1];
    cursorPath = typeof tail.__path === 'string' ? tail.__path : null;
    if (rooms.length < LIVE_ROOM_PAGE_SIZE || !cursorPath) break;
  }

  return { roomsScanned, roomsDeleted, rowsDeleted, failures };
}

export async function expireStaleLiveStreams(): Promise<{
  scanned: number;
  ended: number;
  skipped: number;
  failed: number;
}> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 12 * 60 * 60 * 1000);
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'live_streams' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'live' } } },
          { fieldFilter: { field: { fieldPath: 'startTime' }, op: 'LESS_THAN', value: { timestampValue: cutoff.toISOString() } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'startTime' }, direction: 'ASCENDING' }],
    limit: 100,
  }) as FirestoreDoc[];

  let ended = 0;
  let skipped = 0;
  let failed = 0;
  for (const stream of rows) {
    const path = String(stream.__path || '');
    if (!path) {
      failed += 1;
      continue;
    }
    const startMs = timestampMs(stream.startTime);
    const duration = startMs > 0 ? Math.max(0, Math.floor((now.getTime() - startMs) / 60_000)) : null;
    try {
      await firestoreCommitWrites([
        updateWrite(path, {
          status: 'ended',
          endTime: now,
          ...(duration !== null ? { duration } : {}),
          endedAt: now,
          updatedAt: now,
          endedReason: 'stale_timeout',
        }, typeof stream.__updateTime === 'string' ? stream.__updateTime : undefined),
      ]);
      ended += 1;
    } catch (error) {
      if (isFirestoreConflictError(error)) skipped += 1;
      else failed += 1;
    }
  }
  return { scanned: rows.length, ended, skipped, failed };
}

const BULK_NOTIFICATION_BATCH_SIZE = 400;
const BULK_NOTIFICATION_JOB_BATCH = 10;
const BULK_NOTIFICATION_STALE_MS = 10 * 60 * 1000;

async function resolveBulkNotificationAudience(job: FirestoreDoc): Promise<{
  recipients: string[];
  nextCursor: string | null;
}> {
  const audience = String(job.audience || 'all_users');
  const cursor = typeof job.cursor === 'string' ? job.cursor : null;
  if (audience === 'all_users') {
    const query: Record<string, unknown> = {
      from: [{ collectionId: 'users' }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: BULK_NOTIFICATION_BATCH_SIZE,
    };
    if (cursor) {
      query.startAt = {
        values: [{ referenceValue: fullFirestoreDocResourceName(`users/${cursor}`) }],
        before: false,
      };
    }
    const rows = await firestoreRunQuery('', query) as FirestoreDoc[];
    return {
      recipients: rows.map((row) => String(row.__id || '')).filter(Boolean),
      nextCursor: rows.length === BULK_NOTIFICATION_BATCH_SIZE
        ? String(rows[rows.length - 1].__id || '') || null
        : null,
    };
  }

  if (audience === 'followers') {
    const filters = job.filters && typeof job.filters === 'object'
      ? job.filters as Record<string, unknown>
      : {};
    const creatorId = String(filters.creatorId || '').trim();
    if (!creatorId) return { recipients: [], nextCursor: null };
    const query: Record<string, unknown> = {
      from: [{ collectionId: 'follows' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'followingId' },
          op: 'EQUAL',
          value: { stringValue: creatorId },
        },
      },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: BULK_NOTIFICATION_BATCH_SIZE,
    };
    if (cursor) {
      query.startAt = {
        values: [{ referenceValue: fullFirestoreDocResourceName(`follows/${cursor}`) }],
        before: false,
      };
    }
    const rows = await firestoreRunQuery('', query) as FirestoreDoc[];
    return {
      recipients: rows.map((row) => String(row.followerId || '')).filter(Boolean),
      nextCursor: rows.length === BULK_NOTIFICATION_BATCH_SIZE
        ? String(rows[rows.length - 1].__id || '') || null
        : null,
    };
  }

  return { recipients: [], nextCursor: null };
}

async function processOneBulkNotificationJob(
  supabase: AnySupabaseClient,
  candidate: FirestoreDoc,
): Promise<{ processed: number; delivered: number; skipped: number; failed: number }> {
  const jobId = String(candidate.__id || '');
  const jobPath = String(candidate.__path || (jobId ? `bulk_notification_jobs/${jobId}` : ''));
  if (!jobId || !jobPath) return { processed: 0, delivered: 0, skipped: 0, failed: 1 };

  const now = new Date();
  const retryAt = timestampMs(candidate.nextRetryAt);
  if (retryAt > now.getTime()) return { processed: 0, delivered: 0, skipped: 1, failed: 0 };

  const processingAt = timestampMs(candidate.processingAt);
  if (candidate.status === 'processing' && processingAt > 0 &&
      now.getTime() - processingAt < BULK_NOTIFICATION_STALE_MS) {
    return { processed: 0, delivered: 0, skipped: 1, failed: 0 };
  }

  try {
    await firestoreCommitWrites([
      updateWrite(jobPath, {
        status: 'processing',
        processingAt: now,
        updatedAt: now,
      }, typeof candidate.__updateTime === 'string' ? candidate.__updateTime : undefined),
    ]);
  } catch (error) {
    if (isFirestoreConflictError(error)) return { processed: 0, delivered: 0, skipped: 1, failed: 0 };
    throw error;
  }

  try {
    const job = await firestoreGetDoc(jobPath, { useAdmin: true }) as FirestoreDoc | null;
    if (!job || job.status !== 'processing') {
      return { processed: 0, delivered: 0, skipped: 1, failed: 0 };
    }
    const { recipients: rawRecipients, nextCursor } = await resolveBulkNotificationAudience(job);
    const recipients = Array.from(new Set(rawRecipients));
    const template = job.template && typeof job.template === 'object'
      ? job.template as Record<string, unknown>
      : {};
    const type = String(template.type || 'system').slice(0, 80);
    const title = String(template.title || 'Announcement').slice(0, 180);
    const message = String(template.message || '').slice(0, 2000);
    const actionUrl = String(template.actionUrl || (template.metadata as Record<string, unknown> | null)?.actionUrl || '/notifications');
    const metadata = template.metadata && typeof template.metadata === 'object'
      ? template.metadata as Record<string, unknown>
      : {};

    const deliveryResults = await mapWithConcurrency(recipients, 8, async (recipientId) => {
      const result = await dispatchAuthoritativeNotification(supabase, {
        recipientId,
        type,
        title,
        message,
        actionUrl,
        metadata,
        idempotencyKey: `bulk_${jobId}_${recipientId}`,
        enqueuePush: false,
        immediateDrain: false,
      });
      if (result.inAppPersisted) return 'delivered';
      if (result.skippedReason) return 'skipped';
      throw new Error(result.skippedReason || 'Bulk notification could not be persisted');
    });

    const delivered = deliveryResults.filter((value) => value === 'delivered').length;
    const skipped = deliveryResults.length - delivered;
    const updatedAt = new Date();
    await firestoreCommitWrites([
      updateWrite(jobPath, {
        status: nextCursor ? 'pending' : 'completed',
        cursor: nextCursor,
        totalTargets: Number(job.totalTargets || 0) + recipients.length,
        processed: Number(job.processed || 0) + delivered,
        processingAt: null,
        nextRetryAt: null,
        lastError: null,
        updatedAt,
        ...(nextCursor ? {} : { completedAt: updatedAt }),
      }, typeof job.__updateTime === 'string' ? job.__updateTime : undefined),
    ]);
    return { processed: recipients.length, delivered, skipped, failed: 0 };
  } catch (error) {
    const latest = await firestoreGetDoc(jobPath, { useAdmin: true }).catch(() => null);
    if (latest) {
      await firestoreCommitWrites([
        updateWrite(jobPath, {
          status: 'pending',
          processingAt: null,
          nextRetryAt: new Date(Date.now() + 5 * 60 * 1000),
          lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          updatedAt: new Date(),
        }, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined),
      ]).catch(() => null);
    }
    return { processed: 0, delivered: 0, skipped: 0, failed: 1 };
  }
}

export async function drainBulkNotificationJobs(
  supabase: AnySupabaseClient,
): Promise<{ jobsScanned: number; recipientsProcessed: number; delivered: number; skipped: number; failed: number }> {
  if (!getFirebaseAdminAvailability().configured) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_UNCONFIGURED: bulk notifications require authoritative Firestore writes');
  }

  const now = new Date();
  const staleCutoff = new Date(now.getTime() - BULK_NOTIFICATION_STALE_MS);
  const [pendingResult, staleResult] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'bulk_notification_jobs' }],
      where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
      limit: BULK_NOTIFICATION_JOB_BATCH,
    }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'bulk_notification_jobs' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
            { fieldFilter: { field: { fieldPath: 'processingAt' }, op: 'LESS_THAN', value: { timestampValue: staleCutoff.toISOString() } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'processingAt' }, direction: 'ASCENDING' }],
      limit: BULK_NOTIFICATION_JOB_BATCH,
    }),
  ]) as [FirestoreDoc[], FirestoreDoc[]];

  const candidates = new Map<string, FirestoreDoc>();
  for (const job of [...pendingResult, ...staleResult]) {
    if (job.__id) candidates.set(String(job.__id), job);
  }

  let recipientsProcessed = 0;
  let delivered = 0;
  let skipped = 0;
  let failed = 0;
  const jobs = Array.from(candidates.values()).slice(0, BULK_NOTIFICATION_JOB_BATCH);
  for (const job of jobs) {
    const result = await processOneBulkNotificationJob(supabase, job);
    recipientsProcessed += result.processed;
    delivered += result.delivered;
    skipped += result.skipped;
    failed += result.failed;
  }
  return {
    jobsScanned: jobs.length,
    recipientsProcessed,
    delivered,
    skipped,
    failed,
  };
}

/**
 * Reconcile expired ringing calls into the durable outbox.
 *
 * Call initiation normally writes its delayed call.expire event. This bounded
 * sweeper repairs the cross-store gap if that enqueue failed after the
 * authoritative Firestore call document was created. It never transitions a
 * call itself; the single call.expire outbox handler owns the CAS transition
 * and missed-call notification lifecycle.
 */
export async function reconcileExpiredCallsToOutbox(
  supabase: AnySupabaseClient,
  now = new Date(),
): Promise<{ scanned: number; enqueued: number }> {
  if (!getFirebaseAdminAvailability().configured) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_UNCONFIGURED: expired call reconciliation requires authoritative Firestore reads');
  }
  const statuses = ['initiated', 'ringing'];
  let scanned = 0;
  let enqueued = 0;

  for (const status of statuses) {
    const rows = await firestoreRunQuery('', {
      from: [{ collectionId: 'calls' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: status } } },
            { fieldFilter: { field: { fieldPath: 'expiresAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: now.toISOString() } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'expiresAt' }, direction: 'ASCENDING' }],
      limit: 200,
    }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];

    scanned += rows.length;
    for (const call of rows) {
      const callId = String(call.__id || call.id || '').trim();
      const expiresMs = timestampMs(call.expiresAt);
      if (!callId || expiresMs <= 0) continue;

      const expiresAtIso = new Date(expiresMs).toISOString();
      const { error } = await supabase.from('cross_backend_outbox').upsert(
        {
          event_id: `call_expire:${callId}:${expiresAtIso}`,
          aggregate_type: 'call',
          aggregate_id: callId,
          event_type: 'call.expire',
          payload: {
            callId,
            conversationId: String(call.conversationId || callId),
            callerId: String(call.callerId || ''),
            calleeIds: Array.isArray(call.calleeIds) ? call.calleeIds : [],
            callType: String(call.callType || 'voice'),
            callerName: String(call.callerName || 'A member'),
          },
          status: 'pending',
          next_retry_at: expiresAtIso,
        },
        { onConflict: 'event_id', ignoreDuplicates: true },
      );
      if (error) {
        throw new Error(`Expired call outbox reconciliation failed for ${callId}: ${error.message}`);
      }
      enqueued += 1;
    }
  }

  return { scanned, enqueued };
}











/** Supabase-only temp-bucket TTL sweep; Firebase Storage legacy objects are intentionally untouched. */
export async function purgeExpiredSupabaseTemp(supabase: AnySupabaseClient, now = new Date()): Promise<{
  scanned: number;
  deleted: number;
  failed: number;
  remainingLikely: boolean;
}> {
  const cutoffMs = now.getTime() - 24 * 60 * 60 * 1000;
  const cursorPath = 'system/supabase_temp_storage_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const savedPending = Array.isArray(cursorDoc?.pending) ? cursorDoc.pending as Array<Record<string, unknown>> : [];
  let pending: Array<{ prefix: string; offset: number }> = savedPending
    .map((item) => ({
      prefix: String(item.prefix || ''),
      offset: Math.max(0, Number(item.offset) || 0),
    }));
  if (pending.length === 0) pending = [{ prefix: '', offset: 0 }];

  let scanned = 0;
  let deleted = 0;
  const maxPages = 200;

  for (let page = 0; page < maxPages && pending.length > 0; page += 1) {
    const current = pending.shift()!;
    const { data, error } = await supabase.storage.from('temp').list(current.prefix, {
      limit: 1000,
      offset: current.offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) throw new Error(`Temp storage listing failed: ${error.message}`);
    const rows = Array.isArray(data) ? data : [];
    scanned += rows.length;
    const expiredPaths: string[] = [];

    for (const row of rows) {
      const name = String(row?.name || '').replace(/^\/+/, '');
      if (!name) continue;
      const path = name.includes('/') ? name : `${current.prefix}${name}`;
      if (row?.id == null) {
        pending.push({ prefix: path.endsWith('/') ? path : `${path}/`, offset: 0 });
        continue;
      }
      const timestamp = Date.parse(String(row.updated_at || row.created_at || ''));
      if (Number.isFinite(timestamp) && timestamp < cutoffMs) expiredPaths.push(path);
    }

    for (let offset = 0; offset < expiredPaths.length; offset += 100) {
      const batch = expiredPaths.slice(offset, offset + 100);
      // Never remove an object still referenced by an active/pending media
      // asset. The primary expired_media_cleanup job owns those lifecycle rows.
      const { data: trackedAssets, error: trackingError } = await supabase
        .from('media_assets')
        .select('object_key, status')
        .eq('bucket_id', 'temp')
        .in('object_key', batch);
      if (trackingError) throw new Error(`Temp asset reference check failed: ${trackingError.message}`);
      const tracked = new Map<string, string>((trackedAssets || []).map((asset): [string, string] => [String(asset.object_key), String(asset.status)]));
      const safeToDelete = batch.filter((path) => {
        const status = tracked.get(path);
        return status === undefined || status === 'deleted';
      });
      if (safeToDelete.length === 0) continue;
      const { error: deleteError } = await supabase.storage.from('temp').remove(safeToDelete);
      if (deleteError) throw new Error(`Temp storage delete failed: ${deleteError.message}`);
      deleted += safeToDelete.length;
    }

    if (rows.length >= 1000) {
      // If this page deleted files, the listing offsets shifted: re-read the
      // same offset. Otherwise move to the next page. A crash after delete but
      // before cursor persistence safely repeats idempotent removals.
      pending.push({
        prefix: current.prefix,
        offset: expiredPaths.length > 0 ? current.offset : current.offset + 1000,
      });
    }

    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    const values = { pending, updatedAt: now };
    const cursorWrite = latest
      ? updateWrite(cursorPath, values, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
      : {
          update: { name: fullFirestoreDocResourceName(cursorPath), fields: encodeFirestoreFields(values) },
          currentDocument: { exists: false },
        };
    await firestoreCommitWrites([cursorWrite]);
  }

  return {
    scanned,
    deleted,
    failed: 0,
    remainingLikely: pending.length > 0,
  };
}


/** Bridges legacy Firestore push_queue rows into the idempotent Supabase FCM queue. */
export async function bridgeLegacyFirestorePushQueue(
  supabase: AnySupabaseClient,
  now = new Date(),
): Promise<{
  scanned: number;
  bridged: number;
  retried: number;
  deadLettered: number;
  failed: number;
}> {
  const batchSize = 100;
  const staleCutoff = new Date(now.getTime() - 10 * 60 * 1000);
  const [pendingDue, pendingLegacy, processing] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'push_queue' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
            { fieldFilter: { field: { fieldPath: 'nextRetryAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: now.toISOString() } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'nextRetryAt' }, direction: 'ASCENDING' }],
      limit: batchSize,
    }, { useAdmin: true, requireAuth: true }) as Promise<FirestoreDoc[]>,
    firestoreRunQuery('', {
      from: [{ collectionId: 'push_queue' }],
      where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: batchSize,
    }, { useAdmin: true, requireAuth: true }) as Promise<FirestoreDoc[]>,
    firestoreRunQuery('', {
      from: [{ collectionId: 'push_queue' }],
      where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: batchSize,
    }, { useAdmin: true, requireAuth: true }) as Promise<FirestoreDoc[]>,
  ]);

  const tasks = new Map<string, FirestoreDoc>();
  for (const task of pendingDue) {
    if (typeof task.__path === 'string') tasks.set(task.__path, task);
  }
  for (const task of pendingLegacy) {
    const nextRetryMs = timestampMs(task.nextRetryAt);
    if ((!task.nextRetryAt || nextRetryMs <= now.getTime()) && typeof task.__path === 'string') {
      tasks.set(task.__path, task);
    }
  }
  for (const task of processing) {
    const processingMs = timestampMs(task.processingStartedAt);
    if ((processingMs === 0 || processingMs <= staleCutoff.getTime()) && typeof task.__path === 'string') {
      tasks.set(task.__path, task);
    }
  }

  const selected = [...tasks.values()].slice(0, batchSize);
  let bridged = 0;
  let retried = 0;
  let deadLettered = 0;
  let failed = 0;

  for (const task of selected) {
    const path = String(task.__path || '');
    if (!path || typeof task.__updateTime !== 'string') {
      failed += 1;
      continue;
    }
    if (task.deliveredAt) {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'completed',
        lockToken: null,
        lockedUntil: null,
        updatedAt: now,
      }, task.__updateTime)]);
      continue;
    }

    const userId = String(task.userId || '').trim();
    const payload = task.payload && typeof task.payload === 'object'
      ? task.payload as Record<string, unknown>
      : null;
    if (!userId || !payload) {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'dead_letter',
        lastError: 'invalid legacy push task metadata',
        lockToken: null,
        lockedUntil: null,
        updatedAt: now,
      }, task.__updateTime)]);
      deadLettered += 1;
      continue;
    }

    const claimToken = crypto.randomUUID();
    try {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'processing',
        lockToken: claimToken,
        lockedUntil: new Date(now.getTime() + 10 * 60 * 1000),
        processingStartedAt: now,
        attempts: Math.max(0, Number(task.retries || task.attempts) || 0) + 1,
        updatedAt: now,
      }, task.__updateTime)]);
    } catch (error) {
      if (isFirestoreConflictError(error)) continue;
      throw error;
    }

    const data = payload.data && typeof payload.data === 'object'
      ? payload.data as Record<string, unknown>
      : {};
    const type = String(payload.type || data.type || 'system');
    const notificationId = String(payload.notificationId || data.notificationId || path.split('/').pop());
    const safeData: Record<string, string> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== null && value !== undefined) safeData[key] = String(value);
    }
    const linkCandidate = String(payload.link || payload.actionUrl || data.actionUrl || data.url || '/notifications');
    const safeLink = linkCandidate.startsWith('/') && !linkCandidate.startsWith('//')
      ? linkCandidate.slice(0, 500)
      : '/notifications';
    const queueRow = {
      idempotency_key: `fcm:legacy:${String(path.split('/').pop())}`,
      recipient_uid: userId,
      notification_id: notificationId,
      event_type: type,
      channel: 'fcm',
      payload: {
        title: String(payload.title || 'Arvdoul').slice(0, 120),
        body: String(payload.body || payload.message || '').slice(0, 300),
        type,
        priority: payload.priority === 'high' ? 'high' : 'normal',
        collapseKey: typeof payload.collapseKey === 'string' ? payload.collapseKey : undefined,
        link: safeLink,
        senderId: String(payload.senderId || data.senderId || data.fromUserId || '') || null,
        data: safeData,
      },
      status: 'queued',
      next_retry_at: now.toISOString(),
    };

    const { error: queueError } = await supabase
      .from('notification_dispatch_queue')
      .upsert(queueRow, { onConflict: 'idempotency_key', ignoreDuplicates: true });
    if (queueError) {
      const current = await firestoreGetDoc(path, { useAdmin: true });
      if (current?.lockToken === claimToken && typeof current.__updateTime === 'string') {
        await firestoreCommitWrites([updateWrite(path, {
          status: 'pending',
          nextRetryAt: new Date(now.getTime() + 5 * 60 * 1000),
          lastError: queueError.message.slice(0, 300),
          lockToken: null,
          lockedUntil: null,
          updatedAt: now,
        }, current.__updateTime)]);
      }
      retried += 1;
      continue;
    }

    const { data: queueState, error: stateError } = await supabase
      .from('notification_dispatch_queue')
      .select('id, status')
      .eq('idempotency_key', queueRow.idempotency_key)
      .maybeSingle();
    if (stateError || !queueState) {
      const current = await firestoreGetDoc(path, { useAdmin: true });
      if (current?.lockToken === claimToken && typeof current.__updateTime === 'string') {
        await firestoreCommitWrites([updateWrite(path, {
          status: 'pending',
          nextRetryAt: new Date(now.getTime() + 5 * 60 * 1000),
          lastError: stateError?.message || 'Supabase push queue row could not be confirmed',
          lockToken: null,
          lockedUntil: null,
          updatedAt: now,
        }, current.__updateTime)]);
      }
      retried += 1;
      continue;
    }

    const isDead = queueState.status === 'dead_letter';
    const finalized = await finalizeMediaDeletionTask(path, claimToken, {
      status: isDead ? 'dead_letter' : 'completed',
      bridgedToSupabase: !isDead,
      dispatchQueueId: queueState.id,
      completedAt: now,
      lastError: isDead ? 'Supabase FCM dispatch is dead-lettered' : null,
      lockToken: null,
      lockedUntil: null,
      updatedAt: now,
    });
    if (!finalized) {
      failed += 1;
      continue;
    }
    if (isDead) deadLettered += 1;
    else bridged += 1;
  }

  return { scanned: selected.length, bridged, retried, deadLettered, failed };
}

const MEDIA_DELETION_QUEUE_BATCH = 5;
const MEDIA_DELETION_LEASE_MS = 10 * 60 * 1000;
const MEDIA_DELETION_MAX_ATTEMPTS = 20;
const MEDIA_OWNER_BUCKETS = [
  'avatars', 'posts', 'videos', 'thumbnails', 'sounds', 'comments', 'events',
  'stories', 'communities', 'group-photos', 'audio_exports', 'temp', 'users',
  'post-images', 'post-videos', 'vibes-media', 'sparks-media', 'audio-media',
  'verification-documents', 'moderation-evidence',
] as const;

async function removeSupabaseStoragePaths(
  supabase: AnySupabaseClient,
  bucket: string,
  paths: string[],
): Promise<number> {
  let removed = 0;
  for (let offset = 0; offset < paths.length; offset += 100) {
    const batch = paths.slice(offset, offset + 100);
    if (batch.length === 0) continue;
    const { error } = await supabase.storage.from(bucket).remove(batch);
    if (error) throw new Error(`Storage delete failed for ${bucket}: ${error.message}`);
    removed += batch.length;
  }
  return removed;
}

async function purgeSupabaseOwnerBucket(
  supabase: AnySupabaseClient,
  bucket: string,
  uid: string,
): Promise<number> {
  const pending: Array<{ prefix: string; offset: number }> = [{ prefix: `${uid}/`, offset: 0 }];
  const objects: string[] = [];
  for (let page = 0; page < 200 && pending.length > 0; page += 1) {
    const current = pending.shift()!;
    const { data, error } = await supabase.storage.from(bucket).list(current.prefix, {
      limit: 1000,
      offset: current.offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) throw new Error(`Storage listing failed for ${bucket}: ${error.message}`);
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows) {
      const name = String(row?.name || '').replace(/^\/+/, '');
      if (!name) continue;
      const path = name.includes('/') ? name : `${current.prefix}${name}`;
      if (row?.id == null) pending.push({ prefix: path.endsWith('/') ? path : `${path}/`, offset: 0 });
      else objects.push(path);
    }
    if (rows.length >= 1000) pending.push({ prefix: current.prefix, offset: current.offset + 1000 });
  }
  const removed = await removeSupabaseStoragePaths(supabase, bucket, objects);
  if (pending.length > 0) {
    throw new Error(`Storage purge page limit reached for ${bucket}; removed ${removed} objects and will retry remaining content`);
  }
  return removed;
}

async function finalizeMediaDeletionTask(
  path: string,
  claimToken: string,
  values: Record<string, unknown>,
): Promise<boolean> {
  const current = await firestoreGetDoc(path, { useAdmin: true });
  if (!current || current.lockToken !== claimToken || typeof current.__updateTime !== 'string') return false;
  await firestoreCommitWrites([updateWrite(path, values, current.__updateTime)]);
  return true;
}

/** Durable Supabase Storage account-deletion queue consumer with fenced Firestore leases. */
export async function drainMediaDeletionQueue(supabase: AnySupabaseClient, now = new Date()): Promise<{
  scanned: number;
  completed: number;
  retried: number;
  failed: number;
  deletedObjects: number;
}> {
  const pending = await firestoreRunQuery('', {
    from: [{ collectionId: 'media_deletion_queue' }],
    where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: MEDIA_DELETION_QUEUE_BATCH,
  }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  const processing = await firestoreRunQuery('', {
    from: [{ collectionId: 'media_deletion_queue' }],
    where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: 25,
  }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  const stale = processing.filter((row) => {
    const lockedUntilMs = timestampMs(row.lockedUntil);
    return lockedUntilMs === 0 || lockedUntilMs <= now.getTime();
  });
  const unique = new Map<string, FirestoreDoc>();
  [...pending, ...stale].forEach((row) => {
    if (typeof row.__path === 'string') unique.set(row.__path, row);
  });
  const tasks = [...unique.values()].slice(0, MEDIA_DELETION_QUEUE_BATCH);
  let completed = 0;
  let retried = 0;
  let failed = 0;
  let deletedObjects = 0;

  for (const task of tasks) {
    const path = String(task.__path || '');
    if (!path || typeof task.__updateTime !== 'string') {
      failed += 1;
      continue;
    }
    const uid = String(task.userId || '').trim();
    if (!uid) {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'failed',
        lastError: 'missing uid',
        lockToken: null,
        lockedUntil: null,
        updatedAt: now,
      }, task.__updateTime)]);
      failed += 1;
      continue;
    }

    const claimToken = crypto.randomUUID();
    const attempts = Math.max(0, Number(task.attempts) || 0) + 1;
    try {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'processing',
        lockToken: claimToken,
        lockedUntil: new Date(now.getTime() + MEDIA_DELETION_LEASE_MS),
        attempts,
        updatedAt: now,
      }, task.__updateTime)]);
    } catch (error) {
      if (isFirestoreConflictError(error)) continue;
      throw error;
    }

    let taskDeleted = 0;
    const failures: string[] = [];
    const byBucket = new Map<string, string[]>();
    const explicitPaths = Array.isArray(task.paths) ? task.paths as Array<Record<string, unknown>> : [];
    for (const ref of explicitPaths) {
      const bucket = String(ref?.bucket || '').trim();
      const key = String(ref?.key || '').trim();
      if (!bucket || !key) continue;
      const bucketPaths = byBucket.get(bucket) || [];
      bucketPaths.push(key);
      byBucket.set(bucket, bucketPaths);
    }

    for (const [bucket, keys] of byBucket.entries()) {
      try {
        taskDeleted += await removeSupabaseStoragePaths(supabase, bucket, keys);
      } catch {
        failures.push(bucket);
      }
    }

    const namespaces = Array.isArray(task.namespaces) && task.namespaces.length > 0
      ? task.namespaces.map((value) => String(value)).filter(Boolean)
      : [...MEDIA_OWNER_BUCKETS];
    for (const bucket of namespaces) {
      try {
        taskDeleted += await purgeSupabaseOwnerBucket(supabase, bucket, uid);
      } catch {
        failures.push(bucket);
      }
    }

    deletedObjects += taskDeleted;
    const terminal = failures.length > 0 && attempts >= MEDIA_DELETION_MAX_ATTEMPTS;
    const values: Record<string, unknown> = {
      status: failures.length === 0 ? 'completed' : terminal ? 'failed' : 'pending',
      deletedObjects: Number(task.deletedObjects || 0) + taskDeleted,
      failedNamespaces: failures,
      lastError: failures.length ? `failed: ${failures.join(',')}` : null,
      lockToken: null,
      lockedUntil: null,
      updatedAt: new Date(),
      ...(failures.length === 0 ? { completedAt: new Date() } : {}),
    };
    const finalized = await finalizeMediaDeletionTask(path, claimToken, values);
    if (!finalized) {
      failed += 1;
      continue;
    }
    if (failures.length === 0) completed += 1;
    else if (terminal) failed += 1;
    else retried += 1;
  }

  return { scanned: tasks.length, completed, retried, failed, deletedObjects };
}

/** Deletes expired flat rate-limit parents and their bounded shard subcollections. */
export async function cleanupExpiredRateLimitDocuments(now = new Date()): Promise<{
  parentsDeleted: number;
  shardsDeleted: number;
  failed: number;
  remainingLikely: boolean;
}> {
  const pageSize = 15;
  const maxPages = 10;
  let parentsDeleted = 0;
  let shardsDeleted = 0;
  let failed = 0;
  let remainingLikely = false;

  for (const fieldPath of ['expireAt', 'expiresAt']) {
    for (let page = 0; page < maxPages; page += 1) {
      const query: Record<string, unknown> = {
        from: [{ collectionId: 'rate_limits' }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'LESS_THAN',
            value: { timestampValue: now.toISOString() },
          },
        },
        limit: pageSize,
      };
      const parents = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
      if (parents.length === 0) break;
      let pageFailed = false;
      for (const parent of parents) {
        const parentPath = String(parent.__path || '');
        if (!parentPath) {
          failed += 1;
          pageFailed = true;
          continue;
        }
        try {
          let parentShardsDeleted = 0;
          let childPagesRemaining = false;
          for (let childPage = 0; childPage < 10; childPage += 1) {
            const shards = await firestoreRunQuery(parentPath, {
              from: [{ collectionId: 'shards' }],
              orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
              limit: 25,
            }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
            if (shards.length === 0) break;
            const shardDeletes = shards
              .filter((shard) => typeof shard.__path === 'string')
              .map((shard) => ({
                delete: fullFirestoreDocResourceName(String(shard.__path)),
                ...(typeof shard.__updateTime === 'string'
                  ? { currentDocument: { updateTime: shard.__updateTime } }
                  : {}),
              }));
            await firestoreCommitWrites(shardDeletes);
            parentShardsDeleted += shardDeletes.length;
            if (shards.length < 25) break;
            if (childPage === 9) childPagesRemaining = true;
          }
          if (childPagesRemaining) {
            failed += 1;
            pageFailed = true;
            continue;
          }
          await firestoreCommitWrites([{
            delete: fullFirestoreDocResourceName(parentPath),
            ...(typeof parent.__updateTime === 'string'
              ? { currentDocument: { updateTime: parent.__updateTime } }
              : {}),
          }]);
          parentsDeleted += 1;
          shardsDeleted += parentShardsDeleted;
        } catch (error) {
          if (isFirestoreConflictError(error)) {
            failed += 1;
            pageFailed = true;
          } else {
            throw error;
          }
        }
      }
      if (pageFailed) {
        remainingLikely = true;
        break;
      }
      if (parents.length < pageSize) break;
      if (page === maxPages - 1) remainingLikely = true;
    }
    if (remainingLikely) break;
  }

  return { parentsDeleted, shardsDeleted, failed, remainingLikely };
}

/** Bounded TTL cleanup for the three AI quota/usage collections. */
export async function cleanupExpiredAiUsage(now = new Date()): Promise<{
  scanned: number;
  deleted: number;
  failed: number;
  remainingLikely: boolean;
}> {
  const collections = ['ai_rate_limits', 'ai_usage_daily', 'ai_usage_logs'];
  const pageSize = 400;
  const maxPagesPerCollection = 10;
  let scanned = 0;
  let deleted = 0;
  let failed = 0;
  let remainingLikely = false;

  for (const collectionId of collections) {
    for (let page = 0; page < maxPagesPerCollection; page += 1) {
      const rows = await firestoreRunQuery('', {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'expireAt' },
            op: 'LESS_THAN',
            value: { timestampValue: now.toISOString() },
          },
        },
        orderBy: [
          { field: { fieldPath: 'expireAt' }, direction: 'ASCENDING' },
          { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
        ],
        limit: pageSize,
      }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
      if (rows.length === 0) break;
      scanned += rows.length;
      const writes = rows
        .filter((row) => typeof row.__path === 'string')
        .map((row) => ({
          delete: fullFirestoreDocResourceName(String(row.__path)),
          ...(typeof row.__updateTime === 'string'
            ? { currentDocument: { updateTime: row.__updateTime } }
            : {}),
        }));
      try {
        for (let offset = 0; offset < writes.length; offset += 400) {
          await firestoreCommitWrites(writes.slice(offset, offset + 400));
          deleted += writes.slice(offset, offset + 400).length;
        }
      } catch (error) {
        if (isFirestoreConflictError(error)) {
          failed += 1;
          remainingLikely = true;
          break;
        }
        throw error;
      }
      if (rows.length < pageSize) break;
      if (page === maxPagesPerCollection - 1) remainingLikely = true;
    }
    if (remainingLikely) break;
  }

  return { scanned, deleted, failed, remainingLikely };
}



/** Deletes terminal calls older than one day only after bounded signal cleanup. */
export async function cleanupOldCalls(now = new Date()): Promise<{
  scanned: number;
  deletedCalls: number;
  deletedSignals: number;
  failed: number;
  remainingLikely: boolean;
}> {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const terminalStatuses = ['ended', 'terminated', 'completed', 'failed', 'rejected', 'missed', 'cancelled', 'timed_out'];
  const callPageSize = 25;
  const maxCallPages = 10;
  const signalPageSize = 500;
  const maxSignalPagesPerCall = 10;
  let scanned = 0;
  let deletedCalls = 0;
  let deletedSignals = 0;
  let failed = 0;
  let remainingLikely = false;

  for (let page = 0; page < maxCallPages; page += 1) {
    const calls = await firestoreRunQuery('', {
      from: [{ collectionId: 'calls' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: 'status' },
                op: 'IN',
                value: { arrayValue: { values: terminalStatuses.map((status) => ({ stringValue: status })) } },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath: 'createdAt' },
                op: 'LESS_THAN',
                value: { timestampValue: cutoff.toISOString() },
              },
            },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
      limit: callPageSize,
    }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
    if (calls.length === 0) break;
    scanned += calls.length;

    for (const call of calls) {
      const callPath = String(call.__path || '');
      if (!callPath || typeof call.__updateTime !== 'string') {
        failed += 1;
        remainingLikely = true;
        break;
      }
      let callSignalsDeleted = 0;
      let signalCleanupComplete = false;
      for (let signalPage = 0; signalPage < maxSignalPagesPerCall; signalPage += 1) {
        const signals = await firestoreRunQuery(callPath, {
          from: [{ collectionId: 'signals' }],
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          limit: signalPageSize,
        }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
        if (signals.length === 0) {
          signalCleanupComplete = true;
          break;
        }
        const deletes = signals
          .filter((signal) => typeof signal.__path === 'string')
          .map((signal) => ({
            delete: fullFirestoreDocResourceName(String(signal.__path)),
            ...(typeof signal.__updateTime === 'string'
              ? { currentDocument: { updateTime: signal.__updateTime } }
              : {}),
          }));
        try {
          for (let offset = 0; offset < deletes.length; offset += 400) {
            await firestoreCommitWrites(deletes.slice(offset, offset + 400));
            callSignalsDeleted += deletes.slice(offset, offset + 400).length;
          }
        } catch (error) {
          if (isFirestoreConflictError(error)) {
            failed += 1;
            remainingLikely = true;
            break;
          }
          throw error;
        }
        if (signals.length < signalPageSize) {
          signalCleanupComplete = true;
          break;
        }
      }
      deletedSignals += callSignalsDeleted;
      if (!signalCleanupComplete) {
        failed += 1;
        remainingLikely = true;
        break;
      }
      try {
        await firestoreCommitWrites([{
          delete: fullFirestoreDocResourceName(callPath),
          currentDocument: { updateTime: call.__updateTime },
        }]);
        deletedCalls += 1;
      } catch (error) {
        if (isFirestoreConflictError(error)) {
          failed += 1;
          remainingLikely = true;
          break;
        }
        throw error;
      }
    }

    if (remainingLikely || calls.length < callPageSize) break;
    if (page === maxCallPages - 1) remainingLikely = true;
  }

  return { scanned, deletedCalls, deletedSignals, failed, remainingLikely };
}

const STORY_STATS_BATCH = 200;
const STORY_SHARD_LIMIT = 20;

async function readStoryViewCount(storyPath: string, collectionId: 'views' | 'viewers'): Promise<number | undefined> {
  try {
    const result = await firestoreRunAggregationQuery(storyPath, {
      structuredQuery: { from: [{ collectionId }] },
      aggregations: [{ count: {}, alias: 'count' }],
    }, { useAdmin: true });
    const count = result.count == null ? 0 : Number(result.count);
    return Number.isFinite(count) && count >= 0 ? count : undefined;
  } catch {
    return undefined;
  }
}

/** Reconciles Vibe story views and interaction analytics into the story stats map. */
export async function aggregateStoryStats(now = new Date()): Promise<{
  processed: number;
  aggregated: number;
  failed: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/story_stats_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastStoryId = typeof cursorDoc?.lastStoryId === 'string' ? cursorDoc.lastStoryId : null;
  const lastExpiresAt = typeof cursorDoc?.lastExpiresAt === 'string' ? cursorDoc.lastExpiresAt : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'stories' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'expiresAt' }, op: 'GREATER_THAN', value: { timestampValue: now.toISOString() } } },
          { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
        ],
      },
    },
    orderBy: [
      { field: { fieldPath: 'expiresAt' }, direction: 'ASCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
    ],
    limit: STORY_STATS_BATCH,
  };
  if (lastStoryId && lastExpiresAt) {
    query.startAt = {
      values: [
        { timestampValue: lastExpiresAt },
        { referenceValue: fullFirestoreDocResourceName(`stories/${lastStoryId}`) },
      ],
      before: false,
    };
  }

  const stories = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (stories.length === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    if (latest?.lastStoryId) {
      await firestoreCommitWrites([updateWrite(cursorPath, { lastStoryId: null, lastExpiresAt: null, updatedAt: now },
        typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)]);
    }
    return { processed: 0, aggregated: 0, failed: 0, nextCursor: null };
  }

  const outcomes = await mapWithConcurrency(stories, 8, async (story) => {
    const storyId = String(story.__id || '').trim();
    const storyPath = String(story.__path || (storyId ? `stories/${storyId}` : ''));
    if (!storyId || !storyPath) return { aggregated: false, failed: true };
    try {
      const [viewShards, viewsCount, viewersCount, analyticsShards] = await Promise.all([
        firestoreRunQuery(storyPath, {
          from: [{ collectionId: 'view_shards' }],
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          limit: STORY_SHARD_LIMIT,
        }, { useAdmin: true, requireAuth: true }) as Promise<FirestoreDoc[]>,
        readStoryViewCount(storyPath, 'views'),
        readStoryViewCount(storyPath, 'viewers'),
        firestoreRunQuery(storyPath, {
          from: [{ collectionId: 'analytics_shards' }],
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          limit: STORY_SHARD_LIMIT,
        }, { useAdmin: true, requireAuth: true }) as Promise<FirestoreDoc[]>,
      ]);

      let totalViews = 0;
      for (const shard of viewShards) {
        const count = Number(shard.count || 0);
        if (!Number.isFinite(count) || count < 0) throw new Error('Invalid story view shard count');
        totalViews += count;
      }
      let completions = 0;
      let forwardTaps = 0;
      let backTaps = 0;
      let replies = 0;
      let comments = 0;
      for (const shard of analyticsShards) {
        completions += Math.max(0, Number(shard.completions) || 0);
        forwardTaps += Math.max(0, Number(shard.forwardTaps) || 0);
        backTaps += Math.max(0, Number(shard.backTaps) || 0);
        replies += Math.max(0, Number(shard.replies) || 0);
        comments += Math.max(0, Number(shard.comments) || 0);
      }

      const existingStats = story.stats && typeof story.stats === 'object'
        ? story.stats as Record<string, unknown>
        : {};
      const authoritativeViews = [viewsCount, viewersCount]
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      const finalViews = Math.max(
        totalViews,
        Number(existingStats.views) || 0,
        ...authoritativeViews,
      );
      const finalCompletions = Math.max(completions, Number(existingStats.completions) || 0);
      const finalForwardTaps = Math.max(forwardTaps, Number(existingStats.forwardTaps) || 0);
      const finalBackTaps = Math.max(backTaps, Number(existingStats.backTaps) || 0);
      const finalReplies = Math.max(replies, Number(existingStats.replies) || 0);
      const finalComments = Math.max(comments, Number(existingStats.comments) || 0);
      const reactions = existingStats.reactionBreakdown && typeof existingStats.reactionBreakdown === 'object'
        ? { ...existingStats.reactionBreakdown as Record<string, unknown> }
        : existingStats.reactions && typeof existingStats.reactions === 'object'
          ? { ...existingStats.reactions as Record<string, unknown> }
          : {};

      const stats = {
        ...existingStats,
        views: finalViews,
        reactions,
        completions: finalCompletions,
        forwardTaps: finalForwardTaps,
        backTaps: finalBackTaps,
        replies: finalReplies,
        comments: finalComments,
        completionRate: finalViews > 0 ? Math.min(1, finalCompletions / finalViews) : 0,
      };
      await firestoreCommitWrites([updateWrite(storyPath, { stats, updatedAt: now },
        typeof story.__updateTime === 'string' ? story.__updateTime : undefined)]);
      return { aggregated: true, failed: false };
    } catch {
      return { aggregated: false, failed: true };
    }
  });

  const failed = outcomes.filter((outcome) => outcome.failed).length;
  const aggregated = outcomes.filter((outcome) => outcome.aggregated).length;
  const tail = stories[stories.length - 1];
  const tailId = String(tail.__id || '');
  const tailExpiresAt = typeof tail.expiresAt === 'string'
    ? tail.expiresAt
    : timestampMs(tail.expiresAt) > 0 ? new Date(timestampMs(tail.expiresAt)).toISOString() : null;
  const nextCursor = failed > 0 || stories.length < STORY_STATS_BATCH ? null : tailId;
  if (failed === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    const values = {
      lastStoryId: nextCursor,
      lastExpiresAt: nextCursor ? tailExpiresAt : null,
      updatedAt: now,
      totalProcessed: aggregated,
    };
    const write = latest
      ? updateWrite(cursorPath, values, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
      : {
          update: { name: fullFirestoreDocResourceName(cursorPath), fields: encodeFirestoreFields(values) },
          currentDocument: { exists: false },
        };
    await firestoreCommitWrites([write]);
  }

  return { processed: stories.length, aggregated, failed, nextCursor: failed > 0 ? lastStoryId : nextCursor };
}

/** Recovers stories left in moderation processing for more than ten minutes. */
export async function recoverStuckStoryModerations(now = new Date()): Promise<{
  scanned: number;
  recovered: number;
  failed: number;
}> {
  const cutoff = new Date(now.getTime() - 10 * 60 * 1000);
  const stories = await firestoreRunQuery('', {
    from: [{ collectionId: 'stories' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'moderationStatus' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
          { fieldFilter: { field: { fieldPath: 'moderationStartedAt' }, op: 'LESS_THAN', value: { timestampValue: cutoff.toISOString() } } },
        ],
      },
    },
    limit: 100,
  }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];

  const outcomes = await mapWithConcurrency(stories, 8, async (story) => {
    if (typeof story.__path !== 'string') return false;
    try {
      await firestoreCommitWrites([updateWrite(String(story.__path), {
        moderationStatus: 'pending',
        moderationNotes: 'Automatically recovered from stuck moderation',
        updatedAt: now,
      }, typeof story.__updateTime === 'string' ? story.__updateTime : undefined)]);
      return true;
    } catch (error) {
      if (isFirestoreConflictError(error)) return false;
      throw error;
    }
  });
  const recovered = outcomes.filter(Boolean).length;
  const failed = outcomes.length - recovered;
  return { scanned: stories.length, recovered, failed };
}

const FEED_SCORE_BATCH = 1000;

function deterministicFeedRandom(postId: string, seed: string): number {
  let hash = 0;
  const value = `${postId}_${seed}`;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash) + value.charCodeAt(index);
    hash |= 0;
  }
  return (Math.abs(hash) % 1000) / 1000;
}

/** Updates trending and personalization scores in one stable, name-cursor pass. */
export async function updateFeedRankingScores(now = new Date()): Promise<{
  processed: number;
  updated: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/feed_score_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastPath = typeof cursorDoc?.lastPath === 'string' ? cursorDoc.lastPath : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'posts' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
          { fieldFilter: { field: { fieldPath: 'visibility' }, op: 'EQUAL', value: { stringValue: 'public' } } },
          { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: FEED_SCORE_BATCH,
  };
  if (lastPath) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(lastPath) }],
      before: false,
    };
  }

  const posts = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (posts.length === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    if (latest?.lastPath) {
      await firestoreCommitWrites([updateWrite(cursorPath, { lastPath: null, updatedAt: now },
        typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)]);
    }
    return { processed: 0, updated: 0, nextCursor: null };
  }

  const writes: Array<Record<string, unknown>> = [];
  for (const post of posts) {
    const postId = String(post.__id || '').trim();
    const path = String(post.__path || (postId ? `posts/${postId}` : ''));
    if (!postId || !path) continue;
    const stats = post.stats && typeof post.stats === 'object'
      ? post.stats as Record<string, unknown>
      : {};
    const likes = Math.max(0, Number(stats.likes) || 0);
    const comments = Math.max(0, Number(stats.comments) || 0);
    const shares = Math.max(0, Number(stats.shares) || 0);
    const saves = Math.max(0, Number(stats.saves) || 0);
    const gifts = Math.max(0, Number(stats.gifts) || 0);
    const views = Math.max(0, Number(stats.views) || 0);
    const engagement = likes + comments * 2 + shares * 3 + saves * 3 + gifts * 4 + views * 0.1;
    const createdAtMs = timestampMs(post.createdAt) || now.getTime();
    const ageHours = Math.max(0, (now.getTime() - createdAtMs) / 3600000);
    const velocityBoost = ageHours < 6 && engagement >= 5 ? 1.25 : 1;
    const basePersonalization = engagement * velocityBoost * Math.exp(-ageHours / 48);
    const baseTrending = engagement * velocityBoost * Math.exp(-ageHours / 6);
    const personalizationScore = Number((basePersonalization * (0.98 + deterministicFeedRandom(postId, 'pers') * 0.04)).toFixed(6));
    const trendingScore = Number((baseTrending * (0.98 + deterministicFeedRandom(postId, 'trend') * 0.04)).toFixed(6));
    writes.push(updateWrite(path, {
      trendingScore,
      personalizationScore,
      scoreUpdatedAt: now,
    }));
  }

  for (let offset = 0; offset < writes.length; offset += 400) {
    await firestoreCommitWrites(writes.slice(offset, offset + 400));
  }

  const tailPath = String(posts[posts.length - 1].__path || '');
  const nextCursor = posts.length < FEED_SCORE_BATCH ? null : tailPath || null;
  const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const values = { lastPath: nextCursor, updatedAt: now };
  const cursorWrite = latest
    ? updateWrite(cursorPath, values, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
    : {
        update: { name: fullFirestoreDocResourceName(cursorPath), fields: encodeFirestoreFields(values) },
        currentDocument: { exists: false },
      };
  await firestoreCommitWrites([cursorWrite]);
  return { processed: posts.length, updated: writes.length, nextCursor };
}

const VIDEO_METRICS_BATCH = 200;
const VIDEO_RANKING_BATCH = 200;
const SHARE_EVENT_RETENTION_PAGE = 400;
const SHARE_EVENT_RETENTION_MAX_PAGES = 10;

async function readVideoShardSum(videoId: string, collectionId: 'view_shards' | 'like_shards'): Promise<number | undefined> {
  try {
    const result = await firestoreRunAggregationQuery(`videos/${videoId}`, {
      structuredQuery: { from: [{ collectionId }] },
      aggregations: [{ sum: { field: { fieldPath: 'count' } }, alias: 'total' }],
    }, { useAdmin: true });
    const total = result.total == null ? 0 : Number(result.total);
    return Number.isFinite(total) && total >= 0 ? total : undefined;
  } catch {
    return undefined;
  }
}

async function readVideoCommentCount(videoId: string): Promise<number | undefined> {
  try {
    const result = await firestoreRunAggregationQuery('', {
      structuredQuery: {
        from: [{ collectionId: 'comments' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'postId' }, op: 'EQUAL', value: { stringValue: videoId } } },
              { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
            ],
          },
        },
      },
      aggregations: [{ count: {}, alias: 'count' }],
    }, { useAdmin: true });
    const count = result.count == null ? 0 : Number(result.count);
    return Number.isFinite(count) && count >= 0 ? count : undefined;
  } catch {
    return undefined;
  }
}

/** Mirrors video views/likes/comments while preserving monotonic historical views/likes. */
export async function aggregateVideoMetrics(now = new Date()): Promise<{
  processed: number;
  mirrored: number;
  failed: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/video_metrics_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'videos' }],
    where: { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: VIDEO_METRICS_BATCH,
  };
  if (lastId) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`videos/${lastId}`) }],
      before: false,
    };
  }

  const videos = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (videos.length === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    if (latest?.lastId) {
      await firestoreCommitWrites([updateWrite(cursorPath, { lastId: null, updatedAt: now },
        typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)]);
    }
    return { processed: 0, mirrored: 0, failed: 0, nextCursor: null };
  }

  const outcomes = await mapWithConcurrency(videos, 8, async (video) => {
    const videoId = String(video.__id || '').trim();
    const path = String(video.__path || (videoId ? `videos/${videoId}` : ''));
    if (!videoId || !path) return { mirrored: false, failed: true };
    try {
      const [viewShards, likeShards, comments] = await Promise.all([
        readVideoShardSum(videoId, 'view_shards'),
        readVideoShardSum(videoId, 'like_shards'),
        readVideoCommentCount(videoId),
      ]);
      const probeFailed = viewShards === undefined || likeShards === undefined || comments === undefined;
      const stats = video.stats && typeof video.stats === 'object'
        ? video.stats as Record<string, unknown>
        : {};
      const storedViews = Math.max(0, Number(stats.views) || 0);
      const storedLikes = Math.max(0, Number(stats.likes) || 0);
      const patch: Record<string, number> = {};
      if (viewShards !== undefined) {
        const resolved = Math.max(storedViews, viewShards);
        if (resolved !== storedViews) patch.views = resolved;
      }
      if (likeShards !== undefined) {
        // Likes can be removed; unlike views the shard sum is the exact
        // current value and a max() would keep a stale higher total forever.
        if (likeShards !== storedLikes) patch.likes = likeShards;
      }
      if (comments !== undefined && Number(stats.comments || 0) !== comments) {
        patch.comments = comments;
      }

      if (Object.keys(patch).length === 0) return { mirrored: false, failed: probeFailed };
      const fields = encodeFirestoreFields({ stats: patch, updatedAt: now });
      const fieldPaths = [...Object.keys(patch).map((field) => `stats.${field}`), 'updatedAt'];
      await firestoreCommitWrites([{
        update: { name: fullFirestoreDocResourceName(path), fields },
        updateMask: { fieldPaths },
        currentDocument: typeof video.__updateTime === 'string'
          ? { updateTime: video.__updateTime }
          : { exists: true },
      }]);
      return { mirrored: true, failed: probeFailed };
    } catch {
      return { mirrored: false, failed: true };
    }
  });

  const failed = outcomes.filter((outcome) => outcome.failed).length;
  const mirrored = outcomes.filter((outcome) => outcome.mirrored).length;
  const tailId = String(videos[videos.length - 1].__id || '');
  const nextCursor = videos.length < VIDEO_METRICS_BATCH ? null : tailId;
  const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const values = { lastId: nextCursor, updatedAt: now };
  const cursorWrite = latest
    ? updateWrite(cursorPath, values, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
    : {
        update: { name: fullFirestoreDocResourceName(cursorPath), fields: encodeFirestoreFields(values) },
        currentDocument: { exists: false },
      };
  await firestoreCommitWrites([cursorWrite]);
  return { processed: videos.length, mirrored, failed, nextCursor };
}

/** Mirrors the legacy engagement ranking formula onto videos and canonical posts. */
export async function updateVideoRankingScores(now = new Date()): Promise<{
  processed: number;
  updated: number;
  failed: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/video_ranking_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'videos' }],
    where: { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: VIDEO_RANKING_BATCH,
  };
  if (lastId) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`videos/${lastId}`) }],
      before: false,
    };
  }
  const videos = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (videos.length === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    if (latest?.lastId) {
      await firestoreCommitWrites([updateWrite(cursorPath, { lastId: null, updatedAt: now },
        typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)]);
    }
    return { processed: 0, updated: 0, failed: 0, nextCursor: null };
  }

  const outcomes = await mapWithConcurrency(videos, 8, async (video) => {
    const videoId = String(video.__id || '').trim();
    const path = String(video.__path || (videoId ? `videos/${videoId}` : ''));
    if (!videoId || !path) return { updated: false, failed: true };
    if (video.status !== 'ready') return { updated: false, failed: false };
    try {
      const stats = video.stats && typeof video.stats === 'object'
        ? video.stats as Record<string, unknown>
        : {};
      const views = Math.max(0, Number(stats.views) || 0);
      const likes = Math.max(0, Number(stats.likes) || 0);
      const comments = Math.max(0, Number(stats.comments) || 0);
      const shares = Math.max(0, Number(stats.shares) || 0);
      const totalWatchTime = Math.max(0, Number(stats.totalWatchTime) || 0);
      const viewerCount = Math.max(1, Number(stats.viewerCount) || 1);
      const averageWatch = totalWatchTime / viewerCount;
      const duration = Math.max(1, Number(video.duration) || 1);
      const watchRatio = averageWatch / duration;
      let score = views * 0.2 + likes + comments * 2 + shares * 3 + watchRatio * 5;
      if (views > 1000 && (likes + comments + shares) / views > 0.1) score *= 1.5;
      const createdAtMs = timestampMs(video.createdAt) || now.getTime();
      const ageHours = Math.max(0, (now.getTime() - createdAtMs) / 3600000);
      score *= Math.exp(-ageHours / 48);

      await firestoreCommitWrites([updateWrite(path, { rankingScore: score, updatedAt: now },
        typeof video.__updateTime === 'string' ? video.__updateTime : undefined)]);
      const canonicalPostId = String(video.canonicalPostId || '').trim();
      if (canonicalPostId) {
        const canonical = await firestoreGetDoc(`posts/${canonicalPostId}`, { useAdmin: true });
        if (canonical) {
          await firestoreCommitWrites([updateWrite(`posts/${canonicalPostId}`, {
            rankingScore: score,
            updatedAt: now,
          }, typeof canonical.__updateTime === 'string' ? canonical.__updateTime : undefined)]);
        }
      }
      return { updated: true, failed: false };
    } catch {
      return { updated: false, failed: true };
    }
  });

  const failed = outcomes.filter((outcome) => outcome.failed).length;
  const updated = outcomes.filter((outcome) => outcome.updated).length;
  const tailId = String(videos[videos.length - 1].__id || '');
  const nextCursor = videos.length < VIDEO_RANKING_BATCH ? null : tailId;
  const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const values = { lastId: nextCursor, updatedAt: now };
  const cursorWrite = latest
    ? updateWrite(cursorPath, values, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
    : {
        update: { name: fullFirestoreDocResourceName(cursorPath), fields: encodeFirestoreFields(values) },
        currentDocument: { exists: false },
      };
  await firestoreCommitWrites([cursorWrite]);
  return { processed: videos.length, updated, failed, nextCursor };
}

/** Bounded retention for the legacy video share-event collection. */
export async function cleanupOldShareEvents(now = new Date()): Promise<{
  scanned: number;
  deleted: number;
  failed: number;
  remainingLikely: boolean;
}> {
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  let scanned = 0;
  let deleted = 0;
  let failed = 0;
  let remainingLikely = false;
  for (let page = 0; page < SHARE_EVENT_RETENTION_MAX_PAGES; page += 1) {
    const rows = await firestoreRunQuery('', {
      from: [{ collectionId: 'share_events' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'createdAt' },
          op: 'LESS_THAN_OR_EQUAL',
          value: { timestampValue: cutoff.toISOString() },
        },
      },
      orderBy: [
        { field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: SHARE_EVENT_RETENTION_PAGE,
    }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
    if (rows.length === 0) break;
    scanned += rows.length;
    const writes = rows
      .filter((row) => typeof row.__path === 'string')
      .map((row) => ({
        delete: fullFirestoreDocResourceName(String(row.__path)),
        ...(typeof row.__updateTime === 'string'
          ? { currentDocument: { updateTime: row.__updateTime } }
          : {}),
      }));
    try {
      for (let offset = 0; offset < writes.length; offset += 400) {
        await firestoreCommitWrites(writes.slice(offset, offset + 400));
        deleted += writes.slice(offset, offset + 400).length;
      }
    } catch (error) {
      if (isFirestoreConflictError(error)) {
        failed += 1;
        remainingLikely = true;
        break;
      }
      throw error;
    }
    if (rows.length < SHARE_EVENT_RETENTION_PAGE) break;
    if (page === SHARE_EVENT_RETENTION_MAX_PAGES - 1) remainingLikely = true;
  }
  return { scanned, deleted, failed, remainingLikely };
}

/** Bounded retention for client-personalisation user_events (90 days). */
export async function cleanupOldUserEvents(now = new Date()): Promise<{
  scanned: number;
  deleted: number;
  failed: number;
  remainingLikely: boolean;
}> {
  const cutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  let scanned = 0;
  let deleted = 0;
  let failed = 0;
  let remainingLikely = false;
  for (let page = 0; page < 5; page += 1) {
    const rows = await firestoreRunQuery('', {
      from: [{ collectionId: 'user_events' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'timestamp' },
          op: 'LESS_THAN_OR_EQUAL',
          value: { timestampValue: cutoff.toISOString() },
        },
      },
      orderBy: [
        { field: { fieldPath: 'timestamp' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: 400,
    }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
    if (rows.length === 0) break;
    scanned += rows.length;
    const writes = rows
      .filter((row) => typeof row.__path === 'string')
      .map((row) => ({
        delete: fullFirestoreDocResourceName(String(row.__path)),
        ...(typeof row.__updateTime === 'string'
          ? { currentDocument: { updateTime: row.__updateTime } }
          : {}),
      }));
    try {
      for (let offset = 0; offset < writes.length; offset += 400) {
        await firestoreCommitWrites(writes.slice(offset, offset + 400));
        deleted += writes.slice(offset, offset + 400).length;
      }
    } catch (error) {
      if (isFirestoreConflictError(error)) {
        failed += 1;
        remainingLikely = true;
        break;
      }
      throw error;
    }
    if (rows.length < 400) break;
    if (page === 4) remainingLikely = true;
  }
  return { scanned, deleted, failed, remainingLikely };
}

const POST_COUNTER_BATCH = 200;
const POST_COUNTER_CONCURRENCY = 8;
const POST_COUNTER_SHARDS = 10;
const POST_COUNTER_FIELDS = ['likes', 'comments', 'shares', 'saves', 'views'] as const;

function postCounterShardPath(postId: string, field: string, shard: number): string {
  return `counter_shards/${counterShardHash(`posts/${postId}`)}__${field}__${shard}`;
}

async function readAuthoritativePostCounter(
  postId: string,
  field: typeof POST_COUNTER_FIELDS[number],
): Promise<number | undefined> {
  try {
    let parentPath = '';
    let collectionId = '';
    let filters: Record<string, unknown> | undefined;
    let aggregation: Record<string, unknown> = { count: {}, alias: 'count' };

    if (field === 'likes' || field === 'saves') {
      parentPath = `posts/${postId}`;
      collectionId = field;
    } else if (field === 'comments') {
      collectionId = 'comments';
      filters = {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'postId' }, op: 'EQUAL', value: { stringValue: postId } } },
            { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
          ],
        },
      };
    } else if (field === 'shares') {
      collectionId = 'shares';
      filters = {
        fieldFilter: { field: { fieldPath: 'postId' }, op: 'EQUAL', value: { stringValue: postId } },
      };
    } else {
      parentPath = `posts/${postId}`;
      collectionId = 'daily_stats';
      aggregation = { sum: { field: { fieldPath: 'views' } }, alias: 'total' };
    }

    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId }],
      ...(filters ? { where: filters } : {}),
    };
    const result = await firestoreRunAggregationQuery(parentPath, {
      structuredQuery,
      aggregations: [aggregation],
    }, { useAdmin: true });
    const value = Number(field === 'views' ? result.total : result.count);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reconciles post engagement shards against canonical edge collections and
 * mirrors truthful counts into posts/{id}.stats for feed/search readers.
 */
export async function aggregatePostCounters(now = new Date()): Promise<{
  processed: number;
  mirrored: number;
  shardsReconciled: number;
  failed: number;
  nextCursor: string | null;
}> {
  const cursorPath = 'system/post_counters_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'posts' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: POST_COUNTER_BATCH,
  };
  if (lastId) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`posts/${lastId}`) }],
      before: false,
    };
  }

  const posts = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (posts.length === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    if (latest?.lastId) {
      await firestoreCommitWrites([updateWrite(cursorPath, { lastId: null, updatedAt: now },
        typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)]);
    }
    return { processed: 0, mirrored: 0, shardsReconciled: 0, failed: 0, nextCursor: null };
  }

  const outcomes = await mapWithConcurrency(posts, POST_COUNTER_CONCURRENCY, async (post) => {
    const postId = String(post.__id || '').trim();
    const postPath = String(post.__path || (postId ? `posts/${postId}` : ''));
    if (!postId || !postPath) return { mirrored: false, shardsReconciled: 0, failed: true };
    try {
      const shardPaths = POST_COUNTER_FIELDS.flatMap((field) =>
        Array.from({ length: POST_COUNTER_SHARDS }, (_, shard) => postCounterShardPath(postId, field, shard)),
      );
      const shardDocs: Record<string, Record<string, unknown> | null> = {};
      for (let offset = 0; offset < shardPaths.length; offset += 500) {
        Object.assign(shardDocs, await firestoreBatchGetDocs(shardPaths.slice(offset, offset + 500), { useAdmin: true }));
      }

      const authoritative = await Promise.all(POST_COUNTER_FIELDS.map((field) =>
        readAuthoritativePostCounter(postId, field),
      ));
      const stats = post.stats && typeof post.stats === 'object'
        ? post.stats as Record<string, unknown>
        : {};
      const statsPatch: Record<string, number> = {};
      const shardWrites: Array<Record<string, unknown>> = [];
      let shardsReconciled = 0;

      for (let index = 0; index < POST_COUNTER_FIELDS.length; index += 1) {
        const field = POST_COUNTER_FIELDS[index];
        const paths = Array.from({ length: POST_COUNTER_SHARDS }, (_, shard) => postCounterShardPath(postId, field, shard));
        const existing = paths.map((path) => shardDocs[path] || null);
        const found = existing.filter(Boolean).length;
        const shardSum = existing.reduce((sum, doc) => {
          const shardValue = Number(doc?.value ?? 0);
          if (!Number.isFinite(shardValue) || shardValue < 0) {
            throw new Error(`Invalid ${field} counter shard value for post ${postId}`);
          }
          return sum + shardValue;
        }, 0);
        const authoritativeCount = authoritative[index];

        if (found === 0 && (authoritativeCount === undefined || authoritativeCount === 0)) continue;
        const value = authoritativeCount !== undefined ? authoritativeCount : shardSum;

        if (authoritativeCount !== undefined && found > 0 && shardSum !== authoritativeCount) {
          const shardZero = existing[0];
          shardWrites.push({
            update: {
              name: fullFirestoreDocResourceName(paths[0]),
              fields: encodeFirestoreFields({ value: authoritativeCount }),
            },
            updateMask: { fieldPaths: ['value'] },
            currentDocument: shardZero && typeof shardZero.__updateTime === 'string'
              ? { updateTime: shardZero.__updateTime }
              : shardZero ? { exists: true } : { exists: false },
          });
          for (let shard = 1; shard < POST_COUNTER_SHARDS; shard += 1) {
            const existingShard = existing[shard];
            if (!existingShard) continue;
            shardWrites.push({
              delete: fullFirestoreDocResourceName(paths[shard]),
              ...(typeof existingShard.__updateTime === 'string'
                ? { currentDocument: { updateTime: existingShard.__updateTime } }
                : { currentDocument: { exists: true } }),
            });
          }
          shardsReconciled += 1;
        }

        if ((stats[field] || 0) !== value) statsPatch[field] = value;
      }

      for (let offset = 0; offset < shardWrites.length; offset += 400) {
        await firestoreCommitWrites(shardWrites.slice(offset, offset + 400));
      }

      const mirrored = Object.keys(statsPatch).length > 0;
      if (mirrored) {
        const fields = encodeFirestoreFields({ stats: statsPatch, updatedAt: now });
        const fieldPaths = [...Object.keys(statsPatch).map((field) => `stats.${field}`), 'updatedAt'];
        await firestoreCommitWrites([{
          update: { name: fullFirestoreDocResourceName(postPath), fields },
          updateMask: { fieldPaths },
          currentDocument: typeof post.__updateTime === 'string'
            ? { updateTime: post.__updateTime }
            : { exists: true },
        }]);
      }
      return { mirrored, shardsReconciled, failed: false };
    } catch {
      return { mirrored: false, shardsReconciled: 0, failed: true };
    }
  });

  const failed = outcomes.filter((outcome) => outcome.failed).length;
  const mirrored = outcomes.filter((outcome) => outcome.mirrored).length;
  const shardsReconciled = outcomes.reduce((sum, outcome) => sum + outcome.shardsReconciled, 0);
  const tailId = String(posts[posts.length - 1].__id || '');
  const nextCursor = posts.length < POST_COUNTER_BATCH ? null : tailId;
  const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const cursorValues = { lastId: nextCursor, updatedAt: now };
  const cursorWrite = latest
    ? updateWrite(cursorPath, cursorValues, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
    : {
        update: {
          name: fullFirestoreDocResourceName(cursorPath),
          fields: encodeFirestoreFields(cursorValues),
        },
        currentDocument: { exists: false },
      };
  await firestoreCommitWrites([cursorWrite]);
  return { processed: posts.length, mirrored, shardsReconciled, failed, nextCursor };
}

/**
 * Reconciles denormalized friend counts against deterministic mutual-follow
 * pairs. Legacy users without friend_pairs receive a bounded backfill from
 * reciprocal follow edges before the public counter is mirrored.
 */
export async function reconcileUserFriendCounts(now = new Date()): Promise<{
  processed: number;
  reconciled: number;
  pairsBackfilled: number;
  failed: number;
  nextCursor: string | null;
}> {
  const batchSize = 200;
  const cursorPath = 'system/user_friend_count_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'users' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: batchSize,
  };
  if (lastId) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`users/${lastId}`) }],
      before: false,
    };
  }

  const users = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (users.length === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    if (latest?.lastId) {
      await firestoreCommitWrites([updateWrite(cursorPath, { lastId: null, updatedAt: now },
        typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)]);
    }
    return { processed: 0, reconciled: 0, pairsBackfilled: 0, failed: 0, nextCursor: null };
  }

  const outcomes = await mapWithConcurrency(users, 8, async (user) => {
    const uid = String(user.__id || '').trim();
    const userPath = String(user.__path || (uid ? `users/${uid}` : ''));
    if (!uid || !userPath) return { reconciled: false, backfilled: 0, failed: true };
    try {
      const pairCountResult = await firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: 'friend_pairs' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'participants' },
              op: 'ARRAY_CONTAINS',
              value: { stringValue: uid },
            },
          },
        },
        aggregations: [{ count: {}, alias: 'count' }],
      }, { useAdmin: true });
      const pairCount = Number(pairCountResult.count);
      if (!Number.isFinite(pairCount) || pairCount < 0) {
        throw new Error('Authoritative friend-pair count could not be resolved');
      }
      let real = Math.max(0, Math.floor(pairCount));
      let pairsBackfilled = 0;

      if (typeof user.friendCount !== 'number' && real === 0) {
        const outgoing = await firestoreRunQuery('', {
          from: [{ collectionId: 'follows' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'followerId' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          limit: 300,
        }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
        const targets = [...new Set(outgoing
          .map((edge) => String(edge.followingId || '').trim())
          .filter((target) => target && target !== uid))];

        for (let offset = 0; offset < targets.length; offset += 30) {
          const chunk = targets.slice(offset, offset + 30);
          if (chunk.length === 0) continue;
          const reverseEdges = await firestoreRunQuery('', {
            from: [{ collectionId: 'follows' }],
            where: {
              compositeFilter: {
                op: 'AND',
                filters: [
                  { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: uid } } },
                  {
                    fieldFilter: {
                      field: { fieldPath: 'followerId' },
                      op: 'IN',
                      value: { arrayValue: { values: chunk.map((target) => ({ stringValue: target })) } },
                    },
                  },
                ],
              },
            },
            // Bounded: the IN filter is at most `chunk.length` (<=30) pairs; the
            // cap guards against legacy duplicate edge documents.
            limit: chunk.length * 10,
          }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];

          const mutualIds = [...new Set(reverseEdges
            .map((edge) => String(edge.followerId || '').trim())
            .filter((otherId) => otherId && otherId !== uid))];
          const pairWrites = mutualIds.map((otherId) => {
              const participants = [uid, otherId].sort();
              const pairId = participants.join('_');
              return upsertWrite(`friend_pairs/${pairId}`, { participants, createdAt: now });
            });
          for (let writeOffset = 0; writeOffset < pairWrites.length; writeOffset += 400) {
            await firestoreCommitWrites(pairWrites.slice(writeOffset, writeOffset + 400));
          }
          pairsBackfilled += pairWrites.length;
        }
        real += pairsBackfilled;
      }

      const current = Number(user.friendCount);
      const needsMirror = !Number.isFinite(current) || current !== real;
      if (needsMirror) {
        await firestoreCommitWrites([updateWrite(userPath, { friendCount: real, updatedAt: now },
          typeof user.__updateTime === 'string' ? user.__updateTime : undefined)]);
      }
      return { reconciled: needsMirror, backfilled: pairsBackfilled, failed: false };
    } catch {
      return { reconciled: false, backfilled: 0, failed: true };
    }
  });

  const failed = outcomes.filter((outcome) => outcome.failed).length;
  const reconciled = outcomes.filter((outcome) => outcome.reconciled).length;
  const pairsBackfilled = outcomes.reduce((sum, outcome) => sum + outcome.backfilled, 0);
  const tailId = String(users[users.length - 1].__id || '');
  const nextCursor = failed > 0 || users.length < batchSize ? null : tailId;
  if (failed === 0) {
    const latest = await firestoreGetDoc(cursorPath, { useAdmin: true });
    const cursorValues = { lastId: nextCursor, updatedAt: now };
    const write = latest
      ? updateWrite(cursorPath, cursorValues, typeof latest.__updateTime === 'string' ? latest.__updateTime : undefined)
      : {
          update: {
            name: fullFirestoreDocResourceName(cursorPath),
            fields: encodeFirestoreFields(cursorValues),
          },
          currentDocument: { exists: false },
        };
    await firestoreCommitWrites([write]);
  }

  return { processed: users.length, reconciled, pairsBackfilled, failed, nextCursor: failed > 0 ? lastId : nextCursor };
}

/**
 * Replaces the five-minute Firebase systemHealthSnapshot schedule. Counts are
 * aggregation queries (never collection scans); probe failures are persisted as
 * degraded telemetry instead of being silently reported as healthy.
 */
export async function writeSystemHealthSnapshot(now = new Date()): Promise<{
  pushQueuePending: number;
  pushQueueDeadLetter: number;
  moderationReportsOpen: number;
  payoutsPending: number;
  probeFailures: number;
  probeLatencyMs: number;
}> {
  const startedAt = Date.now();
  const probes = [
    { collectionId: 'push_queue', status: 'pending', key: 'pushQueuePending' },
    { collectionId: 'push_queue', status: 'dead_letter', key: 'pushQueueDeadLetter' },
    { collectionId: 'user_reports', status: 'pending', key: 'moderationReportsOpen' },
    { collectionId: 'creator_payouts', status: 'pending', key: 'payoutsPending' },
  ] as const;

  const results = await Promise.all(probes.map(async (probe) => {
    try {
      const aggregate = await firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: probe.collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'status' },
              op: 'EQUAL',
              value: { stringValue: probe.status },
            },
          },
        },
        aggregations: [{ count: {}, alias: 'count' }],
      }, { useAdmin: true });
      const count = Number(aggregate.count);
      if (!Number.isFinite(count) || count < 0) throw new Error('Invalid aggregation count');
      return { key: probe.key, count: Math.floor(count), ok: true };
    } catch {
      return { key: probe.key, count: 0, ok: false };
    }
  }));

  const values: Record<string, unknown> = {
    probeLatencyMs: Math.max(0, Date.now() - startedAt),
    degraded: results.some((result) => !result.ok) ? 1 : 0,
    probeFailures: results.filter((result) => !result.ok).length,
    updatedAt: now,
    updatedAtMs: now.getTime(),
  };
  for (const result of results) values[result.key] = result.count;

  await firestoreCommitWrites([upsertWrite('system_metrics/current', values)]);
  return {
    pushQueuePending: Number(values.pushQueuePending || 0),
    pushQueueDeadLetter: Number(values.pushQueueDeadLetter || 0),
    moderationReportsOpen: Number(values.moderationReportsOpen || 0),
    payoutsPending: Number(values.payoutsPending || 0),
    probeFailures: Number(values.probeFailures || 0),
    probeLatencyMs: Number(values.probeLatencyMs || 0),
  };
}

/**
 * Cursor-bounded replacement for Firebase comment-history/reaction retention.
 * Child rows are deleted only when their expiry field is older than the cutoff;
 * updateTime preconditions prevent deleting a row modified after it was read.
 */
const COMMENT_RETENTION_PARENT_PAGE = 100;
const COMMENT_RETENTION_CHILD_PAGE = 200;
const COMMENT_RETENTION_MAX_PARENT_PAGES = 10;
const COMMENT_RETENTION_MAX_CHILD_PAGES = 5;
const RATE_LIMIT_SHARD_PAGE = 500;
const RATE_LIMIT_SHARD_MAX_PAGES = 10;

async function deleteExpiredCommentChildren(
  parentPath: string,
  collectionId: 'history' | 'reactions',
  fieldPath: 'archivedAt' | 'createdAt',
  cutoff: Date,
): Promise<{ scanned: number; deleted: number; failed: number }> {
  let cursorValue: string | null = null;
  let cursorPath: string | null = null;
  let scanned = 0;
  let deleted = 0;
  let failed = 0;

  for (let page = 0; page < COMMENT_RETENTION_MAX_CHILD_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: 'LESS_THAN',
          value: { timestampValue: cutoff.toISOString() },
        },
      },
      orderBy: [
        { field: { fieldPath }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: COMMENT_RETENTION_CHILD_PAGE,
    };
    if (cursorValue && cursorPath) {
      query.startAt = {
        values: [
          { timestampValue: cursorValue },
          { referenceValue: fullFirestoreDocResourceName(cursorPath) },
        ],
        before: false,
      };
    }

    const rows = await firestoreRunQuery(parentPath, query) as FirestoreDoc[];
    if (rows.length === 0) break;
    scanned += rows.length;
    const writes = rows
      .filter((row) => typeof row.__path === 'string')
      .map((row) => ({
        delete: fullFirestoreDocResourceName(String(row.__path)),
        ...(typeof row.__updateTime === 'string'
          ? { currentDocument: { updateTime: row.__updateTime } }
          : {}),
      }));
    try {
      for (let offset = 0; offset < writes.length; offset += 400) {
        await firestoreCommitWrites(writes.slice(offset, offset + 400));
        deleted += writes.slice(offset, offset + 400).length;
      }
    } catch (error) {
      if (isFirestoreConflictError(error)) failed += 1;
      else throw error;
    }

    const tail = rows[rows.length - 1];
    cursorValue = typeof tail[fieldPath] === 'string' ? tail[fieldPath] as string : null;
    cursorPath = typeof tail.__path === 'string' ? tail.__path : null;
    if (rows.length < COMMENT_RETENTION_CHILD_PAGE || !cursorValue || !cursorPath) break;
  }

  return { scanned, deleted, failed };
}

export async function cleanupOldCommentData(now = new Date()): Promise<{
  commentsScanned: number;
  childRowsScanned: number;
  childRowsDeleted: number;
  failed: number;
  nextCursor: string | null;
}> {
  const historyCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const reactionCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const cursorPath = 'system/comment_retention_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  const lastCommentPath = typeof cursorDoc?.lastPath === 'string' ? cursorDoc.lastPath : null;
  let cursor = lastCommentPath;
  let commentsScanned = 0;
  let childRowsScanned = 0;
  let childRowsDeleted = 0;
  let failed = 0;

  for (let page = 0; page < COMMENT_RETENTION_MAX_PARENT_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      from: [{ collectionId: 'comments' }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: COMMENT_RETENTION_PARENT_PAGE,
    };
    if (cursor) {
      query.startAt = {
        values: [{ referenceValue: fullFirestoreDocResourceName(cursor) }],
        before: false,
      };
    }

    const comments = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
    if (comments.length === 0) {
      const latestCursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
      if (latestCursorDoc?.lastPath) {
        await firestoreCommitWrites([updateWrite(cursorPath, { lastPath: null, updatedAt: now },
          typeof latestCursorDoc.__updateTime === 'string' ? latestCursorDoc.__updateTime : undefined)]);
      }
      cursor = null;
      break;
    }
    commentsScanned += comments.length;

    const outcomes = await mapWithConcurrency(comments, 4, async (comment) => {
      const path = String(comment.__path || '');
      if (!path) return { scanned: 0, deleted: 0, failed: 1 };
      try {
        const [history, reactions] = await Promise.all([
          deleteExpiredCommentChildren(path, 'history', 'archivedAt', historyCutoff),
          deleteExpiredCommentChildren(path, 'reactions', 'createdAt', reactionCutoff),
        ]);
        return {
          scanned: history.scanned + reactions.scanned,
          deleted: history.deleted + reactions.deleted,
          failed: history.failed + reactions.failed,
        };
      } catch {
        return { scanned: 0, deleted: 0, failed: 1 };
      }
    });

    for (const outcome of outcomes) {
      childRowsScanned += outcome.scanned;
      childRowsDeleted += outcome.deleted;
      failed += outcome.failed;
    }

    if (failed > 0) break;
    const tailPath = String(comments[comments.length - 1].__path || '');
    cursor = tailPath || null;
    const nextCursor = comments.length < COMMENT_RETENTION_PARENT_PAGE ? null : cursor;
    const cursorValues = { lastPath: nextCursor, updatedAt: now };
    const latestCursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
    const cursorWrite = latestCursorDoc
      ? updateWrite(cursorPath, cursorValues, typeof latestCursorDoc.__updateTime === 'string' ? latestCursorDoc.__updateTime : undefined)
      : {
          update: {
            name: fullFirestoreDocResourceName(cursorPath),
            fields: encodeFirestoreFields(cursorValues),
          },
          currentDocument: { exists: false },
        };
    await firestoreCommitWrites([cursorWrite]);
    if (!nextCursor) {
      cursor = null;
      break;
    }
  }

  return {
    commentsScanned,
    childRowsScanned,
    childRowsDeleted,
    failed,
    nextCursor: cursor,
  };
}

/**
 * Collection-group retention for rate-limit shard documents. A durable cursor
 * prevents each invocation from rescanning the first page forever on large
 * installations. Timestamp and numeric legacy encodings are both supported.
 */
export async function deleteOldRateLimitShards(now = new Date()): Promise<{
  scanned: number;
  deleted: number;
  failed: number;
  nextCursor: string | null;
}> {
  const cutoffMs = now.getTime() - 48 * 60 * 60 * 1000;
  const cursorPath = 'system/rate_limit_shard_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
  let cursor = typeof cursorDoc?.lastPath === 'string' ? cursorDoc.lastPath : null;
  let scanned = 0;
  let deleted = 0;
  let failed = 0;

  for (let page = 0; page < RATE_LIMIT_SHARD_MAX_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      from: [{ collectionId: 'shards', allDescendants: true }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: RATE_LIMIT_SHARD_PAGE,
    };
    if (cursor) {
      query.startAt = {
        values: [{ referenceValue: fullFirestoreDocResourceName(cursor) }],
        before: false,
      };
    }

    const rows = await firestoreRunQuery('', query, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
    if (rows.length === 0) {
      const latestCursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
      if (latestCursorDoc?.lastPath) {
        await firestoreCommitWrites([updateWrite(cursorPath, { lastPath: null, updatedAt: now },
          typeof latestCursorDoc.__updateTime === 'string' ? latestCursorDoc.__updateTime : undefined)]);
      }
      cursor = null;
      break;
    }
    scanned += rows.length;
    const expired = rows.filter((row) => {
      const expiresAtMs = timestampMs(row.expireAt);
      const windowStartMs = typeof row.windowStart === 'number' ? row.windowStart : 0;
      return (expiresAtMs > 0 && expiresAtMs < cutoffMs) ||
        (windowStartMs > 0 && windowStartMs < cutoffMs);
    });
    const writes = expired
      .filter((row) => typeof row.__path === 'string')
      .map((row) => ({
        delete: fullFirestoreDocResourceName(String(row.__path)),
        ...(typeof row.__updateTime === 'string'
          ? { currentDocument: { updateTime: row.__updateTime } }
          : {}),
      }));
    try {
      for (let offset = 0; offset < writes.length; offset += 400) {
        await firestoreCommitWrites(writes.slice(offset, offset + 400));
        deleted += writes.slice(offset, offset + 400).length;
      }
    } catch (error) {
      if (isFirestoreConflictError(error)) failed += 1;
      else throw error;
    }

    const tailPath = String(rows[rows.length - 1].__path || '');
    cursor = tailPath || null;
    const nextCursor = rows.length < RATE_LIMIT_SHARD_PAGE ? null : cursor;
    const cursorValues = { lastPath: nextCursor, updatedAt: now };
    const latestCursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true });
    const cursorWrite = latestCursorDoc
      ? updateWrite(cursorPath, cursorValues, typeof latestCursorDoc.__updateTime === 'string' ? latestCursorDoc.__updateTime : undefined)
      : {
          update: {
            name: fullFirestoreDocResourceName(cursorPath),
            fields: encodeFirestoreFields(cursorValues),
          },
          currentDocument: { exists: false },
        };
    await firestoreCommitWrites([cursorWrite]);
    if (!nextCursor) {
      cursor = null;
      break;
    }
  }

  return { scanned, deleted, failed, nextCursor: cursor };
}

// ---------------------------------------------------------------------------
// Feed fan-out task lifecycle. Firestore's onCreate trigger remains a
// compatible fast path, while this scheduled consumer provides the Spark-safe
// durable fallback. Both claim with Firestore updateTime CAS and a processing
// token, so only one owner can execute a task at a time.
// ---------------------------------------------------------------------------
const FANOUT_TASK_PAGE = 400;
const FANOUT_TASK_BATCH = 2;
const FANOUT_THRESHOLD = 10_000;
const FANOUT_STUCK_MS = 10 * 60 * 1000;
const FANOUT_STALE_MS = 24 * 60 * 60 * 1000;
const FANOUT_RETRY_AGE_MS = 60 * 60 * 1000;
const FANOUT_MAX_RETRIES = 3;

function upsertWrite(path: string, values: Record<string, unknown>): Record<string, unknown> {
  return {
    update: {
      name: fullFirestoreDocResourceName(path),
      fields: encodeFirestoreFields(values),
    },
    updateMask: { fieldPaths: Object.keys(values) },
  };
}

function fanoutTaskPath(task: FirestoreDoc): string {
  return String(task.__path || (task.__id ? `fanout_tasks/${task.__id}` : ''));
}

async function claimFanoutTask(task: FirestoreDoc, now: Date): Promise<{ token: string; claimed: FirestoreDoc } | null> {
  const path = fanoutTaskPath(task);
  const updateTime = typeof task.__updateTime === 'string' ? task.__updateTime : '';
  if (!path || !updateTime || !task.__id) return null;
  const token = crypto.randomUUID();
  try {
    await firestoreCommitWrites([updateWrite(path, {
      status: 'processing',
      processingToken: token,
      updatedAt: now,
      processingError: null,
    }, updateTime)]);
  } catch (error) {
    if (isFirestoreConflictError(error)) return null;
    throw error;
  }
  const claimed = await firestoreGetDoc(path, { useAdmin: true });
  if (!claimed || claimed.processingToken !== token) return null;
  return { token, claimed: claimed as FirestoreDoc };
}

async function finishFanoutTask(
  taskPath: string,
  token: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  const current = await firestoreGetDoc(taskPath, { useAdmin: true }) as FirestoreDoc | null;
  if (!current || current.processingToken !== token || typeof current.__updateTime !== 'string') return false;
  try {
    await firestoreCommitWrites([updateWrite(taskPath, {
      ...patch,
      processingToken: null,
      updatedAt: new Date(),
    }, current.__updateTime)]);
    return true;
  } catch (error) {
    if (isFirestoreConflictError(error)) return false;
    throw error;
  }
}

async function fanoutPostTask(task: FirestoreDoc): Promise<{
  fannedOut: number;
  skippedHighFollowerCount: boolean;
  done: boolean;
  nextCursor: string | null;
}> {
  const postId = String(task.postId || '').trim();
  const authorId = String(task.authorId || '').trim();
  const snapshot = task.snapshot && typeof task.snapshot === 'object'
    ? task.snapshot as Record<string, unknown>
    : null;
  if (!postId || !authorId || !snapshot) throw new Error('Fan-out task is missing postId, authorId, or snapshot');

  const currentCursor = typeof task.fanoutCursor === 'string' ? task.fanoutCursor : null;
  if (!currentCursor) {
    const followerCountResult = await firestoreRunAggregationQuery('', {
      structuredQuery: {
        from: [{ collectionId: 'follows' }],
        where: { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: authorId } } },
      },
      aggregations: [{ alias: 'follower_count', count: {} }],
    }, { useAdmin: true });
    const followerCount = Number(followerCountResult.follower_count);
    if (!Number.isFinite(followerCount)) throw new Error('Authoritative follower count could not be resolved');
    if (followerCount > FANOUT_THRESHOLD) {
      return { fannedOut: 0, skippedHighFollowerCount: true, done: true, nextCursor: null };
    }
  }

  const now = new Date();
  const feedEntry = {
    postId,
    authorId,
    type: String(snapshot.type || 'post'),
    content: String(snapshot.content || ''),
    media: Array.isArray(snapshot.media) ? snapshot.media : [],
    tags: Array.isArray(snapshot.tags) ? snapshot.tags : [],
    createdAt: now,
    createdAtMs: now.getTime(),
  };
  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId: 'follows' }],
    where: { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: authorId } } },
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: FANOUT_TASK_PAGE,
  };
  if (currentCursor) {
    structuredQuery.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(currentCursor) }],
      before: false,
    };
  }
  const followers = await firestoreRunQuery('', structuredQuery, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
  if (followers.length === 0) {
    return { fannedOut: 0, skippedHighFollowerCount: false, done: true, nextCursor: null };
  }

  const writes: Array<Record<string, unknown>> = [];
  for (const follower of followers) {
    const followerId = String(follower.followerId || '').trim();
    if (followerId) writes.push(upsertWrite(`users/${followerId}/feeds/${postId}`, feedEntry));
  }
  for (let offset = 0; offset < writes.length; offset += 400) {
    await firestoreCommitWrites(writes.slice(offset, offset + 400));
  }
  const lastPath = String(followers[followers.length - 1].__path || '');
  if (!lastPath) throw new Error('Fan-out follower page is missing a document cursor');
  return {
    fannedOut: writes.length,
    skippedHighFollowerCount: false,
    done: followers.length < FANOUT_TASK_PAGE,
    nextCursor: lastPath,
  };
}

async function processFanoutTask(task: FirestoreDoc, now: Date): Promise<{ completed: number; failed: number; continued: number; skipped: number }> {
  const claim = await claimFanoutTask(task, now);
  if (!claim) return { completed: 0, failed: 0, continued: 0, skipped: 1 };
  const path = fanoutTaskPath(claim.claimed);
  try {
    const result = await fanoutPostTask(claim.claimed);
    const nextTotal = Number(claim.claimed.fanoutTo || 0) + result.fannedOut;
    const done = await finishFanoutTask(path, claim.token, {
      status: result.done ? 'completed' : 'pending',
      fanoutCursor: result.nextCursor,
      fanoutTo: nextTotal,
      message: result.skippedHighFollowerCount ? 'Skipped fan-out: high follower count uses pull model' : null,
      completedAt: result.done ? new Date() : null,
      error: null,
    });
    return done ? { completed: result.done ? 1 : 0, failed: 0, continued: result.done ? 0 : 1, skipped: 0 } : { completed: 0, failed: 0, continued: 0, skipped: 1 };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const done = await finishFanoutTask(path, claim.token, {
      status: 'failed',
      retries: Number(claim.claimed.retries || 0) + 1,
      error: message,
      failedAt: new Date(),
    });
    return done ? { completed: 0, failed: 1, continued: 0, skipped: 0 } : { completed: 0, failed: 0, continued: 0, skipped: 1 };
  }
}

export async function processPendingPostFanoutTasks(now = new Date()): Promise<{
  scanned: number;
  completed: number;
  failed: number;
  continued: number;
  skipped: number;
}> {
  const tasks = await firestoreRunQuery('', {
    from: [{ collectionId: 'fanout_tasks' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
          { unaryFilter: { field: { fieldPath: 'postId' }, op: 'IS_NOT_NULL' } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
    limit: FANOUT_TASK_BATCH,
  }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];

  let completed = 0;
  let failed = 0;
  let continued = 0;
  let skipped = 0;
  for (const task of tasks) {
    const result = await processFanoutTask(task, now);
    completed += result.completed;
    failed += result.failed;
    continued += result.continued;
    skipped += result.skipped;
  }
  return { scanned: tasks.length, completed, failed, continued, skipped };
}

export async function recoverStuckFanoutTasks(now = new Date()): Promise<{
  scanned: number;
  recovered: number;
  skipped: number;
}> {
  const cutoff = new Date(now.getTime() - FANOUT_STUCK_MS);
  const tasks = await firestoreRunQuery('', {
    from: [{ collectionId: 'fanout_tasks' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
          { unaryFilter: { field: { fieldPath: 'postId' }, op: 'IS_NOT_NULL' } },
          { fieldFilter: { field: { fieldPath: 'updatedAt' }, op: 'LESS_THAN', value: { timestampValue: cutoff.toISOString() } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'updatedAt' }, direction: 'ASCENDING' }],
    limit: 20,
  }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];

  let recovered = 0;
  let skipped = 0;
  for (const task of tasks) {
    const path = fanoutTaskPath(task);
    if (!path || typeof task.__updateTime !== 'string') {
      skipped += 1;
      continue;
    }
    try {
      const retries = Number(task.retries || 0) + 1;
      await firestoreCommitWrites([updateWrite(path, {
        status: retries >= FANOUT_MAX_RETRIES ? 'failed' : 'pending',
        retries,
        processingToken: null,
        processingError: 'Stuck processing lease recovered',
        ...(retries >= FANOUT_MAX_RETRIES ? { error: 'Fan-out exceeded the maximum number of stuck-lease recoveries' } : {}),
        updatedAt: now,
      }, task.__updateTime)]);
      recovered += 1;
    } catch (error) {
      if (!isFirestoreConflictError(error)) throw error;
      // A concurrent worker changed the document after this scan. Its newer
      // state wins; the next scheduled pass will inspect it again if needed.
      skipped += 1;
    }
  }
  return { scanned: tasks.length, recovered, skipped };
}

export async function cleanupAndRetryFanoutTasks(now = new Date()): Promise<{
  deleted: number;
  cleanupRemainingLikely: boolean;
  retried: number;
  completed: number;
  failed: number;
  continued: number;
  skipped: number;
}> {
  const staleCutoff = new Date(now.getTime() - FANOUT_STALE_MS);
  let deleted = 0;
  let cleanupRemainingLikely = false;
  for (let page = 0; page < 10; page += 1) {
    const stale = await firestoreRunQuery('', {
      from: [{ collectionId: 'fanout_tasks' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'IN', value: { arrayValue: { values: [{ stringValue: 'completed' }, { stringValue: 'failed' }] } } } },
            { fieldFilter: { field: { fieldPath: 'createdAt' }, op: 'LESS_THAN', value: { timestampValue: staleCutoff.toISOString() } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
      limit: FANOUT_TASK_PAGE,
    }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];
    if (stale.length === 0) break;
    const writes = stale.map((task) => task.__path
      ? { delete: fullFirestoreDocResourceName(String(task.__path)) }
      : null).filter(Boolean) as Array<Record<string, unknown>>;
    await firestoreCommitWrites(writes);
    deleted += writes.length;
    if (stale.length < FANOUT_TASK_PAGE) break;
    if (page === 9) cleanupRemainingLikely = true;
  }

  const retryCutoff = new Date(now.getTime() - FANOUT_RETRY_AGE_MS);
  const failedTasks = await firestoreRunQuery('', {
    from: [{ collectionId: 'fanout_tasks' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'failed' } } },
          { fieldFilter: { field: { fieldPath: 'createdAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: retryCutoff.toISOString() } } },
          { fieldFilter: { field: { fieldPath: 'retries' }, op: 'LESS_THAN', value: { integerValue: FANOUT_MAX_RETRIES } } },
          { unaryFilter: { field: { fieldPath: 'postId' }, op: 'IS_NOT_NULL' } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
    limit: FANOUT_TASK_BATCH,
  }, { useAdmin: true, requireAuth: true }) as FirestoreDoc[];

  let completed = 0;
  let failed = 0;
  let continued = 0;
  let skipped = 0;
  for (const task of failedTasks) {
    const claim = await claimFanoutTask(task, now);
    if (!claim) {
      skipped += 1;
      continue;
    }
    const path = fanoutTaskPath(claim.claimed);
    const claimedDoc = await firestoreGetDoc(path, { useAdmin: true }) as FirestoreDoc | null;
    if (claimedDoc?.processingToken !== claim.token) {
      skipped += 1;
      continue;
    }
    try {
      const result = await fanoutPostTask(claimedDoc);
      const done = await finishFanoutTask(path, claim.token, {
        status: result.done ? 'completed' : 'pending',
        retries: Number(task.retries || 0) + 1,
        fanoutCursor: result.nextCursor,
        fanoutTo: Number(claimedDoc.fanoutTo || 0) + result.fannedOut,
        message: result.skippedHighFollowerCount ? 'Skipped fan-out: high follower count uses pull model' : null,
        completedAt: result.done ? now : null,
        error: null,
      });
      if (done && result.done) completed += 1;
      else if (done) continued += 1;
      else skipped += 1;
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const done = await finishFanoutTask(path, claim.token, {
        status: 'failed',
        retries: Number(task.retries || 0) + 1,
        error: message,
        failedAt: now,
      });
      if (done) failed += 1;
      else skipped += 1;
    }
  }

  return {
    deleted,
    cleanupRemainingLikely,
    retried: failedTasks.length,
    completed,
    failed,
    continued,
    skipped,
  };
}

/**
 * Completes ad campaigns whose `ends_at` has passed. Idempotent: it only
 * transitions rows currently `active`, so a re-run is a no-op. The authoritative
 * charge RPC also refuses an out-of-window campaign, so a missed run cannot let
 * an expired campaign be billed.
 */




// Reconcile the community counters whose Firestore triggers were not migrated:
// postCount (community-visible published posts) and eventCount (published
// events). Bounded cursor over communities, one count() per row.
export async function reconcileCommunityCounters(): Promise<{
  processed: number; reconciled: number; nextCursor: string | null;
}> {
  const cursorPath = 'system/community_counter_cursor';
  const cursorDoc = await firestoreGetDoc(cursorPath, { useAdmin: true }).catch(() => null);
  const lastId = typeof cursorDoc?.lastId === 'string' ? cursorDoc.lastId : null;
  const query: Record<string, unknown> = {
    from: [{ collectionId: 'communities' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: 100,
  };
  if (lastId) {
    query.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`communities/${lastId}`) }],
      before: false,
    };
  }
  const communities = await firestoreRunQuery('', query) as FirestoreDoc[];
  const writes: Array<Record<string, unknown>> = [];
  let reconciled = 0;
  for (const community of communities) {
    const id = String(community.__id || '');
    if (!id) continue;
    const [postAgg, eventAgg] = await Promise.all([
      firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: 'posts' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'communityId' }, op: 'EQUAL', value: { stringValue: id } } },
                { fieldFilter: { field: { fieldPath: 'visibility' }, op: 'EQUAL', value: { stringValue: 'community' } } },
                { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
                { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
              ],
            },
          },
        },
        aggregations: [{ count: {}, alias: 'count' }],
      }).catch(() => null),
      firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: 'events' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'communityId' }, op: 'EQUAL', value: { stringValue: id } } },
                { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
                { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
              ],
            },
          },
        },
        aggregations: [{ count: {}, alias: 'count' }],
      }).catch(() => null),
    ]);
    // A failed count is not an empty community. Skipping preserves the stored
    // value; writing a fabricated 0 would erase a real counter on a transient
    // index/read failure.
    if (!postAgg || !eventAgg) continue;
    const postCount = Math.max(0, Math.floor(Number(postAgg.count || 0)));
    const eventCount = Math.max(0, Math.floor(Number(eventAgg.count || 0)));
    const stats = community.stats && typeof community.stats === 'object' ? community.stats as Record<string, unknown> : {};
    if (Number(stats.postCount || 0) === postCount && Number(stats.eventCount || 0) === eventCount) continue;
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`communities/${id}`),
        fields: encodeFirestoreFields({
          stats: { postCount, eventCount },
          updatedAt: new Date(),
        }),
      },
      updateMask: { fieldPaths: ['stats.postCount', 'stats.eventCount', 'updatedAt'] },
      currentDocument: typeof community.__updateTime === 'string'
        ? { updateTime: community.__updateTime }
        : { exists: true },
    });
    reconciled += 1;
  }
  const nextCursor = communities.length < 100 ? null : String(communities[communities.length - 1]?.__id || '');
  const cursorValues = { lastId: nextCursor, updatedAt: new Date() };
  if (cursorDoc) {
    writes.push(updateWrite(cursorPath, cursorValues,
      typeof cursorDoc.__updateTime === 'string' ? cursorDoc.__updateTime : undefined));
  } else {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(cursorPath),
        fields: encodeFirestoreFields(cursorValues),
      },
      currentDocument: { exists: false },
    });
  }
  if (writes.length > 0) {
    for (let i = 0; i < writes.length; i += 400) {
      await firestoreCommitWrites(writes.slice(i, i + 400));
    }
  }
  return { processed: communities.length, reconciled, nextCursor };
}

// ---------------------------------------------------------------------------
// Scheduled messages: dispatch due rows and recover a crashed claim.
// ---------------------------------------------------------------------------
const SCHEDULED_MESSAGE_BATCH = 100;
const SCHEDULED_MESSAGE_STUCK_MS = 5 * 60 * 1000;

function scheduledMessagePath(doc: FirestoreDoc): string {
  return String(doc.__path || (doc.__id ? `scheduled_messages/${doc.__id}` : ''));
}

async function processScheduledMessageRow(row: FirestoreDoc, supabase: AnySupabaseClient): Promise<'sent' | 'failed' | 'skipped'> {
  const path = scheduledMessagePath(row);
  if (!path) return 'skipped';
  const conversationId = String(row.conversationId || '');
  const senderId = String(row.senderId || '');
  const messageData = row.data && typeof row.data === 'object' ? row.data as Record<string, unknown> : null;
  if (!conversationId || !senderId || !messageData) {
    await firestoreCommitWrites([updateWrite(path, {
      status: 'failed', error: 'Invalid metadata', updatedAt: new Date(),
    })]).catch(() => null);
    return 'failed';
  }

  const conv = await firestoreGetDoc(`conversations/${conversationId}`, { useAdmin: true }).catch(() => null);
  if (!conv) {
    await firestoreCommitWrites([updateWrite(path, {
      status: 'failed', error: 'Conversation not found', updatedAt: new Date(),
    })]).catch(() => null);
    return 'failed';
  }
  const participants = Array.isArray(conv.participants) ? conv.participants.map(String) : [];
  const silencedBy = Array.isArray(conv.silencedBy) ? conv.silencedBy.map(String) : [];
  if (!participants.includes(senderId)) {
    await firestoreCommitWrites([updateWrite(path, {
      status: 'failed', error: 'Sender is no longer a participant', updatedAt: new Date(),
    })]).catch(() => null);
    return 'failed';
  }
  if (silencedBy.includes(senderId)) {
    await firestoreCommitWrites([updateWrite(path, {
      status: 'failed', error: 'Sender is muted in this conversation', updatedAt: new Date(),
    })]).catch(() => null);
    return 'failed';
  }
  if (String(conv.type || '') === 'channel') {
    const admins = Array.isArray(conv.admins) ? conv.admins.map(String) : [];
    const moderators = Array.isArray(conv.moderators) ? conv.moderators.map(String) : [];
    if (!admins.includes(senderId) && !moderators.includes(senderId)) {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'failed', error: 'Channel posting denied', updatedAt: new Date(),
      })]).catch(() => null);
      return 'failed';
    }
  }
  if (String(conv.type || '') === 'direct') {
    const other = participants.find((id) => id !== senderId);
    if (other) {
      const [out, incoming] = await Promise.all([
        firestoreGetDoc(`blocks/${senderId}_${other}`, { useAdmin: true }).catch(() => null),
        firestoreGetDoc(`blocks/${other}_${senderId}`, { useAdmin: true }).catch(() => null),
      ]);
      if (out || incoming) {
        await firestoreCommitWrites([updateWrite(path, {
          status: 'failed', error: 'Blocked recipient', updatedAt: new Date(),
        })]).catch(() => null);
        return 'failed';
      }
    }
  }

  const sender = await firestoreGetDoc(`users/${senderId}`, { useAdmin: true }).catch(() => null);
  const senderName = String(sender?.displayName || sender?.username || 'Someone');
  const messageId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const now = new Date();
  const content = String(messageData.content || '').slice(0, 1000);
  const message = {
    id: messageId,
    conversationId,
    senderId,
    senderName,
    senderPhoto: sender?.photoURL || '',
    type: String(messageData.type || 'text').slice(0, 24),
    content,
    mentions: Array.isArray(messageData.mentions) ? messageData.mentions.slice(0, 20) : [],
    replyTo: messageData.replyTo || null,
    forwardFrom: messageData.forwardFrom || null,
    threadId: messageData.threadId || null,
    threadDepth: Number(messageData.threadDepth) || 0,
    reactions: {},
    isEdited: false,
    isDeleted: false,
    deletedFor: [],
    readBy: [],
    deliveredTo: [],
    createdAt: now,
    updatedAt: now,
  };
  const lastMessagePath = `last_messages/${conversationId}`;
  const lastMessageDoc = await firestoreGetDoc(lastMessagePath, { useAdmin: true }).catch(() => null);
  const lastMessageValues = {
    messageId,
    text: content.length > 50 ? `${content.slice(0, 50)}…` : content,
    senderId,
    type: message.type,
    timestamp: now,
    updatedAt: now,
  };
  const lastMessageWrite = lastMessageDoc
    ? updateWrite(lastMessagePath, lastMessageValues, typeof lastMessageDoc.__updateTime === 'string' ? lastMessageDoc.__updateTime : undefined)
    : {
        update: {
          name: fullFirestoreDocResourceName(lastMessagePath),
          fields: encodeFirestoreFields(lastMessageValues),
        },
        currentDocument: { exists: false },
      };
  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: fullFirestoreDocResourceName(`conversations/${conversationId}/messages/${messageId}`),
        fields: encodeFirestoreFields(message),
      },
      currentDocument: { exists: false },
    },
    lastMessageWrite,
    updateWrite(`conversations/${conversationId}`, { lastActivity: now, updatedAt: now }, typeof conv.__updateTime === 'string' ? conv.__updateTime : undefined),
    updateWrite(path, { status: 'sent', sentAt: now, processingStartedAt: now }),
  ];
  try {
    await firestoreCommitWrites(writes);
  } catch (error) {
    if (isFirestoreConflictError(error)) return 'skipped';
    throw error;
  }

  const recipients = participants.filter((uid) => uid !== senderId);
  const isGroup = String(conv.type || '') === 'group';
  await Promise.allSettled(recipients.map((uid) => dispatchAuthoritativeNotification(supabase, {
    recipientId: uid,
    type: isGroup ? 'group_message' : 'message',
    title: isGroup ? `${senderName} in ${String(conv.name || 'your group')}` : `Message from ${senderName}`,
    message: content ? content.slice(0, 120) : 'Sent you a message',
    senderId,
    actionUrl: `/messages/${conversationId}`,
    metadata: { conversationId, messageId },
    idempotencyKey: `scheduled_message_${messageId}_${uid}`,
    enqueuePush: false,
    immediateDrain: false,
  })));
  return 'sent';
}

// dispatchDueScheduledMessages needs the Supabase client for notification
// persistence; the worker passes it in so the job stays inside one entrypoint.
export async function dispatchDueScheduledMessages(supabase: AnySupabaseClient): Promise<{
  scanned: number; sent: number; failed: number; skipped: number;
}> {
  const now = new Date();
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'scheduled_messages' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'scheduleAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: now.toISOString() } } },
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
        ],
      },
    },
    limit: SCHEDULED_MESSAGE_BATCH,
  }, { useAdmin: true });
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of rows as FirestoreDoc[]) {
    // Claim before doing any work. A second worker sees `processing`, not
    // `pending`, and the recovery job returns a crashed claim to `pending`.
    const path = scheduledMessagePath(row);
    if (!path) { skipped += 1; continue; }
    try {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'processing',
        processingStartedAt: new Date(),
        updatedAt: new Date(),
      }, typeof row.__updateTime === 'string' ? row.__updateTime : undefined)]);
    } catch (error) {
      if (isFirestoreConflictError(error)) { skipped += 1; continue; }
      throw error;
    }
    const outcome = await processScheduledMessageRow({ ...row, status: 'processing' }, supabase);
    if (outcome === 'sent') sent += 1;
    else if (outcome === 'failed') failed += 1;
    else skipped += 1;
  }
  return { scanned: rows.length, sent, failed, skipped };
}

export async function recoverStuckScheduledMessages(now = new Date()): Promise<{
  scanned: number; recovered: number;
}> {
  const cutoff = new Date(now.getTime() - SCHEDULED_MESSAGE_STUCK_MS);
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'scheduled_messages' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
          { fieldFilter: { field: { fieldPath: 'processingStartedAt' }, op: 'LESS_THAN', value: { timestampValue: cutoff.toISOString() } } },
        ],
      },
    },
    limit: 50,
  }, { useAdmin: true });
  let recovered = 0;
  for (const row of rows as FirestoreDoc[]) {
    const path = scheduledMessagePath(row);
    if (!path) continue;
    try {
      await firestoreCommitWrites([updateWrite(path, {
        status: 'pending',
        processingError: 'Recovered from stuck processing',
        updatedAt: new Date(),
      }, typeof row.__updateTime === 'string' ? row.__updateTime : undefined)]);
      recovered += 1;
    } catch (error) {
      if (!isFirestoreConflictError(error)) throw error;
    }
  }
  return { scanned: rows.length, recovered };
}

export async function expireDueAdCampaigns(supabase: AnySupabaseClient): Promise<{
  status: 'ok';
  ended: number;
}> {
  const { data, error } = await supabase.rpc('arvdoul_expire_ad_campaigns');
  if (error) throw new Error(`Ad campaign expiry failed: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  const ended = Math.max(0, Number(row?.ended_count) || 0);
  return { status: 'ok', ended };
}
