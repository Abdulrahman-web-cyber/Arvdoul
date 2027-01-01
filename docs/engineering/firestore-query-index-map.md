# Firestore query ↔ index map

Generated from the working tree by `src/__tests__/firestoreQueryIndexMap.test.js`,
which fails CI when a multi-constraint query has no covering composite index, when
two index definitions are identical, or when an index targets a collection the
rules never mention (dead config).

## How Firestore decides it needs an index

- **0 or 1 equality constraint** → served by the automatic single-field index.
- **1 equality + `orderBy('__name__')`** → served automatically.
- **≥ 2 equality/range constraints, or an equality plus a non-`__name__` order** →
  needs a **composite index**, or the query fails with `FAILED_PRECONDITION`
  (usually surfaced as an empty list, i.e. a silently empty screen).
- **A collection-group read** (`collectionGroup('x')`) needs a `COLLECTION_GROUP`
  scope index.

## Current state

- `firestore.indexes.json`: **165 / 200** composite indexes (`COLLECTION` + `3` `COLLECTION_GROUP`: 2 on `reactions`, 1 on `messages`; `0` `fieldOverrides`; **35 slots remaining** against the default per-database 200-index limit).
- Exact duplicates: `0`. Strict prefix duplicates: `0`.
- Directional equality-order pairs: `blocks` and `follows` retain both directions because the graph reads each pair in both orders. `restricts` keeps only `restricterId,restrictedId`: every reader queries the actor field (`restricterId`), so the reverse index was dead and was removed.
- Snapshot verification note: `node scripts/audit-firestore-indexes.mjs` reported `133` queries analyzed / `0` missing across the visible tree (`src/` up to `screens/` + `functions/`). Re-run in the full repository (including `src/services/`) and compare against remote `(default)` indexes before retiring any finance/ad (`38` indexes) or `sponsored_posts` (`1` index) entries.
- A dead `reels(createdAt)` index was previously removed — `reels` is read with a single equality (`userExport`), served automatically.

## Index scopes and rules

An index for a **subcollection** (`messages`, `liked_posts`, `saved_posts`) has no
top-level rule — it is read as a collection group. The guard accepts any collection
that appears as a literal segment of any `match` path, plus `messages` (stored under
dynamic shard names `messages_YYYY_MM` validated by `isMessageShardCollection`).

## Adding a query

1. Add the query in a service (never a screen).
2. Run `npm test -- firestoreQueryIndexMap` — it tells you the exact
   `collectionGroup` and `fields` the query needs.
3. Add the index to `firestore.indexes.json`.
4. Deploy: `firebase deploy --only firestore:indexes` (owner action).
