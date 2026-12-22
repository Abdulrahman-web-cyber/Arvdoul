#!/usr/bin/env node
/**
 * Backfill the discovery fields older user/post writers omitted.
 *
 * `searchService` matches `searchTokens`, `usernameLower` and
 * `displayNameLower`; an account or post written before those fields existed is
 * reachable only through the bounded directory sweep, which at real scale means
 * invisible. This recomputes the three fields in bounded document-id pages.
 *
 * Identity tokens are included only when the profile's `profileInfo` scope is
 * EVERYONE, and creator tokens only when `creatorInfo` is EVERYONE — the
 * subdocuments are scope-gated, so indexing them for a narrower scope would
 * leak what the scope hides.
 *
 * Usage (dry-run is the default; `--apply` writes):
 *   FIREBASE_PROJECT_ID=arvdoul-8057b GOOGLE_APPLICATION_CREDENTIALS=service-account.json \
 *     node scripts/backfill-search-tokens.mjs [--apply] [--page-size=200]
 */
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getFirestore, FieldPath } from 'firebase-admin/firestore';
import { buildUserSearchTokens, buildPostSearchTokens } from '../src/utils/searchTokens.js';

const args = process.argv.slice(2);
const dryRun = !args.includes('--apply');
const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
if (!projectId) {
  console.error('Refusing to run without FIREBASE_PROJECT_ID (or GCLOUD_PROJECT).');
  process.exit(1);
}
const pageSizeArg = args.find((a) => a.startsWith('--page-size='));
const pageSize = Math.min(500, Math.max(50, Number(pageSizeArg?.split('=')[1]) || 200));

if (getApps().length === 0) {
  initializeApp({ credential: applicationDefault(), projectId });
}
const db = getFirestore();

function sameTokens(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function userPatch(data, details, creator) {
  const privacy = data.privacy || {};
  const merged = {
    ...data,
    ...(details || {}),
    ...(creator || {}),
  };
  const searchTokens = buildUserSearchTokens(merged, {
    includeIdentity: privacy.profileInfo === 'EVERYONE',
    includeCreatorInfo: privacy.creatorInfo === 'EVERYONE',
  });
  const usernameLower = String(data.username || '').trim().toLowerCase();
  const displayNameLower = String(data.displayName || '').trim().toLowerCase();
  const patch = {};
  if (!sameTokens(data.searchTokens, searchTokens)) patch.searchTokens = searchTokens;
  if (data.usernameLower !== usernameLower) patch.usernameLower = usernameLower;
  if (data.displayNameLower !== displayNameLower) patch.displayNameLower = displayNameLower;
  return patch;
}

async function backfillUsers() {
  let cursor = null;
  let scanned = 0;
  let updated = 0;

  for (;;) {
    let q = db.collection('users').orderBy(FieldPath.documentId()).limit(pageSize);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;

    const ids = snap.docs.map((doc) => doc.id);
    const refs = ids.flatMap((id) => [
      db.doc(`users/${id}/profile_info/details`),
      db.doc(`users/${id}/profile_info/creator`),
    ]);
    const subdocs = refs.length ? await db.getAll(...refs) : [];
    const details = new Map();
    const creator = new Map();
    subdocs.forEach((doc) => {
      const [, uid, , section] = doc.ref.path.split('/');
      if (section === 'details') details.set(uid, doc.data() || {});
      if (section === 'creator') creator.set(uid, doc.data() || {});
    });

    let batch = db.batch();
    let pending = 0;
    for (const doc of snap.docs) {
      scanned += 1;
      const patch = userPatch(doc.data() || {}, details.get(doc.id), creator.get(doc.id));
      if (Object.keys(patch).length === 0) continue;
      updated += 1;
      if (!dryRun) {
        batch.update(doc.ref, patch);
        pending += 1;
        if (pending >= 400) {
          await batch.commit();
          batch = db.batch();
          pending = 0;
        }
      }
    }
    if (!dryRun && pending > 0) await batch.commit();
    cursor = snap.docs[snap.docs.length - 1];
    if (snap.size < pageSize) break;
  }

  return { scanned, updated };
}

async function backfillPosts() {
  let cursor = null;
  let scanned = 0;
  let updated = 0;

  for (;;) {
    let q = db.collection('posts').orderBy(FieldPath.documentId()).limit(pageSize);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;

    let batch = db.batch();
    let pending = 0;
    for (const doc of snap.docs) {
      scanned += 1;
      const data = doc.data() || {};
      const searchTokens = buildPostSearchTokens(data);
      if (sameTokens(data.searchTokens, searchTokens)) continue;
      updated += 1;
      if (!dryRun) {
        batch.update(doc.ref, { searchTokens });
        pending += 1;
        if (pending >= 400) {
          await batch.commit();
          batch = db.batch();
          pending = 0;
        }
      }
    }
    if (!dryRun && pending > 0) await batch.commit();
    cursor = snap.docs[snap.docs.length - 1];
    if (snap.size < pageSize) break;
  }

  return { scanned, updated };
}

const users = await backfillUsers();
const posts = await backfillPosts();
console.log(JSON.stringify({ dryRun, pageSize, users, posts }, null, 2));
