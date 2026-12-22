// src/screens/Event/EventDetailScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useCallback } from "react";
import { useConfirm } from '../../components/Shared/ConfirmProvider.jsx';
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from "framer-motion";
import { toast } from 'sonner';
import { ArrowLeft, Calendar, MapPin, Clock, Share2, Ticket, Video, Globe, Settings, Check, X, ExternalLink, Megaphone } from "lucide-react";
import { getEventService } from '../../services/eventService';
import { useAuth } from '../../context/AuthContext';
import { copyToClipboard } from '../../utils/shareUtils';
import { getSafeAvatarUrl } from '../../utils/avatarUtils';
import { resolveActorName } from '../../services/profileReadModel.js';
import { format, isPast, isFuture, isToday } from "date-fns";
import { LazyImage } from '../../components/Shared/LazyImage';
import RichText from '../../components/Shared/RichText.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import { COINS_PER_DOLLAR } from '../../shared/levelConfig.cjs';
import { formatCountUnknown } from '../../lib/displayValue.js';
import { readWarmEvent, removeWarmEvent, writeWarmEvent } from '../../utils/localContentCache.js';

const toValidDate = (value) => {
  if (!value) return null;
  const d = value?.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

const sanitizeExternalUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
};

const EventDetailScreen = () => {
  const confirm = useConfirm();
  const { eventId } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const { blurEnabled } = useAdaptiveMaterial();
  const paidEventsEnabled = useFeatureFlag('monetization.paid_events');
  const eventService = getEventService();

  // State. Warm event data renders the detail view on frame 1.
  const [warmSnapshot] = useState(() => readWarmEvent(user?.uid || null, eventId));
  const [event, setEvent] = useState(warmSnapshot || null);
  const [loading, setLoading] = useState(!warmSnapshot);
  const [registering, setRegistering] = useState(false);
  const [refundingTicket, setRefundingTicket] = useState(false);
  const [myTicket, setMyTicket] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [activeTab, setActiveTab] = useState('details');
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [stats, setStats] = useState(null);
  const [myRating, setMyRating] = useState(0);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [attendeeRoster, setAttendeeRoster] = useState(null);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [notifyTitle, setNotifyTitle] = useState('');
  const [notifyMessage, setNotifyMessage] = useState('');
  const [notifying, setNotifying] = useState(false);
  const [ticketCodeInput, setTicketCodeInput] = useState('');
  const [checkingInCode, setCheckingInCode] = useState(false);

  // Load event
  const loadEvent = useCallback(async () => {
    try {
      setLoading(true);
      
      let data = await eventService.getEvent(eventId, { viewerId: user?.uid });
      if (data && !data.attendees) {
        // The warm snapshot carries display fields only; re-read the full
        // document before deriving the viewer's RSVP/ticket state.
        data = await eventService.getEvent(eventId, { viewerId: user?.uid, forceRefresh: true });
      }
      if (!data) {
        toast.error('Event not found');
        navigate('/event');
        return;
      }

      setEvent(data);
      writeWarmEvent(user?.uid || null, eventId, data);

      // Set default ticket
      if (data.tickets?.tiers?.length > 0) {
        setSelectedTicket(data.tickets.tiers[0].name);
      }

      // Load stats
      const eventStats = await eventService.getEventStats(eventId);
      setStats(eventStats);

      // Load the viewer's own feedback and paid ticket pass (if any)
      if (user?.uid && data.attendees?.[user.uid]) {
        const tasks = [
          eventService.getMyEventFeedback(eventId, user.uid).then((mine) => {
            if (mine) setMyRating(Number(mine.rating) || 0);
          }).catch((fbErr) => {
            __log.warn('Could not load your event feedback:', fbErr?.message);
          }),
        ];
        if (data.attendees[user.uid]?.ticketId || data.attendees[user.uid]?.paymentStatus === 'paid') {
          tasks.push(
            eventService.getMyEventTicket(eventId, user.uid).then((ticketDoc) => {
              setMyTicket(ticketDoc);
            }).catch((ticketErr) => {
              __log.warn('Could not load your event ticket:', ticketErr?.message);
            })
          );
        } else {
          setMyTicket(null);
        }
        await Promise.all(tasks);
      } else {
        setMyTicket(null);
      }

    } catch (error) {
      __log.error('Failed to load event:', error);
      if (error?.code === 'permission-denied') {
        removeWarmEvent(user?.uid || null, eventId);
        setEvent(null);
      }
      toast.error('Failed to load event');
    } finally {
      setLoading(false);
    }
  }, [eventId, eventService, navigate, user?.uid]);

  // Initial load
  useEffect(() => {
    loadEvent();
  }, [loadEvent]);

  // Subscribe to updates
  useEffect(() => {
    if (!eventId) return;

    const unsubscribe = eventService.subscribeToEvent(eventId, (updated) => {
      setEvent(prev => {
        const next = { ...prev, ...updated };
        writeWarmEvent(user?.uid || null, eventId, next);
        return next;
      });
    });

    return () => unsubscribe();
  }, [eventId, eventService, user?.uid]);

  // The attendee roster is served by the `getEventAttendees` callable so each
  // row carries the real displayName/username/avatar (the event document stores
  // no attendee identity). Refreshed whenever the event document changes so a
  // check-in or a new registration is reflected.
  useEffect(() => {
    if (!eventId) return;
    let cancelled = false;
    const loadRoster = async () => {
      setRosterLoading(true);
      try {
        const roster = await eventService.getEventAttendees(eventId, { viewerId: user?.uid });
        if (!cancelled) setAttendeeRoster(roster);
      } catch (err) {
        if (!cancelled) {
          setAttendeeRoster([]);
          __log.warn('Could not load attendee roster:', err?.message);
        }
      } finally {
        if (!cancelled) setRosterLoading(false);
      }
    };
    loadRoster();
    return () => { cancelled = true; };
  }, [eventId, eventService, event?.updatedAt, user?.uid]);

  const resolveTierCoins = useCallback((tier) => {
    if (!tier || event?.tickets?.isFree === true) return 0;
    const explicitCoins = Number(tier.priceCoins || 0);
    if (explicitCoins > 0) return Math.round(explicitCoins);
    const usd = Number(tier.price || 0);
    return usd > 0 ? Math.round(usd * COINS_PER_DOLLAR) : 0;
  }, [event?.tickets?.isFree]);

  const activeTier = (event?.tickets?.tiers || []).find((t) => t.name === selectedTicket)
    || (event?.tickets?.tiers?.[0] || null);
  const activeTierCoins = resolveTierCoins(activeTier);

  // Handle registration (free RSVP or purchased-coin ticket checkout)
  const handleRegister = useCallback(async () => {
    if (!isAuthenticated) {
      toast.error('Please sign in to register');
      return;
    }

    const requiresPayment = activeTierCoins > 0 && user?.uid !== event?.organizerId && !stats?.isFull;
    if (requiresPayment) {
      if (!paidEventsEnabled) {
        toast.error('Paid event ticketing is temporarily disabled.');
        return;
      }
      const ok = await confirm({
        title: 'Confirm Ticket Checkout',
        description: `Purchase "${activeTier?.name || selectedTicket || 'General'}" for ${activeTierCoins.toLocaleString()} purchased coins ($${(activeTierCoins / COINS_PER_DOLLAR).toFixed(2)})?`,
        confirmText: `Pay ${activeTierCoins.toLocaleString()} coins`,
      });
      if (!ok) return;
    }

    setRegistering(true);
    try {
      const idemKey = `evt_${eventId}_${user.uid}_${Date.now()}`;
      const result = await eventService.registerForEvent(eventId, user.uid, selectedTicket, 'going', idemKey);

      if (result.ticket) {
        setMyTicket(result.ticket);
      }

      if (result.status === 'registered') {
        toast.success(
          result.ticket?.ticketCode
            ? `Ticket issued (${result.ticket.ticketCode})`
            : 'Successfully registered for the event!'
        );
      } else if (result.status === 'waitlisted') {
        toast.info('Event is full. You have been added to the waitlist.');
      }

      loadEvent();
    } catch (error) {
      __log.error('Registration failed:', error);
      toast.error(error.message || 'Failed to register');
    } finally {
      setRegistering(false);
    }
  }, [isAuthenticated, activeTierCoins, activeTier?.name, user?.uid, event?.organizerId, stats?.isFull, paidEventsEnabled, confirm, selectedTicket, eventId, eventService, loadEvent]);

  // Handle cancellation / paid ticket refund
  const handleCancelRegistration = useCallback(async () => {
    const attendeeRecord = event?.attendees?.[user?.uid];
    const hasPaidTicket = Boolean(myTicket?.status === 'active' || attendeeRecord?.paymentStatus === 'paid');
    if (hasPaidTicket) {
      const ok = await confirm({
        title: 'Refund Paid Ticket?',
        description: 'Cancelling your registration will return your purchased coins to your wallet and release your seat.',
        confirmText: 'Refund Ticket',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setRefundingTicket(hasPaidTicket);
    try {
      const res = await eventService.cancelRegistration(eventId, user.uid);
      toast.success(res?.refunded ? 'Ticket refunded and coins returned to your wallet' : 'RSVP updated');
      setMyTicket(null);
      loadEvent();
    } catch (error) {
      __log.error('Cancellation failed:', error);
      toast.error(error.message || 'Failed to cancel registration');
    } finally {
      setRefundingTicket(false);
    }
  }, [event?.attendees, user?.uid, myTicket?.status, confirm, eventId, eventService, loadEvent]);

  const handleRefundTicket = useCallback(async () => {
    if (!myTicket || myTicket.status !== 'active') return;
    const ok = await confirm({
      title: 'Request Ticket Refund?',
      description: `Refund ${formatCountUnknown(myTicket.coinsPaid)} coins back to your wallet?`,
      confirmText: 'Confirm Refund',
      tone: 'danger',
    });
    if (!ok) return;
    setRefundingTicket(true);
    try {
      await eventService.refundEventTicket({ ticketId: myTicket.id || `${eventId}_${user.uid}`, eventId, reason: 'requested_by_attendee' });
      toast.success('Ticket refunded and coins credited to your wallet');
      setMyTicket(null);
      loadEvent();
    } catch (err) {
      toast.error(err?.message || 'Could not process ticket refund');
    } finally {
      setRefundingTicket(false);
    }
  }, [myTicket, confirm, eventId, user?.uid, eventService, loadEvent]);

  // Handle Interested toggle
  const handleToggleInterested = useCallback(async (currentlyInterested) => {
    if (!isAuthenticated) {
      toast.error('Please sign in to RSVP');
      return;
    }
    setRegistering(true);
    try {
      if (currentlyInterested) {
        await eventService.cancelRegistration(eventId, user.uid);
        toast.success('Removed from Interested');
      } else {
        await eventService.registerForEvent(eventId, user.uid, 'general', 'interested');
        toast.success('Marked as Interested!');
      }
      loadEvent();
    } catch (error) {
      __log.error('Interested toggle failed:', error);
      toast.error(error.message || 'Could not update RSVP');
    } finally {
      setRegistering(false);
    }
  }, [isAuthenticated, eventId, user?.uid, eventService, loadEvent]);

  // Organizer: cancel event server-side and atomically refund any active paid tickets.
  const handleCancelEvent = useCallback(async () => {
    const ok = await confirm({
      title: 'Cancel this event?',
      description: 'Registered attendees will be notified, registration will close, and any active paid tickets will be automatically refunded.',
      confirmText: 'Cancel event',
      tone: 'danger',
    });
    if (!ok) return;
    setCancelling(true);
    try {
      const res = await eventService.deleteEvent(eventId, user.uid);
      if (res?.refundedCount > 0) {
        toast.success(`Event cancelled and ${res.refundedCount} paid ticket(s) refunded`);
      } else {
        toast.success('Event cancelled');
      }
      loadEvent();
    } catch (error) {
      __log.error('Cancel event failed:', error);
      toast.error(error.message || 'Failed to cancel event');
    } finally {
      setCancelling(false);
    }
  }, [eventId, user?.uid, eventService, loadEvent, confirm]);

  // Organizer: check an attendee in (server-authoritative, organizer-only).
  const handleCheckIn = useCallback(async (attendeeId) => {
    try {
      await eventService.checkInAttendee(eventId, attendeeId, user.uid);
      toast.success('Attendee checked in');
      loadEvent();
    } catch (error) {
      __log.error('Check-in failed:', error);
      toast.error(error.message || 'Failed to check in attendee');
    }
  }, [eventId, user?.uid, eventService, loadEvent]);

  const handleTicketCodeCheckIn = useCallback(async (e) => {
    e.preventDefault();
    const code = ticketCodeInput.trim().toUpperCase();
    if (!code || checkingInCode) return;
    setCheckingInCode(true);
    try {
      const res = await eventService.checkInAttendee(eventId, null, user.uid, code);
      toast.success(res?.alreadyCheckedIn ? 'Attendee already checked in' : `Ticket ${code} checked in`);
      setTicketCodeInput('');
      loadEvent();
    } catch (error) {
      __log.error('Ticket code check-in failed:', error);
      toast.error(error?.message || 'Could not check in ticket code');
    } finally {
      setCheckingInCode(false);
    }
  }, [ticketCodeInput, checkingInCode, eventId, user?.uid, eventService, loadEvent]);

  // Organizer: promote the next waitlisted attendee.
  const handlePromote = useCallback(async () => {
    setPromoting(true);
    try {
      const promotedUserId = await eventService.promoteFromWaitlist(eventId);
      if (promotedUserId) toast.success('Next waitlisted attendee promoted');
      else toast.info('No one is on the waitlist');
      loadEvent();
    } catch (error) {
      __log.error('Promote waitlist failed:', error);
      toast.error(error.message || 'Failed to promote waitlist');
    } finally {
      setPromoting(false);
    }
  }, [eventId, eventService, loadEvent]);

  // Attendee: submit (or update) a 1-5 rating. Server enforces registered-only.
  const handleSubmitFeedback = useCallback(async (rating) => {
    if (!isAuthenticated) {
      toast.error('Please sign in to rate this event');
      return;
    }
    setSubmittingFeedback(true);
    try {
      await eventService.submitFeedback(eventId, user.uid, rating);
      setMyRating(rating);
      toast.success('Thanks for your feedback!');
      loadEvent();
    } catch (error) {
      __log.error('Feedback failed:', error);
      toast.error(error.message || 'Failed to submit feedback');
    } finally {
      setSubmittingFeedback(false);
    }
  }, [isAuthenticated, eventId, user?.uid, eventService, loadEvent]);

  // Copy a canonical link to this event so "Copy Event Link" / "Share Event"
  // actually hand the user a working URL.
  const handleCopyEventLink = useCallback(async () => {
    try {
      await copyToClipboard(`${window.location.origin}/event/${eventId}`);
      toast.success('Event link copied');
    } catch {
      toast.error('Could not copy link');
    }
  }, [eventId]);

  const handleShareEvent = useCallback(async () => {
    const url = `${window.location.origin}/event/${eventId}`;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: event?.title || 'Arvdoul event', url });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    handleCopyEventLink();
  }, [eventId, event?.title, handleCopyEventLink]);

  // Check registration status
  const isRegistered = ['registered', 'checked_in'].includes(event?.attendees?.[user?.uid]?.status);
  const isWaitlisted = ['waitlist', 'waitlisted'].includes(event?.attendees?.[user?.uid]?.status);
  const isInterested = event?.attendees?.[user?.uid]?.status === 'interested';
  const handleNotifyAttendees = useCallback(async () => {
    const title = notifyTitle.trim();
    const message = notifyMessage.trim();
    if (!title || !message) {
      toast.error('Add a title and a message');
      return;
    }
    setNotifying(true);
    try {
      const result = await eventService.notifyAttendees(eventId, title, message);
      toast.success(result.notified === 1
        ? 'Notified 1 attendee'
        : `Notified ${result.notified} attendees`);
      if (result.capped) toast.message('Large event: the first 200 attendees were notified.');
      setNotifyOpen(false);
      setNotifyTitle('');
      setNotifyMessage('');
    } catch (err) {
      toast.error(err?.message || 'Could not notify attendees');
    } finally {
      setNotifying(false);
    }
  }, [eventId, notifyTitle, notifyMessage, eventService]);

  const isOrganizer = event?.organizerId === user?.uid;

  // Get event status
  const getEventStatus = () => {
    if (!event?.startDate) return null;
    const start = toValidDate(event.startDate);
    if (!start) return null;
    const end = toValidDate(event.endDate);
    const now = new Date();

    if (event.status === 'cancelled') return { text: 'Cancelled', className: 'bg-rose-600 text-white' };
    if (event.status === 'ended' || (end && isPast(end))) return { text: 'Ended', className: 'bg-slate-600 text-white' };
    if (event.status === 'live' || (now >= start && (!end || now <= end))) return { text: 'Live Now', className: 'bg-rose-500 text-white animate-pulse' };
    if (isToday(start)) return { text: 'Today', className: 'bg-amber-500 text-white' };
    if (isFuture(start)) return { text: 'Upcoming', className: 'bg-emerald-500 text-white' };
    return null;
  };

  if (loading && !event) {
    return (
      <div className="min-h-screen bg-[#F6F8FC] dark:bg-[#03071B] flex items-center justify-center">
        <div className="w-12 h-12 border-4 border-arvdoul-purple border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="min-h-screen bg-[#F6F8FC] dark:bg-[#03071B] flex items-center justify-center">
        <div className="text-center space-y-3">
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Event not found
          </h2>
          <button
            type="button"
            onClick={() => navigate('/event')}
            className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-purple-600 dark:text-purple-300 hover:underline"
          >
            Back to Events
          </button>
        </div>
      </div>
    );
  }

  const startDate = toValidDate(event.startDate);
  const endDate = toValidDate(event.endDate);
  const status = getEventStatus();
  const safeDigitalLink = event.type === 'digital' || event.type === 'hybrid'
    ? sanitizeExternalUrl(event.location)
    : null;
  const registrationOpen =
    event.status !== 'cancelled' &&
    event.status !== 'ended' &&
    event.status !== 'archived' &&
    (!startDate
      ? true
      : endDate
        ? !isPast(endDate)
        : (isFuture(startDate) || event.status === 'live' || isToday(startDate)));

  return (
    <div className="min-h-screen bg-[#F6F8FC] dark:bg-[#03071B]">
      {/* Hero */}
      <div className="relative h-64 md:h-80 bg-[#03071B]">
        {event.coverImage ? (
          <LazyImage
            src={event.coverImage}
            alt={event.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full" style={{ background: BRAND_GRADIENT }} />
        )}

        {/* Overlay */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/25" />

        {/* Top Bar: Back Button top-left, Status & Type Pills top-right */}
        <div className="absolute top-4 inset-x-4 flex items-start justify-between gap-3">
          <button
            type="button"
            aria-label="Go back"
            onClick={() => navigate(-1)}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center bg-black/45 hover:bg-black/65 border border-white/15 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${blurEnabled ? 'backdrop-blur-md' : ''}`}
          >
            <ArrowLeft className="w-5 h-5 text-white" />
          </button>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {status && (
              <span className={`px-3 py-1.5 text-xs font-bold rounded-full shadow-sm ${status.className}`}>
                {status.text}
              </span>
            )}
            {event.type === 'digital' && (
              <span className={`px-3 py-1.5 bg-sky-500/85 text-white text-xs font-semibold rounded-full flex items-center gap-1.5 ${blurEnabled ? 'backdrop-blur-sm' : ''}`}>
                <Video className="w-3.5 h-3.5" />
                Digital
              </span>
            )}
            {event.type === 'physical' && (
              <span className={`px-3 py-1.5 bg-emerald-500/85 text-white text-xs font-semibold rounded-full flex items-center gap-1.5 ${blurEnabled ? 'backdrop-blur-sm' : ''}`}>
                <MapPin className="w-3.5 h-3.5" />
                Physical
              </span>
            )}
            {event.type === 'hybrid' && (
              <span className={`px-3 py-1.5 bg-purple-500/85 text-white text-xs font-semibold rounded-full flex items-center gap-1.5 ${blurEnabled ? 'backdrop-blur-sm' : ''}`}>
                <Globe className="w-3.5 h-3.5" />
                Hybrid
              </span>
            )}
          </div>
        </div>

        {/* Event Info Overlay */}
        <div className="absolute bottom-0 left-0 right-0 p-6 text-white">
          <div className="max-w-4xl mx-auto">
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-bold mb-2">{event.title}</h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-white/90 tabular-nums">
              {startDate && (
                <>
                  <div className="flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 shrink-0" />
                    <span>{format(startDate, 'EEEE, MMMM d, yyyy')}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-4 h-4 shrink-0" />
                    <span>{format(startDate, 'h:mm a')}</span>
                    {endDate && <span>- {format(endDate, 'h:mm a')}</span>}
                  </div>
                </>
              )}
              {event.location && (
                <div className="flex items-center gap-1.5 min-w-0">
                  <MapPin className="w-4 h-4 shrink-0" />
                  <span className="truncate max-w-xs">{event.location}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 py-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Content */}
          <div className="lg:col-span-2 space-y-6">
            {/* Tabs */}
            <div className="bg-white dark:bg-[#090F2D] rounded-2xl border border-slate-200/90 dark:border-white/[0.08] overflow-hidden shadow-sm">
              <div className="flex border-b border-slate-200/80 dark:border-white/[0.08]">
                {['details', 'schedule', 'attendees'].map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`
                      flex-1 min-h-[44px] py-3 text-sm font-semibold transition-colors capitalize
                      ${activeTab === tab
                        ? 'border-b-2 border-arvdoul-purple text-arvdoul-purple dark:text-purple-300'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}
                    `}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="p-6">
                {/* Details Tab */}
                {activeTab === 'details' && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                  >
                    <h2 className="text-lg font-bold text-slate-900 dark:text-white mb-4">
                      About This Event
                    </h2>

                    {event.description ? (
                      <div className="text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                        <RichText text={event.description} />
                      </div>
                    ) : (
                      <p className="text-slate-500 dark:text-slate-400 italic">No description provided</p>
                    )}

                    {/* Stats */}
                    <div className="grid grid-cols-3 gap-4 mt-8">
                      <div className="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-xl">
                        <div className="text-2xl font-bold text-indigo-600">
                          {typeof event.stats?.attendeeCount === 'number' ? event.stats.attendeeCount : '—'}
                        </div>
                        <div className="text-sm text-gray-500">Attending</div>
                      </div>
                      {typeof event.stats?.interestedCount === 'number' && event.stats.interestedCount > 0 && (
                        <div className="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-xl">
                          <div className="text-2xl font-bold text-indigo-600">
                            {event.stats.interestedCount}
                          </div>
                          <div className="text-sm text-gray-500">Interested</div>
                        </div>
                      )}
                      {event.capacity > 0 && (
                        <div className="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-xl">
                          <div className="text-2xl font-bold text-indigo-600">
                            {event.capacity}
                          </div>
                          <div className="text-sm text-gray-500">Capacity</div>
                        </div>
                      )}
                      <div className="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-xl">
                        <div className="text-2xl font-bold text-indigo-600">
                          {typeof event.stats?.waitlistCount === 'number' ? event.stats.waitlistCount : '—'}
                        </div>
                        <div className="text-sm text-gray-500">Waitlisted</div>
                      </div>
                      {typeof event.stats?.feedbackScore === 'number' && event.stats.feedbackScore > 0 && (
                        <div className="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-xl">
                          <div className="text-2xl font-bold text-indigo-600">
                            {event.stats.feedbackScore.toFixed(1)}
                          </div>
                          <div className="text-sm text-gray-500">Rating</div>
                        </div>
                      )}
                    </div>

                    {/* Progress bar for capacity */}
                    {event.capacity > 0 && stats && (
                      <div className="mt-4">
                        <div className="flex justify-between text-sm mb-1">
                          <span className="text-gray-500">Capacity</span>
                          <span className="text-gray-700 dark:text-gray-300">
                            {stats.registered} / {event.capacity}
                          </span>
                        </div>
                        <div className="h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                          <div 
                            className={`h-full transition-all ${stats.isFull ? 'bg-red-500' : 'bg-indigo-500'}`}
                            style={{ width: `${Math.min(stats.attendeePercentage, 100)}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </motion.div>
                )}

                {/* Schedule Tab */}
                {activeTab === 'schedule' && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                  >
                    <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-4">
                      Event Schedule
                    </h2>
                    
                    {event.schedule && event.schedule.length > 0 ? (
                      <div className="space-y-4">
                        {event.schedule.map((item, index) => (
                          <div 
                            key={index}
                            className="flex gap-4 p-4 bg-gray-50 dark:bg-gray-700 rounded-xl"
                          >
                            <div className="text-indigo-600 dark:text-indigo-400 font-medium">
                              {item.startTime}
                            </div>
                            <div>
                              <p className="font-medium text-gray-900 dark:text-white">{item.title}</p>
                              {item.description && (
                                <p className="text-sm text-gray-500 mt-1">{item.description}</p>
                              )}
                              {item.speaker && (
                                <p className="text-sm text-indigo-600 dark:text-indigo-400 mt-1">
                                  Speaker: {item.speaker}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-gray-500 italic">No schedule provided</p>
                    )}
                  </motion.div>
                )}

                {/* Attendees Tab */}
                {activeTab === 'attendees' && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                  >
                    <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-4">
                      Attendees
                    </h2>
                    {isOrganizer && (
                      <form onSubmit={handleTicketCodeCheckIn} className="mb-4 flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={ticketCodeInput}
                          onChange={(e) => setTicketCodeInput(e.target.value)}
                          placeholder="Enter ticket code (e.g. TKT-XXXX)"
                          aria-label="Check in by ticket code"
                          className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/15 bg-white dark:bg-[#03071B] text-sm font-mono uppercase text-slate-900 dark:text-white outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!ticketCodeInput.trim() || checkingInCode}
                          style={{ background: BRAND_GRADIENT }}
                          className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {checkingInCode ? 'Checking in…' : 'Check in code'}
                        </button>
                      </form>
                    )}
                    
                    {rosterLoading ? (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                        {[0, 1, 2, 3].map((i) => (
                          <div key={i} className="p-3 bg-gray-50 dark:bg-gray-700 rounded-xl text-center animate-pulse">
                            <div className="w-16 h-16 mx-auto rounded-full bg-gray-200 dark:bg-gray-600 mb-2" />
                            <div className="h-4 w-20 mx-auto rounded bg-gray-200 dark:bg-gray-600" />
                          </div>
                        ))}
                      </div>
                    ) : attendeeRoster && attendeeRoster.length > 0 ? (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                        {attendeeRoster.slice(0, 16).map((attendee) => (
                          <div
                            key={attendee.id}
                            className="p-3 bg-gray-50 dark:bg-gray-700 rounded-xl text-center"
                          >
                            <button
                              type="button"
                              aria-label={`View ${resolveActorName([attendee.displayName, attendee.username], attendee.id)} profile`}
                              className="cursor-pointer w-full"
                              onClick={() => navigate(`/profile/${attendee.id}`)}
                            >
                              <LazyImage
                                src={getSafeAvatarUrl(attendee.photoURL, attendee.displayName || attendee.username || '', attendee.id)}
                                alt=""
                                className="w-16 h-16 mx-auto rounded-full object-cover mb-2 bg-gray-200 dark:bg-gray-600"
                              />
                              <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                                {resolveActorName([attendee.displayName, attendee.username], attendee.id)}
                              </p>
                            </button>
                            {attendee.status === 'checked_in' ? (
                              <span className="text-xs text-green-600 flex items-center justify-center gap-1 mt-1">
                                <Check className="w-3 h-3" />
                                Checked In
                              </span>
                            ) : isOrganizer ? (
                              <button
                                type="button"
                                onClick={() => handleCheckIn(attendee.id)}
                                className="mt-1 text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                              >
                                Check in
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {!rosterLoading && attendeeRoster && attendeeRoster.length > 0 && (
                      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                        Showing {Math.min(16, attendeeRoster.length)} of {attendeeRoster.totalCount || attendeeRoster.length}
                        {attendeeRoster.truncated ? ' (roster limited to 200)' : ''}
                      </p>
                    )}
                    {!rosterLoading && attendeeRoster && attendeeRoster.length === 0 && (
                      Object.keys(event.attendees || {}).length > 0 ? (
                        <p className="text-gray-500 italic">
                          The attendee list is only visible to the organizer and to attendees.
                        </p>
                      ) : (
                        <p className="text-gray-500 italic">No attendees yet</p>
                      )
                    )}

                    {(event.stats?.waitlistCount || 0) > 0 && (
                      <div className="mt-6">
                        <h3 className="font-medium text-gray-900 dark:text-white mb-2">
                          Waitlist ({event.stats.waitlistCount})
                        </h3>
                        <p className="text-sm text-gray-500">
                          {event.stats.waitlistCount} people are on the waitlist
                        </p>
                        {isOrganizer && (
                          <button
                            type="button"
                            onClick={handlePromote}
                            disabled={promoting}
                            className="mt-3 px-4 py-2 text-sm bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium disabled:opacity-50"
                          >
                            {promoting ? 'Promoting...' : 'Promote next attendee'}
                          </button>
                        )}
                      </div>
                    )}
                  </motion.div>
                )}
              </div>
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Registration Card */}
            <div className="bg-white dark:bg-[#090F2D] rounded-2xl p-6 border border-slate-200/90 dark:border-white/[0.08] shadow-sm sticky top-24">
              <h3 className="font-bold text-slate-900 dark:text-white mb-4">
                {isOrganizer ? 'Event Management' : 'Register for Event'}
              </h3>

              {/* Organizer view */}
              {isOrganizer ? (
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => navigate(`/event/${eventId}/edit`)}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full min-h-[44px] py-3 text-white rounded-xl font-semibold hover:brightness-105 transition-all flex items-center justify-center gap-2"
                  >
                    <Settings className="w-5 h-5" />
                    Edit Event
                  </button>
                  <div className="p-4 bg-slate-50 dark:bg-white/[0.04] rounded-xl">
                    <p className="text-sm text-slate-500 dark:text-slate-400 mb-2">Share your event</p>
                    <button
                      type="button"
                      onClick={handleCopyEventLink}
                      className="w-full min-h-[44px] py-2 border border-slate-300 dark:border-white/15 rounded-lg text-slate-700 dark:text-slate-200 text-sm font-medium flex items-center justify-center gap-2 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors"
                    >
                      <Share2 className="w-4 h-4" />
                      Copy Event Link
                    </button>
                  </div>
                  {event.status !== 'cancelled' && (
                    <div className="space-y-2">
                      {notifyOpen ? (
                        <div className="space-y-2">
                          <input
                            type="text"
                            value={notifyTitle}
                            onChange={(e) => setNotifyTitle(e.target.value)}
                            maxLength={120}
                            aria-label="Announcement title"
                            placeholder="Announcement title"
                            className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-[#03071B] text-slate-900 dark:text-white"
                          />
                          <textarea
                            value={notifyMessage}
                            onChange={(e) => setNotifyMessage(e.target.value)}
                            maxLength={500}
                            rows={3}
                            aria-label="Announcement message"
                            placeholder="What should attendees know?"
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-[#03071B] text-slate-900 dark:text-white"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={handleNotifyAttendees}
                              disabled={notifying}
                              style={{ background: BRAND_GRADIENT }}
                              className="flex-1 min-h-[44px] py-2 text-white rounded-lg text-sm font-semibold disabled:opacity-50 hover:brightness-105"
                            >
                              {notifying ? 'Sending...' : 'Send to attendees'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setNotifyOpen(false)}
                              className="min-h-[44px] px-3 py-2 border border-slate-300 dark:border-white/15 rounded-lg text-sm text-slate-700 dark:text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setNotifyOpen(true)}
                          className="w-full min-h-[44px] py-2 border border-slate-300 dark:border-white/15 rounded-lg text-slate-700 dark:text-slate-200 text-sm font-medium flex items-center justify-center gap-2 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors"
                        >
                          <Megaphone className="w-4 h-4" />
                          Notify attendees
                        </button>
                      )}
                    </div>
                  )}
                  {event.status !== 'cancelled' && (
                    <button
                      type="button"
                      onClick={handleCancelEvent}
                      disabled={cancelling}
                      className="w-full min-h-[44px] py-3 border border-rose-300 dark:border-rose-500/40 text-rose-600 dark:text-rose-400 rounded-xl font-medium hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      <X className="w-5 h-5" />
                      {cancelling ? 'Cancelling...' : 'Cancel Event'}
                    </button>
                  )}
                </div>
              ) : isRegistered || isWaitlisted ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl">
                    <Check className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <div>
                      <p className="font-medium text-emerald-800 dark:text-emerald-300">
                        {isRegistered ? 'You\'re registered!' : 'On the waitlist'}
                      </p>
                      <p className="text-sm text-emerald-600 dark:text-emerald-400">
                        {isRegistered ? 'See you there!' : 'We\'ll notify you if a spot opens up'}
                      </p>
                    </div>
                  </div>
                  {myTicket?.status === 'active' && (
                    <div className="p-4 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.04] space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>Ticket Pass · {myTicket.tierName || 'General'}</span>
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">Active</span>
                      </div>
                      <p className="font-mono text-sm font-bold text-slate-900 dark:text-white tracking-wider">
                        {myTicket.ticketCode}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                        Paid: {formatCountUnknown(myTicket.coinsPaid)} coins
                      </p>
                      <button
                        type="button"
                        disabled={refundingTicket}
                        onClick={handleRefundTicket}
                        className="w-full min-h-[44px] py-2 border border-rose-300 dark:border-rose-500/40 text-rose-600 dark:text-rose-400 rounded-xl text-xs font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-50"
                      >
                        {refundingTicket ? 'Refunding...' : 'Request Ticket Refund'}
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={refundingTicket}
                    onClick={handleCancelRegistration}
                    className="w-full min-h-[44px] py-3 border border-rose-300 dark:border-rose-500/40 text-rose-600 dark:text-rose-400 rounded-xl font-medium hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-50"
                  >
                    {refundingTicket ? 'Processing...' : 'Cancel Registration'}
                  </button>
                  {isRegistered && (
                    <div className="p-4 bg-slate-50 dark:bg-white/[0.04] rounded-xl">
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                        {myRating > 0 ? 'Your rating' : 'Rate this event'}
                      </p>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            disabled={submittingFeedback}
                            aria-label={`Rate ${star} star${star > 1 ? 's' : ''}`}
                            onClick={() => handleSubmitFeedback(star)}
                            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-2xl leading-none transition-colors disabled:opacity-50 ${
                              star <= myRating ? 'text-amber-400' : 'text-slate-300 dark:text-slate-600 hover:text-amber-300'
                            }`}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : event.status === 'cancelled' ? (
                <div className="p-4 bg-rose-50 dark:bg-rose-950/30 rounded-xl text-center">
                  <X className="w-8 h-8 text-rose-500 mx-auto mb-2" />
                  <p className="font-medium text-rose-800 dark:text-rose-300">
                    Event Cancelled
                  </p>
                  <p className="text-sm text-rose-600 dark:text-rose-400 mt-1">
                    This event has been cancelled
                  </p>
                </div>
              ) : registrationOpen ? (
                <div className="space-y-3">
                  {/* Ticket Selection */}
                  {(event.tickets?.tiers?.length > 1 || (event.tickets?.isFree !== true && event.tickets?.tiers?.length === 1)) && (
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
                        Select Ticket
                      </label>
                      <div className="space-y-2">
                        {event.tickets.tiers.map((tier, index) => {
                          const tierCoins = resolveTierCoins(tier);
                          return (
                            <label
                              key={index}
                              className={`
                                min-h-[44px] flex items-center justify-between p-3 rounded-xl border-2 cursor-pointer transition-all
                                ${selectedTicket === tier.name
                                  ? 'border-arvdoul-purple bg-purple-50 dark:bg-purple-500/15'
                                  : 'border-slate-200 dark:border-white/10 hover:border-slate-300 dark:hover:border-white/25'}
                              `}
                            >
                              <div className="flex items-center gap-3">
                                <input
                                  type="radio"
                                  name="ticket"
                                  checked={selectedTicket === tier.name}
                                  onChange={() => setSelectedTicket(tier.name)}
                                  className="sr-only"
                                />
                                <div>
                                  <p className="font-medium text-slate-900 dark:text-white">{tier.name}</p>
                                  <p className="text-sm text-slate-500 dark:text-slate-400 tabular-nums">
                                    {tier.quantity} available
                                  </p>
                                </div>
                              </div>
                              <div className="text-right tabular-nums">
                                <span className="block font-bold text-slate-900 dark:text-white">
                                  {tierCoins === 0 ? 'Free' : `$${Number(tier.price || tierCoins / COINS_PER_DOLLAR).toFixed(2)}`}
                                </span>
                                {tierCoins > 0 && (
                                  <span className="text-xs text-slate-500 dark:text-slate-400">
                                    {tierCoins.toLocaleString()} coins
                                  </span>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activeTierCoins > 0 && !paidEventsEnabled && (
                    <p className="text-xs text-amber-600 dark:text-amber-300">
                      Paid event ticketing is temporarily paused. Please check back soon.
                    </p>
                  )}

                  <button
                    type="button"
                    onClick={handleRegister}
                    disabled={registering || (activeTierCoins > 0 && !paidEventsEnabled && !stats?.isFull)}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full min-h-[44px] py-3 text-white rounded-xl font-semibold hover:brightness-105 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    <Ticket className="w-5 h-5" />
                    {registering ? 'Processing...' :
                      stats?.isFull ? 'Join Waitlist' :
                      activeTierCoins === 0 ? 'Register (Free)' : `Buy Ticket · ${activeTierCoins.toLocaleString()} coins`}
                  </button>

                  {isInterested ? (
                    <div className="space-y-2">
                      <div className="p-3 bg-purple-50 dark:bg-purple-500/15 rounded-xl text-sm text-purple-700 dark:text-purple-200 font-medium text-center">
                        You're marked Interested
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleInterested(true)}
                        disabled={registering}
                        className="w-full min-h-[44px] py-2.5 border border-slate-300 dark:border-white/15 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium hover:bg-slate-50 dark:hover:bg-white/10 transition-colors disabled:opacity-50"
                      >
                        Remove Interested
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleToggleInterested(false)}
                      disabled={registering}
                      className="w-full min-h-[44px] py-2.5 border border-purple-300 dark:border-purple-500/40 text-purple-700 dark:text-purple-300 rounded-xl text-sm font-medium hover:bg-purple-50 dark:hover:bg-purple-500/10 transition-colors disabled:opacity-50"
                    >
                      Mark Interested
                    </button>
                  )}

                  <p className="text-xs text-center text-slate-500 dark:text-slate-400">
                    By registering, you agree to the event terms
                  </p>
                </div>
              ) : (
                <div className="p-4 bg-slate-50 dark:bg-white/[0.04] rounded-xl text-center">
                  <p className="text-slate-500 dark:text-slate-400">Registration is closed</p>
                </div>
              )}

              {/* Share */}
              <button
                type="button"
                onClick={handleShareEvent}
                className="w-full min-h-[44px] mt-4 py-2 border border-slate-300 dark:border-white/15 rounded-xl text-slate-700 dark:text-slate-200 text-sm font-medium flex items-center justify-center gap-2 hover:bg-slate-50 dark:hover:bg-white/10 transition-colors"
              >
                <Share2 className="w-4 h-4" />
                Share Event
              </button>
            </div>

            {/* Date & Time Card */}
            <div className="bg-white dark:bg-[#090F2D] rounded-2xl p-6 border border-slate-200/90 dark:border-white/[0.08] shadow-sm">
              <h3 className="font-bold text-slate-900 dark:text-white mb-4">
                Date &amp; Time
              </h3>
              <div className="space-y-3">
                {startDate && (
                  <div className="flex items-start gap-3">
                    <Calendar className="w-5 h-5 text-arvdoul-purple mt-0.5 shrink-0" />
                    <div className="tabular-nums">
                      <p className="font-medium text-slate-900 dark:text-white">
                        {format(startDate, 'EEEE, MMMM d, yyyy')}
                      </p>
                      <p className="text-sm text-slate-500 dark:text-slate-400">
                        {format(startDate, 'h:mm a')}
                        {endDate && ` - ${format(endDate, 'h:mm a')}`}
                      </p>
                    </div>
                  </div>
                )}
                {event.location && (
                  <div className="flex items-start gap-3">
                    <MapPin className="w-5 h-5 text-arvdoul-purple mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-white">
                        {event.type === 'digital' ? 'Online Event' : 'Location'}
                      </p>
                      <p className="text-sm text-slate-500 dark:text-slate-400 break-words">{event.location}</p>
                      {safeDigitalLink && (
                        <a href={safeDigitalLink} target="_blank" rel="noopener noreferrer" className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-arvdoul-purple hover:underline mt-1">
                          <span>Join Link</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EventDetailScreen;
