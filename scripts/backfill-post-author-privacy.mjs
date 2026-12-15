#!/usr/bin/env node
/**
 * Backfill denormalized post author fields that older writers omitted.
 *
 * Global discovery queries `posts` with `authorIsPrivate == false`; Firestore
 * omits documents that do not carry the field, so a legacy post is invisible in
 * For You / Explore / search even though it is public. This copies the current
 * `users/{authorId}.isPrivate` (and name/photo when absent) onto each post.
 *
 * Usage (dry-run is the default; `--apply` writes):
 *   FIREBASE_PROJECT_ID=arvdoul-8057b GOOGLE_APPLICATION_CREDENTIALS=service-account.json \
 *     node scripts/backfill-post-author-privacy.mjs [--apply] [--page-size=200]
 */
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getFirestore, FieldPath } from 'firebase-admin/firestore';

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

async function run() {
  let cursor = null;
  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  for (;;) {
    let q = db.collection('posts')
      .orderBy(FieldPath.documentId())
      .limit(pageSize);
    if (cursor) q = q.startAfter(cursor);

    const snap = await q.get();
    if (snap.empty) break;

    const posts = snap.docs.map((doc) => ({ id: doc.id, ref: doc.ref, data: doc.data() || {} }));
    const authorIds = [...new Set(posts.map((p) => p.data.authorId).filter(Boolean))];
    const authors = new Map();
    if (authorIds.length) {
      const userSnaps = await db.getAll(...authorIds.map((id) => db.collection('users').doc(id)));
      for (const userSnap of userSnaps) {
        if (userSnap.exists) authors.set(userSnap.id, userSnap.data() || {});
      }
    }

    let batch = db.batch();
    let pending = 0;
    const flush = async () => {
      if (pending === 0) return;
      if (!dryRun) await batch.commit();
      updated += pending;
      batch = db.batch();
      pending = 0;
    };

    for (const post of posts) {
      const author = authors.get(post.data.authorId);
      if (!author) { skipped += 1; continue; }
      const patch = {};
      const isPrivate = author.isPrivate === true;
      if (post.data.authorIsPrivate !== isPrivate) patch.authorIsPrivate = isPrivate;
      if (!post.data.authorName && author.displayName) patch.authorName = author.displayName;
      if (!post.data.authorPhoto && author.photoURL) patch.authorPhoto = author.photoURL;
      if (Object.keys(patch).length === 0) continue;
      batch.update(post.ref, patch);
      pending += 1;
      if (pending >= 400) await flush();
    }
    await flush();

    scanned += posts.length;
    cursor = snap.docs[snap.docs.length - 1].id;
    console.log(`[backfill] scanned=${scanned} updated=${updated} skipped=${skipped}${dryRun ? ' (dry run)' : ''}`);
    if (snap.size < pageSize) break;
  }

  console.log(`[backfill] done. scanned=${scanned} updated=${updated} skipped=${skipped}${dryRun ? ' (dry run)' : ''}`);
}

run().catch((err) => {
  console.error('[backfill] failed', err);
  process.exitCode = 1;
});
