#!/usr/bin/env node
/**
 * Backfill discovery fields that older writers never wrote.
 *
 * A user created before the search index existed has no `searchTokens`,
 * `usernameLower` or `displayNameLower`. The indexed queries in
 * `src/services/searchService.js` (`array-contains searchTokens`,
 * `usernameLower` prefix, `displayNameLower` prefix) therefore cannot see that
 * account, and the only remaining path is the bounded directory sweep — 3 pages
 * of 50 by document id. At any real scale that means two users in different
 * states cannot find each other at all.
 *
 * This script recomputes the fields for every document, in bounded pages, with
 * the SAME builder the writers use (`functions/searchTokens.js`), so the index
 * and the code cannot drift.
 *
 * Usage (dry-run is the default; `--apply` writes):
 *   FIREBASE_PROJECT_ID=arvdoul-8057b GOOGLE_APPLICATION_CREDENTIALS=service-account.json \
 *     node scripts/backfill-search-tokens.mjs [--apply] [--only=users|posts] [--page-size=200]
 */
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getFirestore, FieldPath } from 'firebase-admin/firestore';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildUserSearchTokens, buildPostSearchTokens } = require('../functions/searchTokens.js');

const args = process.argv.slice(2);
const dryRun = !args.includes('--apply');
const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
if (!projectId) {
  console.error('Refusing to run without FIREBASE_PROJECT_ID (or GCLOUD_PROJECT).');
  process.exit(1);
}
const pageSizeArg = args.find((a) => a.startsWith('--page-size='));
const pageSize = Math.min(500, Math.max(25, Number(pageSizeArg?.split('=')[1]) || 200));
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.split('=')[1] : 'all';

if (getApps().length === 0) {
  initializeApp({ credential: applicationDefault(), projectId });
}
const db = getFirestore();

const sameSet = (a = [], b = []) => {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((v) => set.has(v));
};

const scopeIsPublic = (scope) => {
  const value = String(scope || 'EVERYONE').toLowerCase();
  return value === 'everyone' || value === 'public';
};

async function backfillUsers() {
  let cursor = null;
  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  for (;;) {
    let q = db.collection('users').orderBy(FieldPath.documentId()).limit(pageSize);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;

    const ids = snap.docs.map((d) => d.id);
    // One batched read for the scope-gated identity documents: a per-user `get`
    // inside the loop is the classic fan-out cost bug.
    const detailRefs = ids.map((id) => db.doc(`users/${id}/profile_info/details`));
    const creatorRefs = ids.map((id) => db.doc(`users/${id}/profile_info/creator`));
    const [details, creators] = await Promise.all([
      db.getAll(...detailRefs),
      db.getAll(...creatorRefs),
    ]);
    const detailsById = new Map(details.filter((d) => d.exists).map((d) => [d.id, d.data()]));
    const creatorsById = new Map(creators.filter((d) => d.exists).map((d) => [d.id, d.data()]));

    const writes = [];
    for (const docSnap of snap.docs) {
      scanned += 1;
      const data = docSnap.data() || {};
      const detailsData = detailsById.get(docSnap.id) || {};
      const creatorData = creatorsById.get(docSnap.id) || {};
      const includeIdentity = scopeIsPublic(data?.privacy?.profileInfo);
      const includeCreatorInfo = scopeIsPublic(data?.privacy?.creatorInfo);
      const merged = {
        ...data,
        ...(includeIdentity ? detailsData : {}),
        ...(includeCreatorInfo ? creatorData : {}),
      };
      const tokens = buildUserSearchTokens(merged, { includeIdentity, includeCreatorInfo });
      const next = {};
      if (!sameSet(Array.isArray(data.searchTokens) ? data.searchTokens : [], tokens)) {
        next.searchTokens = tokens;
      }
      const usernameLower = String(merged.username || '').toLowerCase();
      if (usernameLower && data.usernameLower !== usernameLower) next.usernameLower = usernameLower;
      const displayNameLower = String(merged.displayName || merged.name || '').toLowerCase();
      if (displayNameLower && data.displayNameLower !== displayNameLower) next.displayNameLower = displayNameLower;
      if (Object.keys(next).length === 0) {
        skipped += 1;
        continue;
      }
      updated += 1;
      if (!dryRun) writes.push({ ref: docSnap.ref, data: next });
    }

    // Commit in chunks so one bad page cannot abort the whole run.
    for (let i = 0; i < writes.length; i += 400) {
      const batch = db.batch();
      for (const w of writes.slice(i, i + 400)) batch.update(w.ref, w.data);
      await batch.commit();
    }

    cursor = snap.docs[snap.docs.length - 1].id;
    console.log(`users: scanned=${scanned} updated=${updated} skipped=${skipped} cursor=${cursor}`);
    if (snap.size < pageSize) break;
  }
  return { scanned, updated, skipped };
}

async function backfillPosts() {
  let cursor = null;
  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  for (;;) {
    let q = db.collection('posts').orderBy(FieldPath.documentId()).limit(pageSize);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;

    const writes = [];
    for (const docSnap of snap.docs) {
      scanned += 1;
      const data = docSnap.data() || {};
      const tokens = buildPostSearchTokens(data);
      if (sameSet(Array.isArray(data.searchTokens) ? data.searchTokens : [], tokens)) {
        skipped += 1;
        continue;
      }
      updated += 1;
      if (!dryRun) writes.push({ ref: docSnap.ref, data: { searchTokens: tokens } });
    }

    for (let i = 0; i < writes.length; i += 400) {
      const batch = db.batch();
      for (const w of writes.slice(i, i + 400)) batch.update(w.ref, w.data);
      await batch.commit();
    }

    cursor = snap.docs[snap.docs.length - 1].id;
    console.log(`posts: scanned=${scanned} updated=${updated} skipped=${skipped} cursor=${cursor}`);
    if (snap.size < pageSize) break;
  }
  return { scanned, updated, skipped };
}

async function main() {
  console.log(`backfill-search-tokens: project=${projectId} mode=${dryRun ? 'DRY-RUN' : 'APPLY'} only=${only}`);
  if (only === 'all' || only === 'users') console.log('users result', await backfillUsers());
  if (only === 'all' || only === 'posts') console.log('posts result', await backfillPosts());
  if (dryRun) console.log('Dry run: nothing was written. Re-run with --apply to persist.');
}

main().catch((err) => {
  console.error('backfill-search-tokens failed:', err?.message || err);
  process.exit(1);
});
