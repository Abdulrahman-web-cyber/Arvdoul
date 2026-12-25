import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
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
        const authorDoc = await firestoreGetDoc(`users/${authorId}`, { useAdmin: true }).catch(() => null);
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
