// functions/privacyMigration.js — PII boundary backfill + reconciliation.
//
// users/{uid} is readable by every signed-in user (feeds, search, follower
// lists) and Firestore rules cannot field-mask a readable document. Contact
// details, verification flags, Stripe identifiers AND the coin balance
// (`coins`/`lockedCoins`, N324) therefore live on users_private/{uid}, which
// only the owner and admins may read.
//
// Accounts created before the split still carry those fields on the public
// document. This module backfills them into users_private and scrubs them from
// users/{uid}. Every step is idempotent: a migrated (or clean) user is a no-op,
// so the sweep can be re-run, retried and resumed safely.
//
// Required composite index: none (paged on document id).

const admin = require('firebase-admin');
const { buildUserSearchTokens } = require('./searchTokens');
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { logger } = require('./logger');
const { assertAdmin } = require('./auth');
const { writeAudit } = require('./admin');

const db = admin.firestore();

// Must stay in step with PRIVATE_PROFILE_FIELDS in
// src/config/profileContracts.js and touchesPrivateProfileFields() in
// firestore.rules. src/__tests__/profilePiiBoundary.test.js guards the parity.
const PRIVATE_FIELDS = [
  'email',
  'phoneNumber',
  'emailVerified',
  'phoneVerified',
  'stripeCustomerId',
  'stripeAccountId',
  'stripeSubscriptionId',
  // Financial figures (N324): the authoritative balance, not world-readable.
  'coins',
  'lockedCoins',
];

// Must stay in step with IDENTITY_INFO_FIELDS in
// src/services/profileReadModel.js plus `links` in userService.
const IDENTITY_FIELDS = [
  'bio', 'location', 'locationCoordinates', 'city', 'state', 'country', 'address',
  'website', 'websiteUrl', 'tagline', 'pronouns', 'profession', 'education',
  'firstName', 'lastName', 'birthday', 'dob', 'birthDate', 'dateOfBirth',
  'birthdate', 'gender', 'links',
];

// Must stay in step with CREATOR_INFO_FIELDS in
// src/services/profileReadModel.js.
const CREATOR_FIELDS = ['creatorCategory', 'inquiriesEmail', 'tipMessage'];

const USERS = 'users';
const PRIVATE = 'users_private';
const MIGRATION_COLLECTION = 'privacy_migrations';
const CURSOR_DOC = 'system_state/privacy_migration';

const PAGE_SIZE = 200;
const MAX_USERS_PER_RUN = 2000;

function pickPrivateFields(data) {
  const out = {};
  for (const field of PRIVATE_FIELDS) {
    if (data[field] !== undefined) out[field] = data[field];
  }
  return out;
}

function pickIdentityFields(data) {
  const out = {};
  for (const field of IDENTITY_FIELDS) {
    if (data[field] !== undefined) out[field] = data[field];
  }
  return out;
}

function pickCreatorFields(data) {
  const out = {};
  for (const field of CREATOR_FIELDS) {
    if (data[field] !== undefined) out[field] = data[field];
  }
  return out;
}

/**
 * Backfill and scrub a single user. Returns what was done, so a caller can log
 * or audit the run. Safe to call concurrently: the private write is a merge and
 * the public scrub is idempotent.
 */
async function migrateUser(userId) {
  const userRef = db.collection(USERS).doc(userId);
  const privateRef = db.collection(PRIVATE).doc(userId);
  const identityRef = userRef.collection('profile_info').doc('details');
  const creatorRef = userRef.collection('profile_info').doc('creator');
  const [userSnap, privateSnap, identitySnap, creatorSnap] = await Promise.all([
    userRef.get(), privateRef.get(), identityRef.get(), creatorRef.get(),
  ]);

  if (!userSnap.exists) return { userId, status: 'missing', copied: 0, scrubbed: 0 };

  const publicData = userSnap.data() || {};
  const leaked = pickPrivateFields(publicData);
  const leakedIdentity = pickIdentityFields(publicData);
  const leakedCreator = pickCreatorFields(publicData);
  const leakedKeys = Object.keys(leaked);
  const leakedIdentityKeys = Object.keys(leakedIdentity);
  const leakedCreatorKeys = Object.keys(leakedCreator);
  const existing = privateSnap.exists ? privateSnap.data() || {} : {};
  const existingIdentity = identitySnap.exists ? identitySnap.data() || {} : {};
  const existingCreator = creatorSnap.exists ? creatorSnap.data() || {} : {};

  // Never overwrite a value already on the private/subdocument copy; only fill
  // the gaps so a newer scoped write cannot be clobbered by a stale public field.
  const toCopy = {};
  for (const [key, value] of Object.entries(leaked)) {
    if (existing[key] === undefined) toCopy[key] = value;
  }
  const identityToCopy = {};
  for (const [key, value] of Object.entries(leakedIdentity)) {
    if (existingIdentity[key] === undefined) identityToCopy[key] = value;
  }
  const creatorToCopy = {};
  for (const [key, value] of Object.entries(leakedCreator)) {
    if (existingCreator[key] === undefined) creatorToCopy[key] = value;
  }

  const copied = Object.keys(toCopy).length + Object.keys(identityToCopy).length + Object.keys(creatorToCopy).length;
  if (Object.keys(toCopy).length > 0) {
    await privateRef.set(
      { uid: userId, ...toCopy, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true },
    );
  }
  if (Object.keys(identityToCopy).length > 0) {
    await identityRef.set(
      { ...identityToCopy, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true },
    );
  }
  if (Object.keys(creatorToCopy).length > 0) {
    await creatorRef.set(
      { ...creatorToCopy, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true },
    );
  }

  let scrubbed = 0;
  if (leakedKeys.length + leakedIdentityKeys.length + leakedCreatorKeys.length > 0) {
    const deletions = {};
    for (const key of [...leakedKeys, ...leakedIdentityKeys, ...leakedCreatorKeys]) {
      deletions[key] = admin.firestore.FieldValue.delete();
    }
    // Public search tokens may have been derived from a bio/location that was
    // scoped narrower than EVERYONE. Rebuild them without identity fields so
    // the scrub does not leave the words behind on the public document.
    if ((leakedIdentityKeys.length > 0 || leakedCreatorKeys.length > 0)) {
      deletions.searchTokens = buildUserSearchTokens(publicData, {
        includeIdentity: false,
        includeCreatorInfo: (publicData.privacy?.creatorInfo || 'EVERYONE') === 'EVERYONE',
      });
    }
    await userRef.update(deletions);
    scrubbed = leakedKeys.length + leakedIdentityKeys.length + leakedCreatorKeys.length;
  }

  const status = copied > 0 || scrubbed > 0 ? 'migrated' : 'clean';
  if (status === 'migrated') {
    await db.collection(MIGRATION_COLLECTION).doc(userId).set(
      {
        userId,
        status,
        copied,
        scrubbed,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  }

  return { userId, status, copied, scrubbed };
}

/**
 * Paged sweep over users/{uid}. Resumes from a stored cursor so a large
 * collection converges across runs instead of timing out; when the cursor
 * reaches the end it resets, so newly created accounts are picked up next run.
 */
async function sweep({ maxUsers = MAX_USERS_PER_RUN } = {}) {
  const cursorRef = db.doc(CURSOR_DOC);
  const cursorSnap = await cursorRef.get();
  const lastDocId = cursorSnap.exists ? cursorSnap.data()?.lastDocId || null : null;

  let query = db.collection(USERS).orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE_SIZE);
  if (lastDocId) {
    query = query.startAfter(lastDocId);
  }

  const summary = { scanned: 0, migrated: 0, clean: 0, missing: 0, complete: false };
  let cursor = lastDocId;

  while (summary.scanned < maxUsers) {
    const snap = await query.get();
    if (snap.empty) {
      // Reached the end: restart from the top on the next run.
      summary.complete = true;
      cursor = null;
      break;
    }

    for (const docSnap of snap.docs) {
      const result = await migrateUser(docSnap.id);
      summary.scanned += 1;
      if (result.status === 'migrated') summary.migrated += 1;
      else if (result.status === 'clean') summary.clean += 1;
      else summary.missing += 1;
      if (summary.scanned >= maxUsers) break;
    }

    cursor = snap.docs[snap.docs.length - 1].id;
    if (snap.size < PAGE_SIZE) {
      summary.complete = true;
      cursor = null;
      break;
    }
    query = db.collection(USERS)
      .orderBy(admin.firestore.FieldPath.documentId())
      .startAfter(cursor)
      .limit(PAGE_SIZE);
  }

  await cursorRef.set(
    {
      lastDocId: cursor,
      lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
      lastSummary: summary,
    },
    { merge: true },
  );

  return summary;
}

// Daily reconciliation sweep. Bounded per run; idempotent, so a partial run
// simply resumes from the stored cursor.
exports.reconcilePrivacyBoundary = functions
  .runWith({ timeoutSeconds: 540, memory: '512MB' })
  .pubsub.schedule('every 24 hours')
  .onRun(async () => {
    const summary = await sweep();
    logger.info('privacy boundary sweep', summary);
    return null;
  });

// Manual backfill for an operator. Admin-only; rate limited by the caller's
// own cadence (the sweep is cheap for already-clean documents).
exports.backfillPrivacyBoundary = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  const maxUsers = Math.min(Math.max(Number(data?.maxUsers) || MAX_USERS_PER_RUN, 1), 5000);
  const summary = await sweep({ maxUsers });
  logger.info('privacy boundary backfill', { actorUid, ...summary });
  // Admin data migration: record the run in the audit trail (AGENTS.md).
  await writeAudit(actorUid, 'backfill_privacy_boundary', 'users', { maxUsers, ...summary }, 'system');
  return { success: true, ...summary };
});

exports.__test__ = { PRIVATE_FIELDS, IDENTITY_FIELDS, CREATOR_FIELDS, pickPrivateFields, pickIdentityFields, pickCreatorFields, migrateUser, sweep };
