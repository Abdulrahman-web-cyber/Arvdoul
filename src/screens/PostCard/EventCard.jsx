// src/screens/PostCard/EventCard.jsx

import { logger as __log } from '../../utils/Logger.js';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import {
  Calendar,
  MapPin,
  CheckCircle,
  Clock,
  UserPlus,
  UserCheck,
  Video,
  Globe,
  ExternalLink,
} from 'lucide-react';
import { format, differenceInDays, differenceInHours, differenceInMinutes } from 'date-fns';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

const toDate = (dateish) => {
  if (!dateish) return null;
  if (typeof dateish?.toDate === 'function') return dateish.toDate();
  const d = new Date(dateish);
  return Number.isNaN(d.getTime()) ? null : d;
};

const truncateSafe = (str, maxLen) => {
  if (!str || str.length <= maxLen) return str;
  const trimmed = str.slice(0, maxLen);
  const lastSpace = trimmed.lastIndexOf(' ');
  return lastSpace > 0 ? `${trimmed.slice(0, lastSpace)}…` : `${trimmed}…`;
};

function getCountdownDetails(startDate) {
  if (!startDate) return { text: '', urgent: false };
  const now = new Date();
  const diff = startDate - now;
  if (diff <= 0) return { text: 'Live now', urgent: true };
  const days = differenceInDays(startDate, now);
  const hours = differenceInHours(startDate, now) % 24;
  const minutes = differenceInMinutes(startDate, now) % 60;
  const urgent = days === 0 && hours < 6;
  let text = '';
  if (days > 0) text = `${days}d ${hours}h`;
  else if (hours > 0) text = `${hours}h ${minutes}m`;
  else text = `${Math.max(1, minutes)}m`;
  return { text, urgent };
}

const EventCard = React.memo(({
  event,
  currentUser,
  tokens = {},
  userStatus,
  onRSVP,
  onOpenEvent,
  hostName = null,
  hostUsername = null,
  hostVerified = false,
}) => {
  const { blurEnabled } = useAdaptiveMaterial();
  const [optimisticStatus, setOptimisticStatus] = useState(userStatus);
  const [isLoading, setIsLoading] = useState(false);
  const rsvpLock = useRef(false);

  useEffect(() => {
    setOptimisticStatus(userStatus);
  }, [userStatus]);

  const startDate = useMemo(
    () => toDate(event?.startTime || event?.startDate || event?.date),
    [event]
  );
  const endDate = useMemo(() => toDate(event?.endDate), [event?.endDate]);

  const attendeeCount = typeof event?.stats?.attendeeCount === 'number'
    ? event.stats.attendeeCount
    : (typeof event?.attendeeCount === 'number' ? event.attendeeCount : null);
  const interestedCount = typeof event?.interestedCount === 'number'
    ? event.interestedCount
    : (event && event.stats && typeof event.stats.interestedCount === 'number'
      ? event.stats.interestedCount
      : null);
  const hostDisplay =
    hostUsername ||
    hostName ||
    event?.host?.username ||
    event?.host?.name ||
    event?.authorUsername ||
    event?.authorName ||
    null;
  const isVerified = Boolean(hostVerified || event?.host?.verified);
  const shortDescription =
    event?.shortDescription ||
    event?.description ||
    (event?.content ? truncateSafe(event.content, 110) : '');

  const [countdown, setCountdown] = useState(() => getCountdownDetails(startDate));
  useEffect(() => {
    if (!startDate) return undefined;
    const updateCountdown = () => setCountdown(getCountdownDetails(startDate));
    updateCountdown();
    const interval = setInterval(updateCountdown, 15000);
    return () => clearInterval(interval);
  }, [startDate]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- countdown.text drives time ticks cleanly
  const now = useMemo(() => new Date(), [countdown.text]);
  const isCancelled = event?.status === 'cancelled';
  const isEnded = !isCancelled && ((endDate && now > endDate) || event?.status === 'ended');
  const isLive = !isCancelled && !isEnded && Boolean(startDate && startDate <= now && (!endDate || now < endDate));

  const handleRSVP = useCallback(async (newStatus) => {
    if (!currentUser || isLoading || rsvpLock.current) return;
    if (typeof onRSVP !== 'function') {
      onOpenEvent?.(event);
      return;
    }
    rsvpLock.current = true;
    setIsLoading(true);

    const previousStatus = optimisticStatus;
    const finalStatus = previousStatus === newStatus ? null : newStatus;
    setOptimisticStatus(finalStatus);

    try {
      await onRSVP(finalStatus);
    } catch (err) {
      setOptimisticStatus(previousStatus);
      toast.error('RSVP failed. Please try again.');
      __log.error('RSVP error:', err);
    } finally {
      setIsLoading(false);
      rsvpLock.current = false;
    }
  }, [currentUser, isLoading, optimisticStatus, onRSVP, onOpenEvent, event]);

  if (!event) return null;

  const bannerUrl = event.banner || event.coverImage || '';
  const hasBanner = typeof bannerUrl === 'string' && bannerUrl.trim() !== '';
  const eventType = event.type || (event.location ? 'physical' : 'digital');
  const TypeIcon = eventType === 'hybrid' ? Globe : eventType === 'digital' ? Video : MapPin;
  const typeLabel = eventType === 'hybrid' ? 'Hybrid' : eventType === 'digital' ? 'Digital' : 'In Person';

  const isGoingOrWaitlisted = optimisticStatus === 'going' || optimisticStatus === 'waitlisted';
  const isInterested = optimisticStatus === 'interested';

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      className={`relative overflow-hidden rounded-2xl border transition-all duration-200 ${blurEnabled ? 'backdrop-blur-sm' : ''} ${
        isLive ? 'border-purple-500/45 shadow-md' : 'border-slate-200/80 dark:border-white/10 shadow-sm'
      }`}
      style={{
        backgroundColor: tokens.cardBg || undefined,
        borderColor: tokens.border || undefined,
      }}
    >
      {/* Clickable Cover Hero */}
      <button
        type="button"
        onClick={() => onOpenEvent?.(event)}
        aria-label={`Open event ${event.title || 'details'}`}
        className="relative block w-full h-32 sm:h-36 overflow-hidden text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
      >
        {hasBanner ? (
          <>
            <LazyImage src={bannerUrl} alt={event.title || 'Event cover'} className="w-full h-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-black/10" />
          </>
        ) : (
          <div className="relative w-full h-full overflow-hidden flex flex-col items-center justify-center" style={{ background: BRAND_GRADIENT }}>
            <Calendar className="w-8 h-8 text-white/90 mb-1" />
            <span className="text-xs font-bold tracking-wider uppercase text-white/90">
              {event.category || typeLabel} Event
            </span>
          </div>
        )}

        {/* Top Badges */}
        <div className="absolute top-2.5 inset-x-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {isLive && (
              <span className="px-2.5 py-1 rounded-full bg-rose-500 text-white text-[11px] font-bold flex items-center gap-1.5 shadow-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                LIVE
              </span>
            )}
            {isEnded && (
              <span className="px-2.5 py-1 rounded-full bg-slate-800/85 text-white text-[11px] font-semibold">
                Ended
              </span>
            )}
            {isCancelled && (
              <span className="px-2.5 py-1 rounded-full bg-rose-600 text-white text-[11px] font-semibold">
                Cancelled
              </span>
            )}
          </div>

          <span
            className={`px-2.5 py-1 rounded-full bg-black/55 border border-white/15 text-white text-[11px] font-semibold flex items-center gap-1 ${blurEnabled ? 'backdrop-blur-md' : ''}`}
          >
            <TypeIcon className="w-3 h-3" aria-hidden="true" />
            <span>{typeLabel}</span>
          </span>
        </div>
      </button>

      {/* Body */}
      <div className="p-3.5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          {/* Date Block */}
          <div
            className="flex flex-col items-center justify-center rounded-xl px-2.5 py-1.5 text-white shadow-sm shrink-0 min-w-[60px] tabular-nums"
            style={{ background: BRAND_GRADIENT }}
          >
            <span className="text-[11px] font-bold uppercase tracking-wide leading-tight">
              {startDate ? format(startDate, 'MMM') : 'TBD'}
            </span>
            <span className="text-base font-extrabold leading-tight">
              {startDate ? format(startDate, 'd') : '—'}
            </span>
            {startDate && (
              <span className="text-[11px] text-white/90 leading-tight">
                {format(startDate, 'h:mm a')}
              </span>
            )}
          </div>

          {/* Event Title & Meta */}
          <div className="min-w-0 flex-1 space-y-1">
            <button
              type="button"
              onClick={() => onOpenEvent?.(event)}
              className="text-left block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
            >
              <h3
                className="text-sm sm:text-base font-bold leading-snug line-clamp-2 hover:underline"
                style={{ color: tokens.text || undefined }}
              >
                {event.title || 'Untitled Event'}
              </h3>
            </button>

            <div
              className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs"
              style={{ color: tokens.textSecondary || undefined }}
            >
              {hostDisplay && (
                <span className="inline-flex items-center gap-1">
                  <span>Hosted by</span>
                  <span className="font-semibold" style={{ color: tokens.text || undefined }}>
                    {hostDisplay}
                  </span>
                  {isVerified && <CheckCircle className="w-3.5 h-3.5 text-blue-500 shrink-0" aria-hidden="true" />}
                </span>
              )}
              {event.location && (
                <span className="inline-flex items-center gap-1 min-w-0 max-w-full">
                  <MapPin className="w-3.5 h-3.5 shrink-0 text-arvdoul-purple" aria-hidden="true" />
                  <span className="truncate">{event.location}</span>
                </span>
              )}
            </div>
          </div>

          {/* Countdown Pill */}
          {!isEnded && !isCancelled && startDate && countdown.text && (
            <div
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 tabular-nums ${
                countdown.urgent
                  ? 'bg-rose-500/15 text-rose-500 dark:text-rose-300 border border-rose-500/25'
                  : 'bg-slate-200/75 dark:bg-white/10 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Clock className="w-3 h-3" aria-hidden="true" />
              <span>{countdown.text}</span>
            </div>
          )}
        </div>

        {shortDescription && (
          <p
            className="text-xs leading-relaxed line-clamp-2"
            style={{ color: tokens.textSecondary || undefined }}
          >
            {shortDescription}
          </p>
        )}

        {/* Counts + Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-xs tabular-nums" style={{ color: tokens.textSecondary || undefined }}>
            <span>
              <strong className="font-semibold" style={{ color: tokens.text || undefined }}>
                {attendeeCount === null ? '—' : attendeeCount}
              </strong>{' '}
              going
            </span>
            {interestedCount !== null && interestedCount > 0 && (
              <span>
                · <strong className="font-semibold" style={{ color: tokens.text || undefined }}>{interestedCount}</strong> interested
              </span>
            )}
          </div>

          {event?.rsvpEnabled === false || typeof onRSVP !== 'function' || isCancelled ? (
            <button
              type="button"
              onClick={() => onOpenEvent?.(event)}
              className="min-h-[44px] px-4 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 shadow-sm hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <span>View Event</span>
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleRSVP(optimisticStatus === 'waitlisted' ? 'waitlisted' : 'going')}
                disabled={isLoading || isEnded}
                aria-pressed={isGoingOrWaitlisted}
                aria-label={optimisticStatus === 'waitlisted' ? 'On waitlist' : 'Mark as going'}
                aria-busy={isLoading}
                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  isGoingOrWaitlisted
                    ? 'text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-white/[0.08] text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-white/15'
                }`}
                style={isGoingOrWaitlisted ? { background: BRAND_GRADIENT } : undefined}
              >
                {isGoingOrWaitlisted ? <CheckCircle className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                <span>{optimisticStatus === 'waitlisted' ? 'Waitlisted' : 'Going'}</span>
              </button>

              <button
                type="button"
                onClick={() => handleRSVP('interested')}
                disabled={isLoading || isEnded}
                aria-pressed={isInterested}
                aria-label="Mark as interested"
                aria-busy={isLoading}
                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border transition-all disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  isInterested
                    ? 'border-purple-400 bg-purple-50 dark:bg-purple-500/20 text-purple-700 dark:text-purple-200'
                    : 'border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10'
                }`}
              >
                {isInterested ? <CheckCircle className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
                <span>Interested</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
});

EventCard.displayName = 'EventCard';
export default EventCard;