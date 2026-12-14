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
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const event = snap.data() || {};
    if (!isOpenForRegistration(event)) return null;

    const capacity = Number(event.capacity) || 0;
    const registered = Number(event.stats?.attendeeCount) || 0;
    if (capacity > 0 && registered >= capacity) return null;

    const candidates = Object.entries(event.attendees || {})
      .filter(([, a]) => a && a.status === 'waitlisted')
      .sort((a, b) => (a[1].registeredAt?.seconds || 0) - (b[1].registeredAt?.seconds || 0));

    // Promote the oldest waitlisted attendee whose tier can actually be
    // fulfilled. A paid tier on a disabled flag, an unknown tier or a sold-out
    // tier must not become a free/oversold seat for the next person in line.
    let selected = null;
    for (const [candidateUid, attendee] of candidates) {
      const pricing = resolveEventTierPricing(event, attendee?.ticketTier);
      const requiresPayment = pricing.priceCoins > 0 && candidateUid !== event.organizerId;
      if (requiresPayment && !paidEventsEnabled) continue;
      if (
        pricing.matchedTier &&
        Number(pricing.matchedTier.quantity) > 0 &&
        Number(pricing.matchedTier.soldCount || 0) >= Number(pricing.matchedTier.quantity)
      ) continue;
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

  const {
    eventId,
    ticketTier = 'general',
    status: requestedRsvp = 'going',
    idempotencyKey = null,
  } = data || {};
  const isInterestedRequest = requestedRsvp === 'interested';
  const ref = loadEventRef(eventId);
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
      const registered = Number(event.stats?.attendeeCount) || 0;
      status = capacity > 0 && registered >= capacity ? 'waitlisted' : 'registered';
    }

    const { tierName, priceCoins, matchedTier, matchedTierIndex } = resolveEventTierPricing(event, ticketTier);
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

  if (outcome.wasRegistered && outcome.status !== 'registered') {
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
    const now = FieldValue.serverTimestamp();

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
    await promoteNextWaitlisted(db.doc(`events/${outcome.eventId}`));
  }
  return { success: true, ...outcome };
}

exports.refundEventTicket = functions.https.onCall(async (data, context) => {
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

exports.cancelEventRegistration = functions.https.onCall(async (data, context) => {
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

  // A freed seat promotes the next person in line.
  if (wasRegistered) {
    await promoteNextWaitlisted(ref);
  }
  return { success: true };
});

exports.checkInEventAttendee = functions.https.onCall(async (data, context) => {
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

  const attendee = event.attendees?.[targetAttendeeId];
  if (!attendee) throw httpError('not-found', 'That user is not registered for this event.');
  if (attendee.status === 'checked_in') return { success: true, alreadyCheckedIn: true, attendeeId: targetAttendeeId };
  if (attendee.status !== 'registered') {
    throw httpError('failed-precondition', 'Only a registered attendee can be checked in.');
  }

  const ticketRef = matchedTicketRef || db.collection('event_tickets').doc(`${eventId}_${targetAttendeeId}`);
  const batch = db.batch();
  batch.update(ref, {
    [`attendees.${targetAttendeeId}.checkedInAt`]: FieldValue.serverTimestamp(),
    [`attendees.${targetAttendeeId}.status`]: 'checked_in',
    updatedAt: FieldValue.serverTimestamp(),
  });
  const ticketDocCheck = await ticketRef.get();
  if (ticketDocCheck.exists) {
    batch.update(ticketRef, {
      checkedInAt: FieldValue.serverTimestamp(),
      checkedInBy: uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
  return { success: true, attendeeId: targetAttendeeId };
});

exports.cancelEventAndRefundTickets = functions.https.onCall(async (data, context) => {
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

  const ticketsSnap = await db.collection('event_tickets')
    .where('eventId', '==', eventId)
    .limit(500)
    .get();

  let refundedCount = 0;
  let failedCount = 0;
  let totalCoinsRefunded = 0;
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
