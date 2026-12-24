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

const crypto = require('crypto');
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext, checkIsAdmin } = require('./auth');
const { awardXpSafe } = require('./xpAward');
const { writeNotification } = require('./notificationWriter');
const { log } = require('./logger');
const { settlePurchasedGift } = require('./creatorFinance');
const { isFlagEnabled } = require('./featureFlags');
const { readCoinBalance, writeCoinBalance } = require('./coinBalance');
const { COINS_PER_DOLLAR } = require('./levelConfig.cjs');
const { callableOptions } = require('./callableOptions');
const { readMutualBlockIds, readAllEdgeIds } = require('./graphHelpers');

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

function resolveEventTierPricing(event, requestedTier) {
  const tiers = Array.isArray(event?.tickets?.tiers) ? event.tickets.tiers : [];
  const normalizedReq = typeof requestedTier === 'string' ? requestedTier.trim().toLowerCase() : '';
  let matchedTierIndex = tiers.findIndex(
    (t) =>
      (t?.id && String(t.id).toLowerCase() === normalizedReq) ||
      String(t?.name || '').trim().toLowerCase() === normalizedReq
  );
  if (matchedTierIndex < 0 && tiers.length === 1 && (!normalizedReq || normalizedReq === 'general')) {
    matchedTierIndex = 0;
  }
  const matchedTier = matchedTierIndex >= 0 ? tiers[matchedTierIndex] : null;
  const tierName = matchedTier?.name || (typeof requestedTier === 'string' && requestedTier.trim() ? requestedTier.trim() : 'General');
  // A paid event with declared tiers must resolve to one of them. Treating an
  // unknown/omitted tier as free let a caller register for a paid event at 0
  // coins (the previous `!matchedTier` branch did exactly that).
  if (event?.tickets?.isFree !== true && tiers.length > 0 && !matchedTier) {
    throw httpError(
      'invalid-argument',
      normalizedReq ? `Unknown ticket tier "${requestedTier}".` : 'A ticket tier is required for this event.'
    );
  }
  if (event?.tickets?.isFree === true || !matchedTier) {
    return { tierName, priceCoins: 0, matchedTier: matchedTier || null, matchedTierIndex };
  }
  const explicitCoins = Number(matchedTier.priceCoins || 0);
  const usdPrice = Number(matchedTier.price || 0);
  const priceCoins = explicitCoins > 0
    ? Math.round(explicitCoins)
    : (usdPrice > 0 ? Math.round(usdPrice * COINS_PER_DOLLAR) : 0);
  return { tierName, priceCoins: Math.max(0, priceCoins), matchedTier, matchedTierIndex };
}

function toMillisSafe(val) {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Count seats from the attendee map. `stats.attendeeCount` is a denormalised
 * mirror; trusting it for capacity lets a drifted counter overfill an event.
 */
function countRegisteredSeats(event) {
  return Object.values(event?.attendees || {}).filter(
    (attendee) => attendee && (attendee.status === 'registered' || attendee.status === 'checked_in')
  ).length;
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
  const paidEventsEnabled = await isFlagEnabled('monetization.paid_events');
  let promotionContext = null;
  const promotedUid = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const event = snap.data() || {};
    if (!isOpenForRegistration(event)) return null;

    const capacity = Number(event.capacity) || 0;
    const registered = countRegisteredSeats(event);
    if (capacity > 0 && registered >= capacity) return null;

    const candidates = Object.entries(event.attendees || {})
      .filter(([, a]) => a && a.status === 'waitlisted')
      .sort((a, b) => (a[1].registeredAt?.seconds || 0) - (b[1].registeredAt?.seconds || 0));

    // Promote the oldest waitlisted attendee whose tier can actually be
    // fulfilled. A paid tier on a disabled flag, an unknown tier or a sold-out
    // tier must not become a free/oversold seat for the next person in line.
    let selected = null;
    for (const [candidateUid, attendee] of candidates) {
      let pricing;
      try {
        pricing = resolveEventTierPricing(event, attendee?.ticketTier);
      } catch {
        // A legacy waitlist entry with a removed tier must not block every
        // later candidate from being promoted.
        continue;
      }
      const requiresPayment = pricing.priceCoins > 0 && candidateUid !== event.organizerId;
      if (requiresPayment && !paidEventsEnabled) continue;
      if (
        pricing.matchedTier &&
        Number(pricing.matchedTier.quantity) > 0 &&
        Number(pricing.matchedTier.soldCount || 0) >= Number(pricing.matchedTier.quantity)
      ) continue;
      // A waitlisted paid seat is charged when it opens. If the candidate
      // cannot pay, skip them instead of aborting the promotion (which left
      // every later waitlisted user stuck behind them).
      if (requiresPayment) {
        const balance = await readCoinBalance(tx, candidateUid, { fallbackToPublic: true });
        if (Number(balance?.coins || 0) < pricing.priceCoins) continue;
      }
      selected = { uid: candidateUid, ...pricing };
      break;
    }
    if (!selected) return null;

    const { uid, tierName, priceCoins, matchedTierIndex } = selected;
    const requiresPayment = priceCoins > 0 && uid !== event.organizerId;

    const patch = {
      [`attendees.${uid}.status`]: 'registered',
      'stats.waitlistCount': FieldValue.increment(-1),
      'stats.attendeeCount': FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (matchedTierIndex >= 0 && Array.isArray(event.tickets?.tiers)) {
      patch['tickets.tiers'] = event.tickets.tiers.map((tier, idx) =>
        idx === matchedTierIndex
          ? { ...tier, soldCount: Math.max(0, Number(tier?.soldCount || 0)) + 1 }
          : tier
      );
    }

    if (requiresPayment) {
      if (!event.organizerId) return null;
      const ticketRef = db.collection('event_tickets').doc(`${snap.id}_${uid}`);
      const idempotencyKey = `evt_waitlist_${snap.id}_${uid}`;
      const settlement = await settlePurchasedGift(tx, {
        senderUid: uid,
        recipientUid: event.organizerId,
        coinUnits: priceCoins,
        sourceType: 'event_ticket',
        sourceId: ticketRef.id,
        idempotencyKey,
        metadata: {
          eventId: snap.id,
          eventTitle: String(event.title || '').slice(0, 120),
          ticketTier: tierName,
          promotedFromWaitlist: true,
        },
      });
      const ticketCode = `ARV-${String(snap.id).slice(0, 4).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      tx.set(ticketRef, {
        ticketId: ticketRef.id,
        ticketCode,
        eventId: snap.id,
        eventTitle: event.title || 'Event',
        organizerId: event.organizerId,
        userId: uid,
        tierName,
        coinsPaid: priceCoins,
        eligibleValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        // Exact purchased lots the ticket consumed. A refund must return the
        // units to these lots, or the wallet credit is unbacked (unspendable).
        coinAllocations: settlement.allocations || [],
        status: 'active',
        idempotencyKey,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      patch[`attendees.${uid}.ticketTier`] = tierName;
      patch[`attendees.${uid}.ticketId`] = ticketRef.id;
      patch[`attendees.${uid}.ticketCode`] = ticketCode;
      patch[`attendees.${uid}.coinsPaid`] = priceCoins;
      patch[`attendees.${uid}.paymentStatus`] = 'paid';
    }

    tx.update(ref, patch);
    tx.set(db.doc(`users/${uid}`), {
      attendingEvents: FieldValue.arrayUnion(snap.id),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    promotionContext = {
      uid,
      eventId: snap.id,
      eventTitle: event.title || 'Event',
      priceCoins,
      organizerId: event.organizerId || null,
    };
    return uid;
  });

  if (promotedUid && promotionContext) {
    const paidNote = promotionContext.priceCoins > 0
      ? ` ${promotionContext.priceCoins} coins were debited for your ticket.`
      : '';
    await writeNotification(promotedUid, {
      type: 'event_update',
      title: 'You are off the waitlist',
      message: `A spot opened for "${promotionContext.eventTitle}". You are now registered.${paidNote}`,
      senderId: promotionContext.organizerId,
      actionUrl: `/event/${promotionContext.eventId}`,
      metadata: { eventId: promotionContext.eventId, promotedFromWaitlist: true },
    }).catch((err) => {
      log('WARN', 'waitlist promotion notification failed', {
        eventId: promotionContext.eventId,
        userId: promotedUid,
        error: err.message,
      });
    });
  }

  return promotedUid;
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
exports.getUserEventRegistrations = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getUserEventRegistrations', 30, 60000);

  // No `orderBy` here: the filter is on a per-uid map field
  // (`attendees.<uid>.status`), whose composite index cannot be pre-declared,
  // and a filter+orderBy combination would need one. The bounded window is
  // sorted in memory instead.
  const [snap, blockedIds, mutedIds] = await Promise.all([
    db.collection('events')
      .where(`attendees.${uid}.status`, 'in', ['registered', 'waitlisted', 'checked_in'])
      .limit(100)
      .get(),
    readMutualBlockIds(uid),
    readAllEdgeIds('mutes', 'muterId', 'mutedId', uid),
  ]);
  const hiddenIds = new Set([...blockedIds, ...mutedIds]);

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
    .filter((event) => !event.organizerId || event.organizerId === uid || !hiddenIds.has(event.organizerId))
    .sort((a, b) => toMillis(a.startDate) - toMillis(b.startDate));
  return { events };
});

exports.registerForEvent = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'registerForEvent', 30, 60000);

  const {
    eventId,
    ticketTier = 'general',
    status: requestedRsvp = 'going',
    idempotencyKey = null,
  } = data || {};
  const isInterestedRequest = requestedRsvp === 'interested';
  const ref = loadEventRef(eventId);
  // A blocked/blocked-by or muted organizer's event is not a surface the
  // viewer may act on by direct id. Check before the money transaction.
  const preSnap = await ref.get();
  if (!preSnap.exists) throw httpError('not-found', 'Event not found.');
  const organizerId = preSnap.data()?.organizerId;
  if (organizerId && organizerId !== uid) {
    const [blockedIds, mutedIds] = await Promise.all([
      readMutualBlockIds(uid),
      readAllEdgeIds('mutes', 'muterId', 'mutedId', uid),
    ]);
    if (blockedIds.has(organizerId) || mutedIds.has(organizerId)) {
      throw httpError('not-found', 'Event not found.');
    }
  }
  const paidEventsEnabled = await isFlagEnabled('monetization.paid_events');
  const cleanIdemKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
    ? idempotencyKey.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)
    : `evt_tkt_${eventId}_${uid}_${Date.now()}`;

  // Capacity, counter, purchased-coin settlement and attendee mutation run inside
  // one atomic transaction (all reads before writes).
  const outcome = await db.runTransaction(async (tx) => {
    const ticketRef = db.collection('event_tickets').doc(`${eventId}_${uid}`);
    const [snap, ticketSnap] = await Promise.all([tx.get(ref), tx.get(ticketRef)]);
    if (!snap.exists) throw httpError('not-found', 'Event not found.');
    const event = snap.data() || {};
    if (!isOpenForRegistration(event)) throw httpError('failed-precondition', 'This event is not open for registration.');

    const existing = event.attendees?.[uid] || null;
    const existingStatus = existing?.status || null;
    const holdsSeat = existingStatus === 'registered' || existingStatus === 'checked_in' || existingStatus === 'waitlisted';

    if (ticketSnap.exists && ticketSnap.data()?.idempotencyKey === cleanIdemKey) {
      const tData = ticketSnap.data();
      return {
        status: existingStatus || 'registered',
        wasRegistered: true,
        changed: false,
        duplicate: true,
        ticket: { id: ticketSnap.id, ...tData },
      };
    }

    if (isInterestedRequest && holdsSeat) {
      throw httpError('failed-precondition', 'Cancel your registration before changing it to interested.');
    }
    if (!isInterestedRequest && holdsSeat) {
      throw httpError('already-exists', 'You are already registered for this event.');
    }
    if (isInterestedRequest && existingStatus === 'interested') {
      return { status: 'interested', wasRegistered: false, changed: false, ticket: null };
    }

    let status;
    if (isInterestedRequest) {
      status = 'interested';
    } else {
      const capacity = Number(event.capacity) || 0;
      const registered = countRegisteredSeats(event);
      status = capacity > 0 && registered >= capacity ? 'waitlisted' : 'registered';
    }

    // An "interested" RSVP does not buy a seat, so it must not be forced to
    // resolve a paid tier (a paid multi-tier event with no tier selected would
    // otherwise reject the interest action).
    const { tierName, priceCoins, matchedTier, matchedTierIndex } = isInterestedRequest
      ? { tierName: 'General', priceCoins: 0, matchedTier: null, matchedTierIndex: -1 }
      : resolveEventTierPricing(event, ticketTier);
    const tiers = Array.isArray(event?.tickets?.tiers) ? event.tickets.tiers : [];
    // A tiered paid event must resolve the requested tier; otherwise an unknown
    // label falls through as price 0 and registers for free.
    if (
      !isInterestedRequest &&
      event?.tickets?.isFree !== true &&
      tiers.length > 0 &&
      matchedTierIndex < 0
    ) {
      throw httpError('invalid-argument', 'Select a valid ticket tier for this event.');
    }
    if (
      !isInterestedRequest &&
      status === 'registered' &&
      matchedTier &&
      Number(matchedTier.quantity) > 0 &&
      Number(matchedTier.soldCount || 0) >= Number(matchedTier.quantity)
    ) {
      throw httpError('failed-precondition', `The "${tierName}" ticket tier is sold out.`);
    }
    const requiresPaidCheckout =
      !isInterestedRequest &&
      status === 'registered' &&
      priceCoins > 0 &&
      uid !== event.organizerId;

    if (requiresPaidCheckout) {
      if (!paidEventsEnabled) {
        throw httpError('unavailable', 'Paid event ticketing is temporarily disabled.');
      }
      if (!event.organizerId) {
        throw httpError('failed-precondition', 'Event organizer missing for paid ticket settlement.');
      }
      if (ticketSnap.exists && ticketSnap.data()?.status === 'active') {
        throw httpError('already-exists', 'You already hold an active ticket for this event.');
      }
    }

    let settlement = null;
    let ticketPayload = null;
    if (requiresPaidCheckout) {
      settlement = await settlePurchasedGift(tx, {
        senderUid: uid,
        recipientUid: event.organizerId,
        coinUnits: priceCoins,
        sourceType: 'event_ticket',
        sourceId: ticketRef.id,
        idempotencyKey: cleanIdemKey,
        metadata: {
          eventId,
          eventTitle: String(event.title || '').slice(0, 120),
          ticketTier: tierName,
        },
      });
      const ticketCode = `ARV-${String(eventId).slice(0, 4).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      ticketPayload = {
        ticketId: ticketRef.id,
        ticketCode,
        eventId,
        eventTitle: event.title || 'Event',
        organizerId: event.organizerId,
        userId: uid,
        tierName,
        coinsPaid: priceCoins,
        eligibleValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        // Exact purchased lots the ticket consumed. A refund must return the
        // units to these lots, or the wallet credit is unbacked (unspendable).
        coinAllocations: settlement.allocations || [],
        status: 'active',
        idempotencyKey: cleanIdemKey,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      tx.set(ticketRef, ticketPayload);
    }

    const updatePatch = {
      [`attendees.${uid}`]: {
        status,
        ticketTier: tierName,
        registeredAt: FieldValue.serverTimestamp(),
        checkedInAt: null,
        ...(ticketPayload ? { ticketId: ticketRef.id, ticketCode: ticketPayload.ticketCode, coinsPaid: priceCoins, paymentStatus: 'paid' } : {}),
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
      if (matchedTierIndex >= 0 && Array.isArray(event.tickets?.tiers)) {
        const nextTiers = event.tickets.tiers.map((t, idx) =>
          idx === matchedTierIndex
            ? { ...t, soldCount: Math.max(0, Number(t?.soldCount || 0)) + 1 }
            : t
        );
        updatePatch['tickets.tiers'] = nextTiers;
      }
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

    return {
      status,
      wasRegistered,
      changed: true,
      duplicate: false,
      organizerId: event.organizerId || null,
      eventTitle: event.title || 'Event',
      ticket: ticketPayload ? { id: ticketRef.id, ...ticketPayload } : null,
    };
  });

  // Only a real seat release should promote the waitlist. A duplicate retry
  // reports the prior status and must not move someone else into a seat.
  if (outcome.changed && outcome.wasRegistered && outcome.status !== 'registered') {
    await promoteNextWaitlisted(ref);
  }
  if (outcome.status === 'registered' && outcome.changed && !outcome.wasRegistered) {
    await awardXpSafe(uid, 'event_rsvp', { source: eventId });
    if (outcome.ticket && outcome.organizerId && outcome.organizerId !== uid) {
      await writeNotification(outcome.organizerId, {
        type: 'event_update',
        title: 'Paid Event Ticket Sold',
        message: `A ${outcome.ticket.tierName} ticket (${outcome.ticket.coinsPaid} coins) was purchased for "${outcome.eventTitle}".`,
        senderId: uid,
        actionUrl: `/event/${eventId}`,
        metadata: { eventId, ticketId: outcome.ticket.id },
      }).catch((err) => {
        log('WARN', 'event organizer ticket notification failed', {
          eventId,
          organizerId: outcome.organizerId,
          error: err.message,
        });
      });
    }
  }
  return {
    success: true,
    status: outcome.status,
    duplicate: Boolean(outcome.duplicate),
    ticket: outcome.ticket,
  };
});

async function executeTicketRefund({ ticketId, callerUid, callerIsAdmin = false, reason = 'requested_by_user' }) {
  const ticketRef = db.collection('event_tickets').doc(ticketId);
  const outcome = await db.runTransaction(async (tx) => {
    const ticketSnap = await tx.get(ticketRef);
    if (!ticketSnap.exists) {
      throw httpError('not-found', 'Event ticket not found.');
    }
    const ticket = ticketSnap.data() || {};
    if (ticket.status === 'refunded') {
      return { alreadyRefunded: true, ticketId, eventId: ticket.eventId, wasSeat: false };
    }
    if (ticket.status !== 'active') {
      throw httpError('failed-precondition', `Ticket cannot be refunded from status "${ticket.status}".`);
    }

    const isOwner = ticket.userId === callerUid;
    const isOrganizer = ticket.organizerId === callerUid;
    if (!isOwner && !isOrganizer && !callerIsAdmin) {
      throw httpError('permission-denied', 'You are not authorized to refund this ticket.');
    }

    const eventRef = db.doc(`events/${ticket.eventId}`);
    const eventSnap = await tx.get(eventRef);
    const eventData = eventSnap.exists ? (eventSnap.data() || {}) : {};
    const startMs = toMillisSafe(eventData.startDate);
    if (!callerIsAdmin && !isOrganizer && eventData.status !== 'cancelled' && startMs > 0 && startMs <= Date.now()) {
      throw httpError('failed-precondition', 'Self-service ticket refunds close once the event starts.');
    }

    const attendeeBal = await readCoinBalance(tx, ticket.userId, { fallbackToPublic: true });
    const earningsSnap = await tx.get(
      db.collection('creator_earnings_ledger')
        .where('sourceType', '==', 'event_ticket')
        .where('sourceId', '==', ticketRef.id)
        .limit(5)
    );
    const creatorBalRef = db.collection('creator_balances').doc(ticket.organizerId);
    const creatorBalSnap = await tx.get(creatorBalRef);

    const coinsPaid = Math.max(0, Math.round(Number(ticket.coinsPaid) || 0));
    const creatorShareMinor = Math.max(0, Math.round(Number(ticket.creatorEarningsMinor) || 0));
    const eligibleValueMinor = Math.max(0, Math.round(Number(ticket.eligibleValueMinor) || 0));
    const now = FieldValue.serverTimestamp();

    // Read every backing lot before the first write. A ticket refund must put
    // the coins back into the SAME purchase allocation; otherwise the wallet
    // grows while the lot stays spent and the returned coins are unspendable.
    const storedAllocations = Array.isArray(ticket.coinAllocations)
      ? ticket.coinAllocations
        .map((a) => ({
          allocationId: a && a.allocationId ? String(a.allocationId) : '',
          coins: Math.max(0, Math.round(Number(a?.coins) || 0)),
          valueMinor: Math.max(0, Math.round(Number(a?.valueMinor) || 0)),
        }))
        .filter((a) => a.allocationId && a.coins > 0)
      : [];
    const allocationRestores = [];
    for (const allocation of storedAllocations) {
      const snap = await tx.get(db.collection('coin_allocations').doc(allocation.allocationId));
      if (!snap.exists || snap.data()?.purchaseStatus === 'refunded' || snap.data()?.refundedAt) {
        throw httpError(
          'failed-precondition',
          'This ticket’s purchase backing is unavailable; contact support for a manual refund.'
        );
      }
      allocationRestores.push({ ...allocation, ref: snap.ref });
    }
    const restoredCoins = allocationRestores.reduce((sum, a) => sum + a.coins, 0);
    // New tickets carry their lots. A legacy ticket without them can still be
    // refunded only when its settled value is known; otherwise the returned
    // coins would have no cash backing (a fabricated balance).
    if (storedAllocations.length > 0 && restoredCoins !== coinsPaid) {
      throw httpError(
        'failed-precondition',
        'Ticket allocations do not cover the ticket price; contact support for a manual refund.'
      );
    }
    if (storedAllocations.length === 0 && coinsPaid > 0 && eligibleValueMinor <= 0) {
      throw httpError(
        'failed-precondition',
        'This legacy ticket has no backing value; contact support for a manual refund.'
      );
    }

    // 1. Return coins to buyer wallet & coin_supply ledger
    const nextCoins = attendeeBal.coins + coinsPaid;
    writeCoinBalance(tx, ticket.userId, { coins: nextCoins });
    const coinTxRef = db.collection('coin_transactions').doc();
    tx.set(coinTxRef, {
      userId: ticket.userId,
      type: 'credit',
      amount: coinsPaid,
      reason: 'event_ticket_refund',
      metadata: { eventId: ticket.eventId, ticketId: ticketRef.id, refundReason: reason },
      balanceAfter: nextCoins,
      createdAt: now,
      expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    });
    const entryId = crypto.randomUUID();
    tx.set(db.collection('ledger_entries').doc(`${entryId}_debit`), {
      account: 'system:coin_supply',
      type: 'debit',
      amount: coinsPaid,
      transactionId: coinTxRef.id,
      linkedEntryId: entryId,
      metadata: { reason: 'event_ticket_refund', ticketId: ticketRef.id },
      createdAt: now,
    });
    tx.set(db.collection('ledger_entries').doc(`${entryId}_credit`), {
      account: `users:${ticket.userId}`,
      type: 'credit',
      amount: coinsPaid,
      transactionId: coinTxRef.id,
      linkedEntryId: entryId,
      metadata: { reason: 'event_ticket_refund', ticketId: ticketRef.id },
      createdAt: now,
    });
    tx.set(db.collection('system').doc('coin_supply'), {
      totalCoins: FieldValue.increment(coinsPaid),
    }, { merge: true });

    // Restore the exact lots (or, for a legacy ticket, create a refund lot with
    // the ticket's settled value) and record the credit in the coin ledger.
    if (coinsPaid > 0) {
      if (allocationRestores.length > 0) {
        for (const allocation of allocationRestores) {
          tx.update(allocation.ref, {
            remainingCoins: FieldValue.increment(allocation.coins),
            remainingValueMinor: FieldValue.increment(allocation.valueMinor),
            updatedAt: now,
            version: FieldValue.increment(1),
          });
        }
      } else {
        const allocationRef = db.collection('coin_allocations').doc();
        tx.set(allocationRef, {
          uid: ticket.userId,
          purchaseId: `event_ticket_refund_${ticketRef.id}`,
          provider: 'refund',
          providerPaymentId: null,
          originalCoins: coinsPaid,
          remainingCoins: coinsPaid,
          currency: ticket.currency || 'USD',
          grossPurchaseMinor: eligibleValueMinor,
          taxMinor: 0,
          processingFeeMinor: 0,
          reserveMinor: 0,
          eligibleNetValueMinor: eligibleValueMinor,
          remainingValueMinor: eligibleValueMinor,
          purchaseStatus: 'settled',
          allocationMethod: 'fifo',
          catalogueVersion: 1,
          productId: `event_ticket_refund_${ticketRef.id}`,
          storefront: 'event_refund',
          createdAt: now,
          updatedAt: now,
          version: 1,
        });
        tx.set(db.collection('coin_ledger').doc(), {
          uid: ticket.userId,
          transactionId: coinTxRef.id,
          allocationId: allocationRef.id,
          coinUnits: coinsPaid,
          valueMinor: eligibleValueMinor,
          currency: ticket.currency || 'USD',
          entryType: 'event_ticket_refund',
          direction: 'credit',
          sourceType: 'event_ticket',
          sourceId: ticketRef.id,
          idempotencyKey: `event_ticket_refund_${ticketRef.id}`,
          createdAt: now,
          schemaVersion: 1,
        });
      }
      if (allocationRestores.length > 0) {
        for (const allocation of allocationRestores) {
          tx.set(db.collection('coin_ledger').doc(), {
            uid: ticket.userId,
            transactionId: coinTxRef.id,
            allocationId: allocation.allocationId,
            coinUnits: allocation.coins,
            valueMinor: allocation.valueMinor,
            currency: ticket.currency || 'USD',
            entryType: 'event_ticket_refund',
            direction: 'credit',
            sourceType: 'event_ticket',
            sourceId: ticketRef.id,
            idempotencyKey: `event_ticket_refund_${ticketRef.id}_${allocation.allocationId}`,
            createdAt: now,
            schemaVersion: 1,
          });
        }
      }
    }

    // 2. Reverse organizer creator earnings (or hold organizer payouts on shortfall)
    let remainingToReclaim = creatorShareMinor;
    if (creatorBalSnap.exists && remainingToReclaim > 0) {
      const cb = creatorBalSnap.data() || {};
      const pending = Math.max(0, Math.round(Number(cb.pendingMinor) || 0));
      const available = Math.max(0, Math.round(Number(cb.availableMinor) || 0));
      const deductPending = Math.min(pending, remainingToReclaim);
      remainingToReclaim -= deductPending;
      const deductAvailable = Math.min(available, remainingToReclaim);
      remainingToReclaim -= deductAvailable;
      tx.set(creatorBalRef, {
        pendingMinor: pending - deductPending,
        availableMinor: available - deductAvailable,
        updatedAt: now,
        projectionVersion: FieldValue.increment(1),
      }, { merge: true });
    }
    earningsSnap.forEach((docSnap) => {
      tx.set(docSnap.ref, {
        status: 'reversed',
        reversedAt: now,
        refundReason: reason,
        updatedAt: now,
      }, { merge: true });
    });
    // The platform's share was recorded alongside the creator share. A full
    // ticket refund must reverse both sides; leaving platform revenue posted
    // reports a sale that no longer exists.
    const platformShareMinor = Math.max(0, Math.round(Number(ticket.platformRevenueMinor) || 0));
    if (platformShareMinor > 0) {
      tx.set(
        db.collection('platform_revenue').doc(`creator_share_event_ticket_${ticketRef.id}`),
        {
          status: 'reversed',
          reversedAmountMinor: platformShareMinor,
          reversedAt: now,
          refundReason: String(reason || '').slice(0, 300),
          updatedAt: now,
        },
        { merge: true },
      );
    }
    if (remainingToReclaim > 0 && ticket.organizerId) {
      writeCoinBalance(tx, ticket.organizerId, {
        payoutHold: true,
        disputeHoldReason: 'event_ticket_refund_shortfall',
      });
      tx.set(db.collection('payment_reconciliation').doc(`tkt_ref_${ticketRef.id}`), {
        type: 'event_ticket_refund_shortfall',
        ticketId: ticketRef.id,
        eventId: ticket.eventId,
        organizerId: ticket.organizerId,
        buyerId: ticket.userId,
        shortfallMinor: remainingToReclaim,
        status: 'open',
        createdAt: now,
      });
    }

    // 3. Update ticket + event attendee + user doc
    tx.set(ticketRef, {
      status: 'refunded',
      refundReason: String(reason || '').slice(0, 300),
      refundedBy: callerUid,
      refundedAt: now,
      updatedAt: now,
    }, { merge: true });

    let wasSeat = false;
    if (eventSnap.exists) {
      const attendee = eventData.attendees?.[ticket.userId];
      wasSeat = attendee?.status === 'registered' || attendee?.status === 'checked_in';
      const patch = {
        [`attendees.${ticket.userId}`]: FieldValue.delete(),
        updatedAt: now,
      };
      if (wasSeat) {
        patch['stats.attendeeCount'] = FieldValue.increment(-1);
        if (Array.isArray(eventData.tickets?.tiers) && ticket.tierName) {
          const targetLower = String(ticket.tierName).trim().toLowerCase();
          let updatedOne = false;
          const nextTiers = eventData.tickets.tiers.map((t) => {
            if (!updatedOne && String(t?.name || '').trim().toLowerCase() === targetLower) {
              updatedOne = true;
              return { ...t, soldCount: Math.max(0, Number(t?.soldCount || 0) - 1) };
            }
            return t;
          });
          if (updatedOne) patch['tickets.tiers'] = nextTiers;
        }
      }
      tx.update(eventRef, patch);
    }
    tx.set(db.doc(`users/${ticket.userId}`), {
      attendingEvents: FieldValue.arrayRemove(ticket.eventId),
      updatedAt: now,
    }, { merge: true });

    return {
      alreadyRefunded: false,
      ticketId: ticketRef.id,
      eventId: ticket.eventId,
      userId: ticket.userId,
      coinsRefunded: coinsPaid,
      wasSeat,
    };
  });

  if (!outcome.alreadyRefunded && outcome.wasSeat && outcome.eventId) {
    // The refund already committed; a promotion failure must not turn it into
    // a client-visible error or strand the waitlist.
    try {
      await promoteNextWaitlisted(db.doc(`events/${outcome.eventId}`));
    } catch (err) {
      log('warn', 'waitlist promotion after refund failed', { eventId: outcome.eventId, error: err.message });
    }
  }
  return { success: true, ...outcome };
}

exports.refundEventTicket = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'refundEventTicket', 15, 60000);

  const eventId = typeof data?.eventId === 'string' ? data.eventId.trim() : '';
  const ticketId = typeof data?.ticketId === 'string' && data.ticketId.trim()
    ? data.ticketId.trim()
    : (eventId ? `${eventId}_${uid}` : '');
  if (!ticketId) {
    throw httpError('invalid-argument', 'ticketId or eventId is required.');
  }
  const reason = typeof data?.reason === 'string' && data.reason.trim()
    ? data.reason.trim().slice(0, 300)
    : 'requested_by_user';
  const callerIsAdmin = await checkIsAdmin(uid);

  const result = await executeTicketRefund({
    ticketId,
    callerUid: uid,
    callerIsAdmin,
    reason,
  });
  if (callerIsAdmin && result?.userId && result.userId !== uid && !result.alreadyRefunded) {
    const { writeAudit } = require('./admin');
    await writeAudit(uid, 'admin_refund_event_ticket', ticketId, {
      eventId: result.eventId || eventId || null,
      targetUserId: result.userId,
      coinsRefunded: result.coinsRefunded || 0,
      reason,
    }, 'event_ticket');
  }
  return result;
});

exports.cancelEventRegistration = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'cancelEventRegistration', 30, 60000);

  const { eventId } = data || {};
  const ref = loadEventRef(eventId);
  const ticketRef = db.collection('event_tickets').doc(`${eventId}_${uid}`);
  const ticketSnap = await ticketRef.get();
  if (ticketSnap.exists && ticketSnap.data()?.status === 'active') {
    await executeTicketRefund({
      ticketId: ticketRef.id,
      callerUid: uid,
      callerIsAdmin: false,
      reason: 'registration_cancelled',
    });
    return { success: true, refunded: true };
  }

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

  // A freed seat promotes the next person in line. The cancellation already
  // committed; a promotion failure must not be reported as a failed cancel.
  if (wasRegistered) {
    try {
      await promoteNextWaitlisted(ref);
    } catch (err) {
      log('warn', 'waitlist promotion after cancel failed', { eventId, error: err.message });
    }
  }
  return { success: true };
});

exports.checkInEventAttendee = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'checkInEventAttendee', 120, 60000);

  const { eventId, attendeeId, ticketCode } = data || {};
  const { ref, data: event } = await requireEvent(eventId);
  if (event.organizerId !== uid) throw httpError('permission-denied', 'Only the organizer can check in attendees.');

  let targetAttendeeId = typeof attendeeId === 'string' && attendeeId.trim() ? attendeeId.trim() : null;
  let matchedTicketRef = null;
  if (!targetAttendeeId && typeof ticketCode === 'string' && ticketCode.trim()) {
    const cleanCode = ticketCode.trim().toUpperCase();
    const ticketSnap = await db.collection('event_tickets')
      .where('eventId', '==', eventId)
      .where('ticketCode', '==', cleanCode)
      .limit(1)
      .get();
    if (ticketSnap.empty) {
      throw httpError('not-found', 'No ticket matching that ticket code was found for this event.');
    }
    const ticketDoc = ticketSnap.docs[0];
    const tData = ticketDoc.data() || {};
    if (tData.status !== 'active') {
      throw httpError('failed-precondition', `Ticket status is "${tData.status}" and cannot be checked in.`);
    }
    targetAttendeeId = tData.userId;
    matchedTicketRef = ticketDoc.ref;
  }

  if (!targetAttendeeId) {
    throw httpError('invalid-argument', 'attendeeId or ticketCode is required.');
  }

  const ticketRef = matchedTicketRef || db.collection('event_tickets').doc(`${eventId}_${targetAttendeeId}`);
  const outcome = await db.runTransaction(async (tx) => {
    const [eventSnap, ticketSnap] = await Promise.all([tx.get(ref), tx.get(ticketRef)]);
    if (!eventSnap.exists) throw httpError('not-found', 'Event not found.');
    const freshEvent = eventSnap.data() || {};
    if (freshEvent.organizerId !== uid) {
      throw httpError('permission-denied', 'Only the organizer can check in attendees.');
    }
    const attendee = freshEvent.attendees?.[targetAttendeeId];
    if (!attendee) throw httpError('not-found', 'That user is not registered for this event.');
    if (attendee.status === 'checked_in') return { alreadyCheckedIn: true };
    if (attendee.status !== 'registered') {
      throw httpError('failed-precondition', 'Only a registered attendee can be checked in.');
    }
    if (ticketSnap.exists && ticketSnap.data()?.status !== 'active') {
      throw httpError('failed-precondition', 'This ticket is no longer active.');
    }

    tx.update(ref, {
      [`attendees.${targetAttendeeId}.checkedInAt`]: FieldValue.serverTimestamp(),
      [`attendees.${targetAttendeeId}.status`]: 'checked_in',
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (ticketSnap.exists) {
      tx.update(ticketRef, {
        checkedInAt: FieldValue.serverTimestamp(),
        checkedInBy: uid,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    return { alreadyCheckedIn: false };
  });
  return { success: true, alreadyCheckedIn: outcome.alreadyCheckedIn, attendeeId: targetAttendeeId };
});

exports.cancelEventAndRefundTickets = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'cancelEventAndRefundTickets', 10, 60000);

  const eventId = typeof data?.eventId === 'string' ? data.eventId.trim() : '';
  const reason = typeof data?.reason === 'string' && data.reason.trim()
    ? data.reason.trim().slice(0, 300)
    : 'event_cancelled_by_organizer';
  const callerIsAdmin = await checkIsAdmin(uid);

  const { ref, data: event } = await requireEvent(eventId);
  if (event.organizerId !== uid && !callerIsAdmin) {
    throw httpError('permission-denied', 'Only the event organizer or an admin can cancel this event.');
  }

  if (event.status !== 'cancelled') {
    await ref.update({
      status: 'cancelled',
      cancellationReason: reason,
      cancelledAt: FieldValue.serverTimestamp(),
      cancelledBy: uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  let refundedCount = 0;
  let failedCount = 0;
  let totalCoinsRefunded = 0;
  // A single 500-row page left every ticket past the first 500 unrefunded on a
  // cancelled event. Page the collection to exhaustion.
  let lastTicket = null;
  for (;;) {
    let ticketsQuery = db.collection('event_tickets')
      .where('eventId', '==', eventId)
      .limit(500);
    if (lastTicket) ticketsQuery = ticketsQuery.startAfter(lastTicket);
    const ticketsSnap = await ticketsQuery.get();
    if (ticketsSnap.empty) break;
    for (const tDoc of ticketsSnap.docs) {
      const tData = tDoc.data() || {};
      if (tData.status !== 'active') continue;
      try {
        const res = await executeTicketRefund({
          ticketId: tDoc.id,
          callerUid: uid,
          callerIsAdmin: true,
          reason,
        });
        if (!res.alreadyRefunded) {
          refundedCount += 1;
          totalCoinsRefunded += Number(res.coinsRefunded || 0);
          if (res.userId) {
            await writeNotification(res.userId, {
              type: 'event_update',
              senderId: 'system',
              title: 'Event cancelled — ticket refunded',
              message: `"${event.title || 'Event'}" was cancelled. ${res.coinsRefunded || 0} coins have been returned to your wallet.`,
              actionUrl: `/event/${eventId}`,
              metadata: { eventId, ticketId: tDoc.id, coinsRefunded: res.coinsRefunded || 0 },
            }).catch(() => {});
          }
        }
      } catch (refundErr) {
        failedCount += 1;
        log('ERROR', 'event cancellation ticket refund failed', {
          eventId,
          ticketId: tDoc.id,
          error: refundErr?.message,
        });
      }
    }
    if (ticketsSnap.size < 500) break;
    lastTicket = ticketsSnap.docs[ticketsSnap.docs.length - 1];
  }

  if (callerIsAdmin && event.organizerId !== uid) {
    const { writeAudit } = require('./admin');
    await writeAudit(uid, 'admin_cancel_event_and_refund', eventId, {
      organizerId: event.organizerId || null,
      refundedCount,
      failedCount,
      totalCoinsRefunded,
      reason,
    }, 'event');
  }

  return {
    success: failedCount === 0,
    eventId,
    status: 'cancelled',
    refundedCount,
    failedCount,
    totalCoinsRefunded,
  };
});

exports.promoteEventWaitlist = functions.https.onCall(callableOptions(), async (data, context) => {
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

exports.notifyEventAttendees = functions.https.onCall(callableOptions(), async (data, context) => {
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

  let organizerName = typeof event.organizerName === 'string' && event.organizerName.trim()
    ? event.organizerName.trim()
    : null;
  if (!organizerName) {
    const organizerSnap = await db.collection('users').doc(uid).get().catch(() => null);
    const organizer = organizerSnap?.exists ? organizerSnap.data() : {};
    organizerName = organizer.displayName || organizer.username || null;
  }

  let notified = 0;
  for (let i = 0; i < recipientIds.length; i += 20) {
    const chunk = recipientIds.slice(i, i + 20);
    const results = await Promise.all(chunk.map((recipientId) => writeNotification(recipientId, {
      type: 'event_update',
      title,
      message,
      senderId: uid,
      senderName: organizerName,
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

exports.getEventAttendees = functions.https.onCall(callableOptions(), async (data, context) => {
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

  // The roster is a content surface: do not show a blocked/muted attendee to
  // the viewer, and do not show a roster for an organizer the viewer has
  // blocked (or who blocked the viewer).
  const [blockedIds, mutedIds] = await Promise.all([
    readMutualBlockIds(uid),
    readAllEdgeIds('mutes', 'muterId', 'mutedId', uid),
  ]);
  const hiddenIds = new Set([...blockedIds, ...mutedIds]);
  if (event.organizerId && event.organizerId !== uid && hiddenIds.has(event.organizerId)) {
    return { attendees: [], totalCount: 0, truncated: false, hidden: true };
  }

  const eligibleEntries = Object.entries(attendees)
    .filter(([id, a]) => id !== uid && !hiddenIds.has(id)
      && a && a.status !== 'interested' && (includeWaitlist || a.status !== 'waitlisted'));
  const totalCount = eligibleEntries.length;
  const entries = eligibleEntries.slice(0, 200);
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

  return { attendees: roster, totalCount, truncated: totalCount > entries.length };
});

exports.submitEventFeedback = functions.https.onCall(callableOptions(), async (data, context) => {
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
