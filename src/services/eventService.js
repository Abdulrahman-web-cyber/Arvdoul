import { logger } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';

import { getFirestoreInstance } from '../firebase/firebase.js';
import { callFunction, FUNCTIONS } from './callableService.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { buildSharedContentReference } from '../config/messagingContracts.js';
import { cacheManager } from '../utils/CacheManager.js';
import { readWarmEvent, readWarmEvents, removeWarmEvent, writeWarmEvent, writeWarmEvents } from '../utils/localContentCache.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, query, where, orderBy, limit, startAfter, onSnapshot, serverTimestamp } from "firebase/firestore";

const EVENTS_PER_PAGE = 20;
// Hard ceiling for any single event read (registrations/organizer/feedback).
const MAX_EVENT_READ = 200;

class EventService {
  constructor() {
    this.db = null;
    this.initialized = false;
    this._eventCache = cacheManager.namespace('event', 60 * 1000);
    this._eventListCache = cacheManager.namespace('event_list', 45 * 1000);
  }

  _eventKey(eventId, viewerId) {
    return `${viewerId || 'anon'}_${eventId}`;
  }

  _invalidateEvent(eventId, viewerId = null) {
    if (eventId) {
      this._eventCache.invalidatePattern(`*_${eventId}`);
      if (viewerId) removeWarmEvent(viewerId, eventId);
    }
    this._eventListCache.clear();
  }

  async initialize() {
    if (this.initialized) return;
    this.db = await getFirestoreInstance();
    this.initialized = true;
  }

  /**
   * Create a new event
   * @param {string} userId - Creator's user ID
   * @param {Object} data - Event data
   * @returns {Promise<Object>} Created event
   */
  async createEvent(userId, data) {
    await this.initialize();
    if (!userId) throw new Error('A signed-in organizer is required');
    const title = typeof data?.title === 'string' ? data.title.trim() : '';
    if (!title || title.length > 160) {
      throw new Error('An event needs a title of 1-160 characters.');
    }
    const startMs = data?.startDate?.toMillis?.()
      ?? data?.startDate?.toDate?.()?.getTime?.()
      ?? new Date(data?.startDate).getTime();
    if (!Number.isFinite(startMs)) {
      throw new Error('An event needs a valid start date.');
    }
    const capacity = Number(data?.capacity);
    if (data?.capacity != null && (!Number.isFinite(capacity) || capacity < 0)) {
      throw new Error('Event capacity must be zero or a positive number.');
    }
    const tiers = Array.isArray(data?.tickets?.tiers) ? data.tickets.tiers.slice(0, 10) : [];
    const media = Array.isArray(data?.media) ? data.media.slice(0, 10) : [];
    const schedule = Array.isArray(data?.schedule) ? data.schedule.slice(0, 30) : [];

    const eventId = doc(collection(this.db, 'events')).id;
    const eventData = {
      id: eventId,
      title,
      description: typeof data.description === 'string' ? data.description.slice(0, 5000) : '',
      coverImage: data.coverImage || '',
      startDate: data.startDate,
      endDate: data.endDate || null,
      timezone: data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      location: data.location || '',
      locationLat: data.locationLat || null,
      locationLng: data.locationLng || null,
      type: data.type || 'digital', // digital, physical, hybrid
      capacity: data.capacity == null ? 0 : Math.floor(capacity),
      tickets: {
        tiers,
        isFree: data.tickets?.isFree !== false,
        registrationRequired: data.tickets?.registrationRequired !== false
      },
      communityId: data.communityId || null,
      organizerId: userId,
      attendees: {},
      stats: {
        attendeeCount: 0,
        waitlistCount: 0,
        feedbackScore: 0
      },
      schedule,
      media,
      status: 'draft', // draft, published, open, live, ended, archived, cancelled
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    await setDoc(doc(this.db, 'events', eventId), eventData);
    this._invalidateEvent(eventId, userId);
    return { id: eventId, ...eventData };
  }

  /**
   * Get event by ID
   * @param {string} eventId - Event ID
   * @returns {Promise<Object|null>} Event data or null
   */
  async getEvent(eventId, options = {}) {
    if (!eventId) return null;
    const viewerId = options.viewerId || null;
    const forceRefresh = options.forceRefresh === true;
    const cacheKey = this._eventKey(eventId, viewerId);

    if (!forceRefresh) {
      const cached = this._eventCache.get(cacheKey);
      if (cached) {
        if (viewerId && cached.organizerId && cached.organizerId !== viewerId) {
          const hidden = await this._getHiddenAuthors(viewerId);
          if (hidden.has(cached.organizerId)) {
            this._eventCache.delete(cacheKey);
            removeWarmEvent(viewerId, eventId);
            return null;
          }
        }
        return cached;
      }
      const warm = readWarmEvent(viewerId, eventId);
      if (warm) {
        if (viewerId && warm.organizerId && warm.organizerId !== viewerId) {
          const hidden = await this._getHiddenAuthors(viewerId);
          if (hidden.has(warm.organizerId)) {
            removeWarmEvent(viewerId, eventId);
            return null;
          }
        }
        this._eventCache.set(cacheKey, warm, 60 * 1000);
        this._refreshEvent(eventId, viewerId).catch((err) => {
          logger.debug('[Event] background refresh skipped', { eventId, error: err?.message });
        });
        return warm;
      }
    }

    return this._refreshEvent(eventId, viewerId);
  }

  async _refreshEvent(eventId, viewerId = null) {
    await this.initialize();
    const snap = await getDoc(doc(this.db, 'events', eventId));

    if (!snap.exists()) {
      this._eventCache.delete(this._eventKey(eventId, viewerId));
      removeWarmEvent(viewerId, eventId);
      return null;
    }

    const event = { id: snap.id, ...snap.data() };
    if (viewerId) {
      const hidden = await this._getHiddenAuthors(viewerId);
      if (event.organizerId && event.organizerId !== viewerId && hidden.has(event.organizerId)) {
        this._eventCache.delete(this._eventKey(eventId, viewerId));
        removeWarmEvent(viewerId, eventId);
        return null;
      }
    }
    this._eventCache.set(this._eventKey(eventId, viewerId), event, 60 * 1000);
    writeWarmEvent(viewerId, eventId, event);
    return event;
  }

  /**
   * Update an event
   * @param {string} eventId - Event ID
   * @param {Object} data - Update data
   * @param {string} userId - User making the update
   * @returns {Promise<boolean>} Success status
   */
  async updateEvent(eventId, data, userId) {
    await this.initialize();
    
    const event = await this.getEvent(eventId);
    if (!event) throw new Error('Event not found');
    
    // Check permissions
    if (event.organizerId !== userId) {
      throw new Error('Only the organizer can update this event');
    }

    const allowedFields = [
      'title', 'description', 'coverImage', 'startDate', 'endDate', 'timezone',
      'location', 'locationLat', 'locationLng', 'type', 'capacity',
      'tickets', 'communityId', 'schedule', 'media', 'status'
    ];
    
    const updateData = { updatedAt: serverTimestamp() };
    const validStatuses = new Set(['draft', 'published', 'open', 'live', 'ended', 'archived', 'cancelled']);
    if (data?.status !== undefined && !validStatuses.has(String(data.status))) {
      throw new Error('Invalid event status');
    }
    if (data?.capacity !== undefined) {
      const nextCapacity = Number(data.capacity);
      if (!Number.isFinite(nextCapacity) || nextCapacity < 0) {
        throw new Error('Event capacity must be zero or a positive number.');
      }
    }
    if (data?.title !== undefined) {
      const nextTitle = typeof data.title === 'string' ? data.title.trim() : '';
      if (!nextTitle || nextTitle.length > 160) throw new Error('An event needs a title of 1-160 characters.');
    }
    if (data?.startDate !== undefined) {
      const nextStartMs = data.startDate?.toMillis?.()
        ?? data.startDate?.toDate?.()?.getTime?.()
        ?? new Date(data.startDate).getTime();
      if (!Number.isFinite(nextStartMs)) throw new Error('An event needs a valid start date.');
    }
    Object.keys(data).forEach(key => {
      if (allowedFields.includes(key)) {
        updateData[key] = key === 'capacity' ? Math.floor(Number(data[key])) : data[key];
      }
    });

    await updateDoc(doc(this.db, 'events', eventId), updateData);
    this._invalidateEvent(eventId, userId);
    return true;
  }

  /**
   * Delete an event
   * @param {string} eventId - Event ID
   * @param {string} userId - User making the deletion
   * @returns {Promise<boolean>} Success status
   */
  async deleteEvent(eventId, userId, reason = 'event_cancelled_by_organizer') {
    await this.initialize();

    const event = await this.getEvent(eventId);
    if (!event) throw new Error('Event not found');

    if (event.organizerId !== userId) {
      throw new Error('Only the organizer can delete this event');
    }

    await updateDoc(doc(this.db, 'events', eventId), {
      status: 'cancelled',
      cancelledAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const hasPaidTicketing =
      event.tickets?.isFree === false ||
      Object.values(event.attendees || {}).some((a) => a?.paymentStatus === 'paid' || Boolean(a?.ticketId));

    let refundRes = null;
    if (hasPaidTicketing) {
      refundRes = await callFunction(FUNCTIONS.CANCEL_EVENT_AND_REFUND_TICKETS, {
        eventId,
        reason,
      });
    }

    // The cancellation is already committed; a failed announcement must not
    // turn a successful cancellation into a reported error.
    await this.notifyAttendees(eventId, 'Event Cancelled', 'This event has been cancelled by the organizer.')
      .catch((err) => logger.warn('Event cancellation notice failed', { eventId, error: err?.message }));
    this._invalidateEvent(eventId, userId);

    return refundRes || { success: true };
  }

  /**
   * Publish an event
   * @param {string} eventId - Event ID
   * @param {string} userId - User publishing
   * @returns {Promise<boolean>} Success status
   */
  async publishEvent(eventId, userId) {
    await this.initialize();
    
    const event = await this.getEvent(eventId);
    if (!event) throw new Error('Event not found');
    
    if (event.organizerId !== userId) {
      throw new Error('Only the organizer can publish this event');
    }
    const startMs = event.startDate?.toMillis?.()
      ?? event.startDate?.toDate?.()?.getTime?.()
      ?? new Date(event.startDate).getTime();
    if (!Number.isFinite(startMs)) {
      throw new Error('Set a valid start date before publishing this event.');
    }

    await updateDoc(doc(this.db, 'events', eventId), {
      status: 'published',
      updatedAt: serverTimestamp()
    });
    this._invalidateEvent(eventId, userId);

    return true;
  }

  async _invalidateBalanceCache(uid = null) {
    try {
      const { getMonetizationService } = await import('./monetizationService.js');
      getMonetizationService()?.invalidateBalanceCache?.(uid);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', {
          detail: uid ? { userId: uid } : {},
        }));
      }
    } catch (error) {
      logIgnored('src/services/eventService.js:balance-cache')(error);
    }
  }

  /**
   * Register for an event (free RSVP or coin-backed paid ticket)
   * @param {string} eventId - Event ID
   * @param {string} userId - User ID
   * @param {string} ticketTier - Selected ticket tier
   * @param {string} status - 'going' or 'interested'
   * @param {string|null} idempotencyKey - Optional deterministic idempotency key
   * @returns {Promise<Object>} Registration result
   */
  async registerForEvent(eventId, userId, ticketTier = 'general', status = 'going', idempotencyKey = null) {
    await this.initialize();
    const payload = {
      eventId,
      ticketTier,
      status: status === 'interested' ? 'interested' : 'going',
    };
    if (idempotencyKey) payload.idempotencyKey = idempotencyKey;
    const result = await callFunction(FUNCTIONS.REGISTER_FOR_EVENT, payload);
    this._invalidateEvent(eventId, userId);
    if (result?.ticket?.paymentStatus === 'paid' || result?.paid === true) {
      await this._invalidateBalanceCache(userId);
    }
    return {
      success: true,
      status: result?.status || (status === 'interested' ? 'interested' : 'registered'),
      duplicate: Boolean(result?.duplicate),
      ticket: result?.ticket || null,
    };
  }

  /**
   * Request a server-authoritative coin refund for a paid event ticket
   */
  async refundEventTicket({ ticketId = null, eventId = null, reason = 'requested_by_user' } = {}) {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.REFUND_EVENT_TICKET, {
      ...(ticketId ? { ticketId } : {}),
      ...(eventId ? { eventId } : {}),
      reason,
    });
    if (eventId) this._invalidateEvent(eventId);
    await this._invalidateBalanceCache();
    return result;
  }

  /**
   * Point-read the viewer's paid ticket pass when they hold one on the event
   */
  async getMyEventTicket(eventId, userId) {
    await this.initialize();
    if (!eventId || !userId) return null;
    try {
      const snap = await getDoc(doc(this.db, 'event_tickets', `${eventId}_${userId}`));
      return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    } catch (err) {
      logger.warn('[Event] ticket read failed', { eventId, userId, error: err?.message });
      // A failed ticket read is not "no ticket": the RSVP UI would offer a
      // second purchase or hide the pass the viewer already owns.
      throw err;
    }
  }

  /**
   * Cancel registration
   * @param {string} eventId - Event ID
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Success status
   */
  async cancelRegistration(eventId, _userId) {
    await this.initialize();
    const res = await callFunction(FUNCTIONS.CANCEL_EVENT_REGISTRATION, { eventId });
    this._invalidateEvent(eventId, _userId);
    if (res?.refunded) await this._invalidateBalanceCache(_userId);
    return { success: true, refunded: Boolean(res?.refunded) };
  }

  /**
   * Promote next person from waitlist
   * @param {string} eventId - Event ID
   * @returns {Promise<void>}
   */
  async promoteFromWaitlist(eventId) {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.PROMOTE_EVENT_WAITLIST, { eventId });
    this._invalidateEvent(eventId);
    return result?.promotedUserId || null;
  }

  /**
   * Check in attendee
   * @param {string} eventId - Event ID
   * @param {string} attendeeId - Attendee user ID
   * @param {string} organizerId - Organizer user ID
   * @returns {Promise<boolean>} Success status
   */
  async checkInAttendee(eventId, attendeeId, _organizerId, ticketCode = null) {
    await this.initialize();
    const payload = { eventId };
    if (attendeeId) payload.attendeeId = attendeeId;
    if (ticketCode) payload.ticketCode = ticketCode;
    const res = await callFunction(FUNCTIONS.CHECK_IN_EVENT_ATTENDEE, payload);
    this._invalidateEvent(eventId, _organizerId);
    return res;
  }

  /**
   * The caller's own event registrations, served server-side.
   *
   * The old client list query (`where('attendees.<uid>.status','in',[...])`)
   * could not prove the `events` read rule's organizer/attendee predicate, so
   * the read rule had to stay a bare `isSignedIn()` and any signed-in client
   * could read a `draft` event by id (N266). The callable reads with the Admin
   * SDK, so the rule can gate the client read without breaking this list.
   * @returns {Promise<Array<Object>>} The caller's registered events
   */
  async getUserRegistrations() {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.GET_USER_EVENT_REGISTRATIONS, {});
    return Array.isArray(result?.events) ? result.events : [];
  }

  /**
   * List events
   * @param {Object} options - Query options
   * @returns {Promise<Object>} List of events and pagination info
   */
  /**
   * Authors whose events must not surface for the viewer: blocked, blocked-by
   * and muted. Delegates to the graph spine (bounded, fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure withholds events rather than showing hidden authors.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async listEvents(options = {}) {
    await this.initialize();
    
    const {
      page = 1,
      sortBy = 'upcoming',
      status = null,
      type = null,
      communityId = null,
      userId = null,
      startAfterId = null,
      viewerId = null,
      searchQuery = null,
      startFrom = null,
      startBefore = null,
      liveOnly = false,
      notPast = false,
      pastOnly = false,
      forceRefresh = false,
    } = options;

    const listScope = `ev_${sortBy}_${Array.isArray(status) ? status.join('-') : status || 'default'}_${type || 'all'}_${communityId || 'all'}_${userId || 'all'}_${String(searchQuery || '').toLowerCase().slice(0, 50)}_${startFrom ? 'from' : 'any'}_${startBefore ? 'before' : 'any'}_${liveOnly ? 'live' : notPast ? 'future' : pastOnly ? 'past' : 'all'}_p${page}`;
    const listCacheKey = `${viewerId || 'anon'}_${listScope}`;
    if (!forceRefresh && page === 1 && !startAfterId) {
      const cached = this._eventListCache.get(listCacheKey);
      if (cached) return cached;
      const warm = readWarmEvents(viewerId, listScope);
      if (warm) {
        this._eventListCache.set(listCacheKey, warm, 45 * 1000);
        return warm;
      }
    }

    const hiddenAuthors = await this._getHiddenAuthors(viewerId);

    // Free-text search: Firestore cannot substring-match, so a search is a
    // single bounded window filtered client-side. It deliberately skips cursor
    // pagination — a filtered page cannot serve a stable cursor.
    const searchTerm = typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : '';

    let q = collection(this.db, 'events');
    // `status` is the caller's explicit lifecycle filter (the discovery screen
    // maps Upcoming → ['published','open'], Live → ['live']). Honor it; fall
    // back to the default discovery set otherwise.
    const statusFilter = Array.isArray(status) && status.length ? status : ['published', 'open', 'live'];
    const constraints = [
      where('status', 'in', statusFilter)
    ];

    // A range on `startDate` only shares an index with the default
    // startDate ordering. Popular/recent pages filter the time window in
    // memory instead of requiring a new composite index per sort.
    const baseConstraints = [...constraints];
    const orderConstraints = [];
    if (sortBy === 'upcoming' && startFrom) {
      orderConstraints.push(where('startDate', '>=', startFrom));
    }
    if (sortBy === 'upcoming' && startBefore) {
      orderConstraints.push(where('startDate', '<=', startBefore));
    }

    if (type) {
      baseConstraints.push(where('type', '==', type));
    }

    if (communityId) {
      baseConstraints.push(where('communityId', '==', communityId));
    }

    if (userId) {
      baseConstraints.push(where('organizerId', '==', userId));
    }

    if (sortBy === 'upcoming') {
      orderConstraints.push(orderBy('startDate', 'asc'));
    } else if (sortBy === 'popular') {
      orderConstraints.push(orderBy('stats.attendeeCount', 'desc'));
    } else if (sortBy === 'recent') {
      orderConstraints.push(orderBy('createdAt', 'desc'));
    }

    const toMs = (v) => {
      if (!v) return 0;
      if (typeof v?.toMillis === 'function') return v.toMillis();
      const ms = new Date(v).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    const sortEventDocs = (docs) => {
      const mapped = docs.map((d) => ({ doc: d, data: d.data() }));
      if (sortBy === 'upcoming') {
        mapped.sort((a, b) => toMs(a.data?.startDate) - toMs(b.data?.startDate));
      } else if (sortBy === 'popular') {
        mapped.sort((a, b) => (Number(b.data?.stats?.attendeeCount) || 0) - (Number(a.data?.stats?.attendeeCount) || 0));
      } else if (sortBy === 'recent') {
        mapped.sort((a, b) => toMs(b.data?.createdAt) - toMs(a.data?.createdAt));
      }
      return mapped.map((m) => m.doc);
    };

    const hintKey = `events_list_${sortBy || 'default'}`;
    let rawDocs = [];
    let usedFallback = false;

    const runFallbackQuery = async () => {
      usedFallback = true;
      const fallbackCap = searchTerm ? MAX_EVENT_READ : Math.min(MAX_EVENT_READ, Math.max(EVENTS_PER_PAGE * 3, page * EVENTS_PER_PAGE));
      const snap = await getDocs(query(q, ...baseConstraints, limit(fallbackCap)));
      let sorted = sortEventDocs(snap.docs);
      const fromMs = startFrom ? toMs(startFrom) : null;
      const beforeMs = startBefore ? toMs(startBefore) : null;
      if (fromMs || beforeMs) {
        sorted = sorted.filter((d) => {
          const sMs = toMs(d.data()?.startDate);
          if (fromMs && sMs < fromMs) return false;
          if (beforeMs && sMs > beforeMs) return false;
          return true;
        });
      }
      if (!searchTerm) {
        if (startAfterId) {
          const idx = sorted.findIndex((d) => d.id === startAfterId);
          sorted = idx >= 0 ? sorted.slice(idx + 1, idx + 1 + EVENTS_PER_PAGE) : sorted.slice(0, EVENTS_PER_PAGE);
        } else {
          const offset = Math.max(0, (page - 1) * EVENTS_PER_PAGE);
          sorted = sorted.slice(offset, offset + EVENTS_PER_PAGE);
        }
      }
      return sorted;
    };

    if (hasSparkIndexHint(hintKey) && orderConstraints.length > 0) {
      rawDocs = await runFallbackQuery();
    } else {
      const fullConstraints = [...baseConstraints, ...orderConstraints];
      try {
        if (!searchTerm) {
          if (startAfterId) {
            const cursorSnap = await getDoc(doc(this.db, 'events', startAfterId));
            if (cursorSnap.exists()) fullConstraints.push(startAfter(cursorSnap));
          } else if (page > 1) {
            const offsetSnap = await getDocs(query(q, ...fullConstraints, limit((page - 1) * EVENTS_PER_PAGE)));
            if (offsetSnap.docs.length) fullConstraints.push(startAfter(offsetSnap.docs[offsetSnap.docs.length - 1]));
          }
        }
        fullConstraints.push(limit(searchTerm ? MAX_EVENT_READ : EVENTS_PER_PAGE));
        const querySnapshot = await getDocs(query(q, ...fullConstraints));
        rawDocs = querySnapshot.docs;
      } catch (err) {
        if (isMissingIndexError(err) && orderConstraints.length > 0) {
          markSparkIndexMissing(hintKey);
          rawDocs = await runFallbackQuery();
        } else {
          throw err;
        }
      }
    }

    // An event is hidden when its organizer is blocked/blocked-by/muted; an
    // event the viewer organizes is always theirs to see.
    const nowMs = Date.now();
    const events = rawDocs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(e => !hiddenAuthors.has(e.organizerId) || e.organizerId === viewerId)
      .filter((e) => {
        if (!liveOnly && !notPast && !pastOnly) return true;
        const startMs = e.startDate?.toMillis?.()
          ?? (e.startDate ? new Date(e.startDate).getTime() : 0);
        if (liveOnly) {
          // No writer flips events to status 'live'; derive it from the window.
          const endMs = e.endDate?.toMillis?.()
            ?? (e.endDate ? new Date(e.endDate).getTime() : 0);
          return Number.isFinite(endMs) && startMs <= nowMs && endMs >= nowMs;
        }
        if (pastOnly) return Number.isFinite(startMs) && startMs < nowMs;
        return Number.isFinite(startMs) && startMs >= nowMs;
      });

    if (searchTerm) {
      // Client-side substring match over the bounded window (Firestore cannot
      // substring-match). `MAX_EVENT_READ` caps the window at 200 docs.
      return {
        events: events.filter(e =>
          e.title?.toLowerCase().includes(searchTerm) ||
          e.description?.toLowerCase().includes(searchTerm) ||
          e.location?.toLowerCase().includes(searchTerm)
        ).slice(0, EVENTS_PER_PAGE),
        hasMore: false,
        page,
        nextCursor: null
      };
    }

    // `hasMore` derives from the RAW page size, not the post-block-filter length:
    // a hidden organizer on a full page shortens `events` below EVENTS_PER_PAGE
    // and would falsely report the end of the list, stranding later pages.
    const hasMore = rawDocs.length === EVENTS_PER_PAGE;
    const result = {
      events,
      hasMore,
      page,
      nextCursor: hasMore && rawDocs.length ? rawDocs[rawDocs.length - 1].id : null
    };
    if (!usedFallback && page === 1 && !startAfterId && !searchTerm) {
      this._eventListCache.set(listCacheKey, result, 45 * 1000);
      writeWarmEvents(viewerId, listScope, result);
    } else if (usedFallback && page === 1 && !startAfterId && !searchTerm && events.length > 0) {
      this._eventListCache.set(listCacheKey, result, 45 * 1000);
      writeWarmEvents(viewerId, listScope, result);
    }
    return result;
  }

  /**
   * Get user's events (as organizer)
   * @param {string} userId - User ID
   * @returns {Promise<Array>} Organized events
   */
  async getOrganizedEvents(userId) {
    await this.initialize();
    let snapshot;
    if (hasSparkIndexHint('events_organized_order')) {
      snapshot = await getDocs(query(
        collection(this.db, 'events'),
        where('organizerId', '==', userId),
        limit(MAX_EVENT_READ)
      ));
    } else {
      try {
        snapshot = await getDocs(query(
          collection(this.db, 'events'),
          where('organizerId', '==', userId),
          orderBy('startDate', 'desc'),
          limit(MAX_EVENT_READ)
        ));
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        markSparkIndexMissing('events_organized_order');
        snapshot = await getDocs(query(
          collection(this.db, 'events'),
          where('organizerId', '==', userId),
          limit(MAX_EVENT_READ)
        ));
      }
    }
    return sortDocsByTimestampDesc(snapshot.docs, 'startDate').map(doc => ({ id: doc.id, ...doc.data() }));
  }

  /**
   * Submit event feedback
   * @param {string} eventId - Event ID
   * @param {string} userId - User ID
   * @param {number} rating - Rating (1-5)
   * @param {string} comment - Comment
   * @returns {Promise<boolean>} Success status
   */
  async submitFeedback(eventId, userId, rating, comment = '') {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.SUBMIT_EVENT_FEEDBACK, { eventId, rating, comment });
    // The callable recomputes and returns the aggregate; an absent value is
    // unknown (the caller reloads the event anyway), never a fabricated 0.
    return { success: true, feedbackScore: unknownNumber(result?.feedbackScore) };
  }

  /**
   * Get the viewer's own feedback for an event.
   *
   * A feedback row is private to the attendee who wrote it (rules:
   * `resource.data.userId == uid()`) and its id is deterministic
   * (`event_${eventId}_${uid}`), so this is a point read of the caller's own
   * document — a public list read is neither possible nor needed (the aggregate
   * rating lives on the event document's `stats.feedbackScore`).
   * @param {string} eventId - Event ID
   * @param {string} userId - Viewer's uid
   * @returns {Promise<Object|null>} The viewer's feedback, or null
   */
  async getMyEventFeedback(eventId, userId) {
    await this.initialize();
    if (!eventId || !userId) return null;

    const ref = doc(this.db, 'event_feedback', `event_${eventId}_${userId}`);
    const snap = await getDoc(ref);
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  }

  /**
   * The attendee roster, resolved server-side.
   *
   * `events/{id}.attendees` stores only `{ status, ticketTier, ... }` per uid —
   * no display name — so the client cannot render the real attendee identity
   * from the event document (it showed a fabricated "User"). The `getEventAttendees`
   * callable hydrates the real, projected `displayName`/`username`/`photoURL`
   * from `users/{uid}` and returns `[]` for a non-attendee.
   * @param {string} eventId - Event ID
   * @param {{ includeWaitlist?: boolean }} [options]
   * @returns {Promise<Array<Object>>} Roster rows
   */
  async getEventAttendees(eventId, options = {}) {
    await this.initialize();
    if (!eventId) return [];
    const result = await callFunction(FUNCTIONS.GET_EVENT_ATTENDEES, {
      eventId,
      includeWaitlist: options.includeWaitlist === true,
    });
    const attendees = Array.isArray(result?.attendees) ? result.attendees : [];
    const reportedTotal = Number(result?.totalCount);
    const totalCount = Number.isFinite(reportedTotal) ? Math.max(0, reportedTotal) : attendees.length;
    if (!options.viewerId) {
      attendees.totalCount = totalCount;
      attendees.truncated = result?.truncated === true;
      return attendees;
    }
    const hidden = await this._getHiddenAuthors(options.viewerId);
    const visible = attendees.filter((attendee) => {
      const uid = attendee?.userId || attendee?.id || attendee?.uid;
      return !uid || !hidden.has(uid);
    });
    // The server caps the roster at 200; the visible count is not the total,
    // and a hidden attendee also means this page is not the whole roster.
    visible.totalCount = totalCount;
    visible.truncated = result?.truncated === true || visible.length < attendees.length;
    return visible;
  }

  /**
   * Announce something to the people holding a spot. Server-authoritative: the
   * organizer is verified server-side, the roster is capped, and the in-app
   * records are written in-process instead of one callable per attendee.
   * @param {string} eventId
   * @param {string} title
   * @param {string} message
   * @returns {Promise<{ notified: number, capped: boolean }>}
   */
  async notifyAttendees(eventId, title, message) {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.NOTIFY_EVENT_ATTENDEES, { eventId, title, message });
    return { notified: res?.notified || 0, capped: Boolean(res?.capped) };
  }

  getEventShareReference(event) {
    if (!event) return null;
    return buildSharedContentReference('event', {
      id: event.id || event.eventId,
      authorId: event.organizerId || event.userId,
      authorName: event.organizerName || '',
      title: event.title || '',
      coverImage: event.coverImage || '',
      date: event.startDate || null,
      timezone: event.timezone || 'UTC',
      location: event.location || '',
      communityId: event.communityId || null,
    });
  }

  /**
   * Subscribe to event updates
   * @param {string} eventId - Event ID
   * @param {Function} callback - Update callback
   * @returns {Function} Unsubscribe function
   */
  subscribeToEvent(eventId, callback) {
    return onSnapshot(doc(this.db, 'events', eventId), (docSnap) => {
      if (docSnap.exists()) {
        callback({ id: docSnap.id, ...docSnap.data() });
      }
    }, (err) => logger.warn('[eventService] subscription error', err));
  }

  /**
   * Get event statistics
   * @param {string} eventId - Event ID
   * @returns {Promise<Object>} Statistics
   */
  async getEventStats(eventId) {
    // Counters derive from the attendees map, which the compact warm snapshot
    // intentionally omits — always read the authoritative document.
    const event = await this.getEvent(eventId, { forceRefresh: true });
    if (!event) throw new Error('Event not found');

    const attendees = Object.values(event.attendees || {});
    // A checked-in attendee still holds a seat. Counting only `registered`
    // made a full event look like it had capacity and under-reported turnout.
    const registered = attendees.filter(a => a.status === 'registered' || a.status === 'checked_in').length;
    const waitlisted = attendees.filter(a => a.status === 'waitlisted').length;
    const checkedIn = attendees.filter(a => a.status === 'checked_in').length;
    const capacity = event.capacity == null || event.capacity === '' ? null : Number(event.capacity);
    const hasCapacity = Number.isFinite(capacity) && capacity > 0;

    return {
      totalRegistrations: attendees.length,
      registered,
      waitlisted,
      checkedIn,
      capacity: Number.isFinite(capacity) ? capacity : null,
      isFull: hasCapacity && registered >= capacity,
      // An absent counter stays unknown (null), never a fabricated 0 — the
      // event document only carries `stats.feedbackScore` once feedback exists.
      feedbackScore: unknownNumber(event.stats?.feedbackScore),
      // No capacity means no percentage to report — never a fabricated 100%.
      attendeePercentage: hasCapacity ? Math.round((registered / capacity) * 100) : null
    };
  }
}

// Singleton instance
let eventServiceInstance = null;

export function getEventService() {
  if (!eventServiceInstance) {
    eventServiceInstance = new EventService();
  }
  return eventServiceInstance;
}

export default getEventService;
