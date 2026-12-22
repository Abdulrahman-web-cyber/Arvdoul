// Promotes due `creator_earnings_ledger` rows from pending to available.
// Run by the scheduled outbox worker so gateway creators do not depend on the
// Firebase release scheduler. `availableAt` carries the hold policy.

import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
} from './firebaseAdminRest.ts';

const MAX_ENTRIES_PER_RUN = 100;
const PAGE_SIZE = 50;

function toMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const seconds = Number(obj.seconds ?? obj._seconds ?? 0);
    const nanos = Number(obj.nanoseconds ?? obj._nanoseconds ?? 0);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000 + Math.round(nanos / 1e6);
  }
  const direct = Number(value);
  return Number.isFinite(direct) ? direct : 0;
}

function isConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /ABORTED|FAILED_PRECONDITION|ALREADY_EXISTS|409|412|conflict/i.test(message);
}

export async function releaseDueCreatorEarnings(): Promise<{
  released: number;
  skipped: number;
  failed: number;
}> {
  if (!getFirebaseAdminAvailability().configured) {
    return { released: 0, skipped: 0, failed: 0 };
  }

  let released = 0;
  let skipped = 0;
  let failed = 0;
  let cursorUpdateTime: string | null = null;
  const nowIso = new Date().toISOString();
  const now = new Date();

  for (let page = 0; page < Math.ceil(MAX_ENTRIES_PER_RUN / PAGE_SIZE); page += 1) {
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: 'creator_earnings_ledger' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
            { fieldFilter: { field: { fieldPath: 'availableAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: nowIso } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'availableAt' }, direction: 'ASCENDING' }],
      limit: PAGE_SIZE,
    };
    if (cursorUpdateTime) {
      structuredQuery.startAt = {
        values: [{ timestampValue: cursorUpdateTime }],
        before: false,
      };
    }

    const rows = await firestoreRunQuery('', structuredQuery, { useAdmin: true });
    if (rows.length === 0) break;

    for (const row of rows) {
      if (released + failed >= MAX_ENTRIES_PER_RUN) break;
      const entryId = String(row.__id || '');
      const updateTime = String(row.__updateTime || '');
      if (!entryId || !updateTime) {
        skipped += 1;
        continue;
      }
      const status = String(row.status || '');
      const availableAt = toMillis(row.availableAt);
      const amountMinor = Math.max(0, Math.round(Number(row.amountMinor) || 0));
      const creatorUid = String(row.creatorUid || row.creatorId || '');
      if (status !== 'pending' || (availableAt > 0 && availableAt > now.getTime())) {
        skipped += 1;
        continue;
      }

      const ledgerPath = `creator_earnings_ledger/${entryId}`;
      const journalId = `ce_release_${entryId}`;
      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: fullFirestoreDocResourceName(ledgerPath),
            fields: encodeFirestoreFields({
              status: 'available',
              releasedAt: now,
              updatedAt: now,
              expireAt: null,
            }),
            updateMask: { fieldPaths: ['status', 'releasedAt', 'updatedAt', 'expireAt'] },
          },
          currentDocument: { updateTime },
        },
      ];

      if (amountMinor > 0 && creatorUid) {
        const balance = await firestoreGetDoc(`creator_balances/${creatorUid}`, { useAdmin: true }).catch(() => null);
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`creator_balances/${creatorUid}`),
            fields: encodeFirestoreFields({
              currency: String(row.currency || 'USD'),
              updatedAt: now,
            }),
            updateMask: { fieldPaths: ['currency', 'updatedAt'] },
            updateTransforms: [
              { fieldPath: 'pendingMinor', increment: { integerValue: String(-amountMinor) } },
              { fieldPath: 'availableMinor', increment: { integerValue: String(amountMinor) } },
              { fieldPath: 'projectionVersion', increment: { integerValue: '1' } },
            ],
          },
          currentDocument: balance?.__updateTime
            ? { updateTime: String(balance.__updateTime) }
            : { exists: false },
        });

        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`financial_journals/${journalId}`),
            fields: encodeFirestoreFields({
              transactionId: entryId,
              eventType: 'creator_earning_release',
              currency: String(row.currency || 'USD'),
              status: 'posted',
              amountMinor,
              createdAt: now,
              schemaVersion: 1,
            }),
          },
          currentDocument: { exists: false },
        });
        const entries: Array<[string, string]> = [
          ['debit', 'creator_earning_release_pending'],
          ['credit', 'creator_earning_release_available'],
        ];
        for (const [direction, suffix] of entries) {
          writes.push({
            update: {
              name: fullFirestoreDocResourceName(`financial_journal_entries/${journalId}_${suffix}`),
              fields: encodeFirestoreFields({
                journalId,
                transactionId: entryId,
                eventType: 'creator_earning_release',
                account: direction === 'debit'
                  ? `creator:${creatorUid}:pending`
                  : `creator:${creatorUid}:available`,
                direction,
                amountMinor,
                currency: String(row.currency || 'USD'),
                createdAt: now,
                schemaVersion: 1,
              }),
            },
            currentDocument: { exists: false },
          });
        }
      }

      try {
        await firestoreCommitWrites(writes);
        released += 1;
      } catch (err) {
        if (isConflict(err)) {
          skipped += 1;
        } else {
          failed += 1;
        }
      }
    }

    const last = rows[rows.length - 1];
    cursorUpdateTime = String(last?.__updateTime || '');
    if (rows.length < PAGE_SIZE || !cursorUpdateTime) break;
  }

  return { released, skipped, failed };
}
