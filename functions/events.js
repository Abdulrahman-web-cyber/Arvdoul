// functions/events.js — server-authoritative event participation.
//
// `events/{id}` keeps attendees as a MAP keyed by uid:
//   attendees: { [uid]: { status, ticketTier, registeredAt, checkedInAt } }
// plus derived counters (`stats.attendeeCount`, `stats.waitlistCount`).
//
// The rule lets only the organizer update the event document, which is correct
// for settings — but registration, cancellation, check-in and feedback are
// inherently cross-user. Before this module the client wrote the document
// directly for all of them, so the rule denied every one: "Register" did
// nothing (no attendee, no counter), and the feedback path wrote `event_feedback`
// (allowed) then failed to update the average (denied), leaving the score stale.
//
// These callables resolve the caller's identity server-side, apply the attendee
// patch with the Admin SDK (bypassing rules) and keep the counters and the
// waitlist promotion consistent. The organizer-only create/update/delete paths
// stay client-side; their rules already key on `organizerId`.

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext } = require('./auth');
const { awardXpSafe } = require('./xpAward');
const { writeNotification } = require('./notificationWriter');
const { log } = require('./logger');

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

function httpError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function loadEventRef(eventId) {
  if (!eventId || typeof eventId !== 'string') {
    throw httpError('invalid-argument', 'An eventId is required.');
  }
  return db.doc(`events/${eventId}`);
}

async function requireEvent(eventId) {
  const ref = loadEventRef(eventId);
  const snap = await ref.get();
  if (!snap.exists) throw httpError('not-found', 'Event not found.');
  return { ref, data: snap.data() };
}

/** True when the event accepts new registrations. */
function isOpenForRegistration(event) {
  if (event.status === 'draft' || event.status === 'cancelled' || event.status === 'archived') return false;
  if (event.endDate) {
    const end = event.endDate.toDate ? event.endDate.toDate() : new Date(event.endDate);
    if (Number.isFinite(end.getTime()) && end.getTime() < Date.now()) return false;
  }
  return true;
}

/**
 * Promotes the oldest waitlisted attendee to `registered`. Returns the uid.
 *
 * Runs in a transaction and re-checks capacity/status inside it. The previous
 * read-then-update implementation let two concurrent cancellations promote the
 * same person (double counters) and promoted into a full or cancelled event.
 */
async function promoteNextWaitlisted(ref) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const event = snap.data() || {};
    if (!isOpenForRegistration(event)) return null;

    const capacity = Number(event.capacity) || 0;
    const registered = Number(event.stats?.attendeeCount) || 0;
    if (capacity > 0 && registered >= capacity) return null;

    const next = Object.entries(event.attendees || {})
      .filter(([, a]) => a && a.status === 'waitlisted')
      .sort((a, b) => (a[1].registeredAt?.seconds || 0) - (b[1].registeredAt?.seconds || 0))[0];
    if (!next) return null;

    const [uid] = next;
    tx.update(ref, {
      [`attendees.${uid}.status`]: 'registered',
      'stats.waitlistCount': FieldValue.increment(-1),
      'stats.attendeeCount': FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.doc(`users/${uid}`), {
      attendingEvents: FieldValue.arrayUnion(snap.id),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return uid;
  });
}

/**
 * The caller's own event registrations, served server-side.
 *
 * The client list query (`where('attendees.<uid>.status','in',[...])`) cannot
 * prove the `events` read rule's organizer/attendee predicate — rules are not
 * filters — so the read rule had to stay a bare `isSignedIn()` and any
 * signed-in client could read a `draft` event by id (N266). Serving the list
 * here lets the rule gate the read on `organizerId == uid()` / `attendees[uid]`
 * while the caller's own registrations (including drafts they organized or
 * registered for) still resolve.
 */
exports.getUserEventRegistrations = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getUserEventRegistrations', 30, 60000);

  // No `orderBy` here: the filter is on a per-uid map field
  // (`attendees.<uid>.status`), whose composite index cannot be pre-declared,
  // and a filter+orderBy combination would need one. The bounded window is
  // sorted in memory instead.
  const snap = await db.collection('events')
    .where(`attendees.${uid}.status`, 'in', ['registered', 'waitlisted', 'checked_in'])
    .limit(100)
    .get();

  const toMillis = (v) => (v?.toMillis ? v.toMillis() : (v?.seconds ? v.seconds * 1000 : 0));
  const events = snap.docs
    .map((d) => {
      const data = d.data() || {};
      return {
        id: d.id,
        title: data.title || null,
        status: data.status || null,
        startDate: data.startDate || null,
        endDate: data.endDate || null,
        timezone: data.timezone || null,
        location: data.location || null,
        communityId: data.communityId || null,
        coverImage: data.coverImage || null,
        organizerId: data.organizerId || null,
        attendeeStatus: data.attendees?.[uid]?.status || null,
      };
    })
    .sort((a, b) => toMillis(a.startDate) - toMillis(b.startDate));
  return { events };
});

exports.registerForEvent = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'registerForEvent', 30, 60000);

  const { eventId, ticketTier = 'general', status: requestedRsvp = 'going' } = data || {};
  const isInterestedRequest = requestedRsvp === 'interested';
  const ref = loadEventRef(eventId);

  // Capacity, counter and attendee mutation must be one atomic decision.
  // A read-then-update let two concurrent registrations both take the last seat.
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('not-found', 'Event not found.');
    const event = snap.data() || {};
    if (!isOpenForRegistration(event)) throw httpError('failed-precondition', 'This event is not open for registration.');

    const existing = event.attendees?.[uid] || null;
    const existingStatus = existing?.status || null;
    const holdsSeat = existingStatus === 'registered' || existingStatus === 'checked_in' || existingStatus === 'waitlisted';
    if (isInterestedRequest && holdsSeat) {
      throw httpError('failed-precondition', 'Cancel your registration before changing it to interested.');
    }
    if (!isInterestedRequest && holdsSeat) {
      throw httpError('already-exists', 'You are already registered for this event.');
    }
    if (isInterestedRequest && existingStatus === 'interested') {
      return { status: 'interested', wasRegistered: false, changed: false };
    }

    let status;
    if (isInterestedRequest) {
      status = 'interested';
    } else {
      const capacity = Number(event.capacity) || 0;
      const registered = Number(event.stats?.attendeeCount) || 0;
      status = capacity > 0 && registered >= capacity ? 'waitlisted' : 'registered';
    }

    const updatePatch = {
      [`attendees.${uid}`]: {
        status,
        ticketTier: typeof ticketTier === 'string' ? ticketTier : 'general',
        registeredAt: FieldValue.serverTimestamp(),
        checkedInAt: null,
      },
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (existingStatus === 'interested' && status !== 'interested') {
      updatePatch['stats.interestedCount'] = FieldValue.increment(-1);
    } else if (existingStatus !== 'interested' && status === 'interested') {
      updatePatch['stats.interestedCount'] = FieldValue.increment(1);
    }

    const wasRegistered = existingStatus === 'registered' || existingStatus === 'checked_in';
    const wasWaitlisted = existingStatus === 'waitlisted';
    if (!wasRegistered && status === 'registered') {
      updatePatch['stats.attendeeCount'] = FieldValue.increment(1);
    } else if (wasRegistered && status !== 'registered') {
      updatePatch['stats.attendeeCount'] = FieldValue.increment(-1);
    }
    if (!wasWaitlisted && status === 'waitlisted') {
      updatePatch['stats.waitlistCount'] = FieldValue.increment(1);
    } else if (wasWaitlisted && status !== 'waitlisted') {
      updatePatch['stats.waitlistCount'] = FieldValue.increment(-1);
    }

    tx.update(ref, updatePatch);
    tx.set(db.doc(`users/${uid}`), {
      attendingEvents: status === 'registered' || status === 'waitlisted'
        ? FieldValue.arrayUnion(eventId)
        : FieldValue.arrayRemove(eventId),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { status, wasRegistered, changed: true };
  });

  if (outcome.wasRegistered && outcome.status !== 'registered') {
    await promoteNextWaitlisted(ref);
  }
  if (outcome.status === 'registered' && outcome.changed && !outcome.wasRegistered) {
    await awardXpSafe(uid, 'event_rsvp', { source: eventId });
  }
  return { success: true, status: outcome.status };
});

exports.cancelEventRegistration = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'cancelEventRegistration', 30, 60000);

  const { eventId } = data || {};
  const ref = loadEventRef(eventId);

  const wasRegistered = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('not-found', 'Event not found.');
    const event = snap.data() || {};
    const registration = event.attendees?.[uid];
    if (!registration) throw httpError('failed-precondition', 'You are not registered for this event.');

    const heldSeat = registration.status === 'registered' || registration.status === 'checked_in';
    const wasWaitlisted = registration.status === 'waitlisted';
    const wasInterested = registration.status === 'interested';

    const patch = { [`attendees.${uid}`]: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() };
    if (heldSeat) patch['stats.attendeeCount'] = FieldValue.increment(-1);
    if (wasWaitlisted) patch['stats.waitlistCount'] = FieldValue.increment(-1);
    if (wasInterested) patch['stats.interestedCount'] = FieldValue.increment(-1);
    tx.update(ref, patch);
    tx.set(db.doc(`users/${uid}`), {
      attendingEvents: FieldValue.arrayRemove(eventId),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return heldSeat;
  });

  // A freed seat promotes the next person in line.
  if (wasRegistered) {
    await promoteNextWaitlisted(ref);
  }
  return { success: true };
});

exports.checkInEventAttendee = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'checkInEventAttendee', 120, 60000);

  const { eventId, attendeeId } = data || {};
  const { ref, data: event } = await requireEvent(eventId);
  if (event.organizerId !== uid) throw httpError('permission-denied', 'Only the organizer can check in attendees.');
  const attendee = event.attendees?.[attendeeId];
  if (!attendee) throw httpError('not-found', 'That user is not registered for this event.');
  if (attendee.status === 'checked_in') return { success: true, alreadyCheckedIn: true };
  if (attendee.status !== 'registered') {
    throw httpError('failed-precondition', 'Only a registered attendee can be checked in.');
  }

  await ref.update({
    [`attendees.${attendeeId}.checkedInAt`]: FieldValue.serverTimestamp(),
    [`attendees.${attendeeId}.status`]: 'checked_in',
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { success: true };
});

exports.promoteEventWaitlist = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'promoteEventWaitlist', 30, 60000);

  const { eventId } = data || {};
  const { ref, data: event } = await requireEvent(eventId);
  if (event.organizerId !== uid) throw httpError('permission-denied', 'Only the organizer can promote the waitlist.');
  const promoted = await promoteNextWaitlisted(ref);
  return { success: true, promotedUserId: promoted };
});

// Placeholder handles/names the client's read model rejects; mirrored here so a
// roster never surfaces a generated `user_xxxxxx` handle or a "Creator" stand-in.
const PLACEHOLDER_NAMES = new Set([
  'user', 'creator', 'unknown', 'anonymous', 'arvdoul user', 'citizen', 'guest', 'null', 'undefined',
]);
const cleanString = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const isPlaceholder = (value) => {
  const cleaned = cleanString(value);
  return cleaned !== null && (PLACEHOLDER_NAMES.has(cleaned.toLowerCase()) || /^user_[0-9a-f]{4,}$/i.test(cleaned));
};

/**
 * The attendee roster for an event, resolved server-side.
 *
 * `events/{id}.attendees` stores only `{ status, ticketTier, registeredAt,
 * checkedInAt }` per uid — no display name — so the client rendered a
 * fabricated "User" placeholder for every attendee (and lost the real identity
 * entirely). The roster is served here so the caller gets the real, projected
 * `displayName`/`username`/`photoURL` from `users/{uid}`, never a stand-in.
 * Non-attendees receive an empty roster; statuses/counters stay visible to any
 * signed-in viewer (they are event metadata, not personal data).
 */
// Organizer broadcast to the people who actually hold a spot. The client used
// to fan out one `sendNotification` callable per attendee (N callables for one
// action, and a non-organizer could do it too); the roster is capped at the same
// 200 the roster read uses.
const EVENT_NOTIFY_MAX = 200;

exports.notifyEventAttendees = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'notifyEventAttendees', 3, 3600000);

  const { eventId } = data || {};
  const title = typeof data?.title === 'string' ? data.title.trim().slice(0, 120) : '';
  const message = typeof data?.message === 'string' ? data.message.trim().slice(0, 500) : '';
  if (!title || !message) throw httpError('invalid-argument', 'A title and a message are required.');

  const { data: event } = await requireEvent(eventId);
  if (event.organizerId !== uid) {
    throw httpError('permission-denied', 'Only the organizer can notify attendees.');
  }
  const attendees = event.attendees || {};
  const recipientIds = Object.entries(attendees)
    .filter(([, a]) => a && a.status !== 'waitlisted' && a.status !== 'cancelled' && a.status !== 'interested')
    .map(([id]) => id)
    .slice(0, EVENT_NOTIFY_MAX);

  let notified = 0;
  for (let i = 0; i < recipientIds.length; i += 20) {
    const chunk = recipientIds.slice(i, i + 20);
    const results = await Promise.all(chunk.map((recipientId) => writeNotification(recipientId, {
      type: 'event_update',
      title,
      message,
      senderId: uid,
      senderName: event.organizerName || 'Event organizer',
      actionUrl: `/event/${eventId}`,
      metadata: { eventId },
    }).then(() => true).catch((err) => {
      log('WARN', 'event attendee notification failed', { recipientId, eventId, error: err.message });
      return false;
    })));
    notified += results.filter(Boolean).length;
  }

  return {
    success: true,
    notified,
    capped: Object.keys(attendees).length > EVENT_NOTIFY_MAX,
  };
});

exports.getEventAttendees = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getEventAttendees', 60, 60000);

  const { eventId, includeWaitlist = false } = data || {};
  const { data: event } = await requireEvent(eventId);

  const attendees = event.attendees || {};
  const viewerIsOrganizer = event.organizerId === uid;
  const viewerIsAttendee = Boolean(attendees[uid]);
  if (!viewerIsOrganizer && !viewerIsAttendee) {
    return { attendees: [] };
  }

  const entries = Object.entries(attendees)
    .filter(([, a]) => a && a.status !== 'interested' && (includeWaitlist || a.status !== 'waitlisted'))
    .slice(0, 200);
  const uids = entries.map(([id]) => id);

  const profiles = new Map();
  for (let i = 0; i < uids.length; i += 30) {
    const chunk = uids.slice(i, i + 30);
    const snap = await db.collection('users').where(admin.firestore.FieldPath.documentId(), 'in', chunk).get();
    snap.forEach((d) => profiles.set(d.id, d.data()));
  }

  const roster = entries.map(([id, a]) => {
    const profile = profiles.get(id) || {};
    const displayName = cleanString(profile.displayName) || cleanString(profile.name);
    const username = cleanString(profile.username);
    return {
      id,
      status: a.status || null,
      ticketTier: a.ticketTier || null,
      checkedInAt: a.checkedInAt || null,
      displayName: isPlaceholder(displayName) ? null : displayName,
      username: isPlaceholder(username) ? null : username,
      photoURL: cleanString(profile.photoURL),
      isVerified: profile.isVerified === true,
    };
  });

  return { attendees: roster };
});

exports.submitEventFeedback = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'submitEventFeedback', 10, 60000);

  const { eventId, rating, comment = '' } = data || {};
  const numeric = Number(rating);
  if (!Number.isFinite(numeric) || numeric < 1 || numeric > 5) {
    throw httpError('invalid-argument', 'Rating must be between 1 and 5.');
  }
  const { ref, data: event } = await requireEvent(eventId);
  const attendeeStatus = event.attendees?.[uid]?.status;
  if (attendeeStatus !== 'registered' && attendeeStatus !== 'checked_in') {
    throw httpError('failed-precondition', 'You must be registered to submit feedback.');
  }

  const feedbackId = `event_${eventId}_${uid}`;
  const feedbackRef = db.doc(`event_feedback/${feedbackId}`);

  // One transaction: two rapid submits used to read the same `previous` rating
  // and apply the delta twice, skewing the average. The fresh event read also
  // prevents a stale aggregate write.
  const feedbackScore = await db.runTransaction(async (tx) => {
    const [feedbackSnap, eventSnap] = await Promise.all([tx.get(feedbackRef), tx.get(ref)]);
    const previous = feedbackSnap.exists ? Number(feedbackSnap.data().rating) || 0 : 0;
    const stats = eventSnap.data()?.stats || {};
    const previousCount = Number(stats.feedbackCount) || 0;
    const previousSum = Number(stats.feedbackSum) || 0;
    const nextCount = previousCount + (feedbackSnap.exists ? 0 : 1);
    const nextSum = previousSum - previous + numeric;
    const nextScore = nextCount > 0 ? nextSum / nextCount : 0;

    tx.set(feedbackRef, {
      eventId,
      userId: uid,
      rating: numeric,
      comment: typeof comment === 'string' ? comment.slice(0, 1000) : '',
      createdAt: feedbackSnap.exists ? feedbackSnap.data().createdAt : FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.update(ref, {
      'stats.feedbackSum': nextSum,
      'stats.feedbackCount': nextCount,
      'stats.feedbackScore': nextScore,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return nextScore;
  });
  return { success: true, feedbackScore };
});
