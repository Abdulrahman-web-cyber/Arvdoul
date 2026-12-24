// src/screens/CreatePost/CreateEvent.jsx
import React, { useEffect, useCallback, useState, useRef, useMemo, Suspense } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { Calendar, CheckCircle2, Eye, EyeOff, Globe, MapPin, Save, Upload, Video, X } from 'lucide-react';
import 'react-datepicker/dist/react-datepicker.css';
import LoadingSpinner from '../../components/Shared/LoadingSpinner';
import LocationProviderNotice from '../../components/Shared/LocationProviderNotice.jsx';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useAuth } from '../../context/AuthContext';
import { getAuthService } from '../../services/authService';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useCreatePostState, useCreatePostServices } from './CreatePostContext.jsx';
import { lazyWithRetry } from '../../utils/lazyWithRetry.js';
import { INPUT_CLASS, SURFACE_GLASS_CLASS } from './createPostConstants.js';
import { useLocationSearch } from './useLocationSearch.js';
import {
  uploadSingleMediaAsset,
  deleteUploadedStorageAsset,
  extractStoragePathFromUrl,
} from './postMediaPipeline.js';
import {
  isSupportedImageFile,
  normalizeImageFile,
  replaceFileExtension,
} from '../../utils/imageUploadUtils.js';

const DateTimePicker = lazyWithRetry(() => import('react-datepicker'), 'EventDateTimePicker');

const MAX_NAME_LENGTH = 200;
const MAX_LOCATION_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_COVER_SIZE = 10 * 1024 * 1024;

const compressImage = (file) =>
  new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement('canvas');
      const maxDim = 1200;
      let { width, height } = img;
      if (width > maxDim && width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else if (height > maxDim) {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        if (file.size <= MAX_COVER_SIZE) {
          resolve(file);
        } else {
          reject(new Error('Canvas 2D context unavailable'));
        }
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const jpgName = replaceFileExtension(file.name || 'event_cover.jpg', 'jpg');
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(new File([blob], jpgName, { type: 'image/jpeg', lastModified: Date.now() }));
          } else if (file.size <= MAX_COVER_SIZE) {
            resolve(file);
          } else {
            reject(new Error('Compression failed'));
          }
        },
        'image/jpeg',
        0.85
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      if (file.size <= MAX_COVER_SIZE) {
        resolve(file);
      } else {
        reject(new Error('Failed to load image'));
      }
    };
    img.src = objectUrl;
  });

const FALLBACK_TIMEZONES = ['UTC', 'America/New_York', 'Europe/London', 'Africa/Lagos', 'Asia/Tokyo'];
const TIMEZONES = (() => {
  try {
    return typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : FALLBACK_TIMEZONES;
  } catch {
    return FALLBACK_TIMEZONES;
  }
})();

const getUserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const EventPreview = React.memo(({ eventData }) => {
  const { name, date, location, description, coverImage, rsvpEnabled, capacity } = eventData;
  return (
    <div className={`${SURFACE_GLASS_CLASS} overflow-hidden p-4 space-y-2.5`}>
      {coverImage && (
        <LazyImage
          src={coverImage}
          alt={name ? `${name} cover` : 'Event cover'}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="w-full h-40 object-cover rounded-xl"
        />
      )}
      <h3 className="font-bold text-lg text-arv-ink dark:text-arv-ink">
        {name || 'Untitled Event'}
      </h3>
      {date && (
        <p className="text-xs font-medium text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center gap-1.5 tabular-nums">
          <Calendar className="w-3.5 h-3.5" />
          <span>{new Date(date).toLocaleString()}</span>
        </p>
      )}
      {location && (
        <p className="text-xs text-arv-ink-secondary dark:text-arv-ink flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 shrink-0" />
          <span>{location}</span>
        </p>
      )}
      {description && (
        <p className="text-sm text-arv-ink-secondary dark:text-arv-ink leading-relaxed line-clamp-3">
          {description}
        </p>
      )}
      {rsvpEnabled && (
        <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
          RSVP enabled {capacity ? `· ${capacity} spots` : '· Unlimited capacity'}
        </p>
      )}
    </div>
  );
});

export default function CreateEvent() {
  const { state, dispatch } = useCreatePostState();
  const { saveDraft, services, autoSaveStatus, lastSavedAt } = useCreatePostServices();
  const { user } = useAuth();

  const event = state?.typeData?.event ?? {};
  const content = state?.content ?? '';

  const [description, setDescription] = useState(event.description || '');
  const [coverImage, setCoverImage] = useState(event.coverImage || '');
  const [coverUrlError, setCoverUrlError] = useState('');
  const [rsvpEnabled, setRsvpEnabled] = useState(event.rsvpEnabled || false);
  const [capacity, setCapacity] = useState(event.capacity || '');
  const [capacityError, setCapacityError] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);

  const eventType = event.type || 'digital';

  useEffect(() => setDescription(event.description || ''), [event.description]);
  useEffect(() => setCoverImage(event.coverImage || ''), [event.coverImage]);
  useEffect(() => setRsvpEnabled(event.rsvpEnabled || false), [event.rsvpEnabled]);
  useEffect(() => setCapacity(event.capacity || ''), [event.capacity]);

  const isDateValid = useMemo(() => {
    if (!event.date) return false;
    const timestamp = Date.parse(event.date);
    return !Number.isNaN(timestamp) && timestamp > Date.now();
  }, [event.date]);

  const isEndDateValid = useMemo(() => {
    if (!event.endDate) return true;
    const endTs = Date.parse(event.endDate);
    if (Number.isNaN(endTs)) return false;
    if (!event.date) return endTs > Date.now();
    const startTs = Date.parse(event.date);
    return Number.isNaN(startTs) || endTs > startTs;
  }, [event.date, event.endDate]);

  useEffect(() => {
    const ready = content.trim().length > 0 && isDateValid && isEndDateValid;
    dispatch({ type: 'SET_CONTENT_READY', payload: ready });
  }, [content, isDateValid, isEndDateValid, dispatch]);

  const [timezone, setTimezone] = useState(event.timezone || getUserTimezone());
  useEffect(() => {
    setTimezone(event.timezone || getUserTimezone());
  }, [event.timezone]);
  useEffect(() => {
    dispatch({ type: 'SET_EVENT_TIMEZONE', payload: timezone });
  }, [timezone, dispatch]);

  // Location autocomplete via shared hook
  const [locationQuery, setLocationQuery] = useState(event.location || '');
  useEffect(() => {
    setLocationQuery(event.location || '');
  }, [event.location]);

  const {
    suggestions: locationSuggestions,
    loading: locationLoading,
    open: locationShow,
    setOpen: setLocationShow,
  } = useLocationSearch(locationQuery, { enabled: eventType !== 'digital' });

  const handleLocationSelect = useCallback(
    (item) => {
      dispatch({ type: 'SET_EVENT_LOCATION', payload: item.displayName });
      dispatch({
        type: 'SET_EVENT_LOCATION_DATA',
        payload: { displayName: item.displayName, lat: item.lat, lon: item.lon },
      });
      setLocationQuery(item.displayName);
      setLocationShow(false);
    },
    [dispatch, setLocationShow]
  );

  // Cover upload with abort & cleanup
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const coverInputRef = useRef(null);
  const uploadControllerRef = useRef(null);
  const sessionCoverPathRef = useRef(null);
  const locationBlurTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      uploadControllerRef.current?.abort();
      if (locationBlurTimerRef.current) clearTimeout(locationBlurTimerRef.current);
    };
  }, []);

  const resolveLiveUid = useCallback(() => {
    try {
      const authService = getAuthService();
      const live = authService?.getCurrentUser?.() || authService?.auth?.currentUser || null;
      return live?.uid || user?.uid || null;
    } catch {
      return user?.uid || null;
    }
  }, [user?.uid]);

  const handleCoverUpload = useCallback(
    async (file) => {
      if (!file) return;
      if (!isSupportedImageFile(file)) {
        toast.error('Please select a supported image file');
        return;
      }
      const normalized = normalizeImageFile(file);
      if (normalized.size > MAX_COVER_SIZE) {
        toast.error('Cover image must be under 10 MB');
        return;
      }
      const uid = resolveLiveUid();
      if (!uid) {
        toast.error('You must be signed in to upload');
        return;
      }

      uploadControllerRef.current?.abort();
      const controller = new AbortController();
      uploadControllerRef.current = controller;

      setUploadingCover(true);
      setUploadProgress(0);
      try {
        const compressed = await compressImage(normalized);
        const result = await uploadSingleMediaAsset({
          file: compressed,
          folder: 'events',
          uid,
          signal: controller.signal,
          maxSize: MAX_COVER_SIZE,
          storageService: services?.storage,
          onProgress: (percent) => setUploadProgress(percent),
        });

        if (sessionCoverPathRef.current && sessionCoverPathRef.current !== result.storagePath) {
          deleteUploadedStorageAsset(services?.storage, sessionCoverPathRef.current);
        }
        sessionCoverPathRef.current = result.storagePath || extractStoragePathFromUrl(result.downloadURL);

        dispatch({ type: 'SET_EVENT_COVER', payload: result.downloadURL });
        setCoverImage(result.downloadURL);
        setCoverUrlError('');
        toast.success('Cover image uploaded');
      } catch (err) {
        if (err?.name !== 'AbortError' && !controller.signal.aborted) {
          toast.error(err?.message || 'Cover upload failed');
        }
      } finally {
        setUploadingCover(false);
        setUploadProgress(0);
      }
    },
    [resolveLiveUid, services?.storage, dispatch]
  );

  const handleCoverUrlChange = useCallback(
    (e) => {
      const raw = e.target.value;
      const trimmed = raw.trim();
      let valid = true;
      if (trimmed.length > 0) {
        try {
          const url = new URL(trimmed);
          if (!['http:', 'https:'].includes(url.protocol)) valid = false;
        } catch {
          valid = false;
        }
      }
      setCoverImage(raw);
      setCoverUrlError(!valid && trimmed.length > 0 ? 'Enter a valid http:// or https:// image URL' : '');
      dispatch({ type: 'SET_EVENT_COVER', payload: valid ? trimmed : '' });
    },
    [dispatch]
  );

  const handleClearCover = useCallback(() => {
    setCoverImage('');
    setCoverUrlError('');
    dispatch({ type: 'SET_EVENT_COVER', payload: '' });
  }, [dispatch]);

  const handleNameChange = useCallback(
    (e) => {
      const value = e.target.value;
      if (value.length <= MAX_NAME_LENGTH) {
        dispatch({ type: 'SET_CONTENT', payload: value });
      }
    },
    [dispatch]
  );

  const handleDateChange = useCallback(
    (date) => {
      dispatch({ type: 'SET_EVENT_DATE', payload: date ? date.toISOString() : null });
    },
    [dispatch]
  );

  const handleEndDateChange = useCallback(
    (date) => {
      dispatch({ type: 'SET_EVENT_END_DATE', payload: date ? date.toISOString() : null });
    },
    [dispatch]
  );

  const handleDescriptionChange = useCallback(
    (e) => {
      const value = e.target.value;
      if (value.length <= MAX_DESCRIPTION_LENGTH) {
        setDescription(value);
        dispatch({ type: 'SET_EVENT_DESCRIPTION', payload: value });
      }
    },
    [dispatch]
  );

  const handleRsvpToggle = useCallback(
    (e) => {
      const checked = e.target.checked;
      setRsvpEnabled(checked);
      dispatch({ type: 'SET_EVENT_RSVP', payload: checked });
      if (!checked) {
        setCapacity('');
        setCapacityError('');
        dispatch({ type: 'SET_EVENT_CAPACITY', payload: null });
      }
    },
    [dispatch]
  );

  const handleCapacityChange = useCallback(
    (e) => {
      const value = e.target.value;
      setCapacity(value);
      if (value === '') {
        setCapacityError('');
        dispatch({ type: 'SET_EVENT_CAPACITY', payload: null });
        return;
      }
      const parsed = parseInt(value, 10);
      if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 100000) {
        setCapacityError('');
        dispatch({ type: 'SET_EVENT_CAPACITY', payload: parsed });
      } else {
        setCapacityError('Capacity must be between 1 and 100,000');
      }
    },
    [dispatch]
  );

  const previewData = useMemo(
    () => ({
      name: content,
      date: event.date,
      endDate: event.endDate,
      type: eventType,
      location: event.location,
      description,
      coverImage: event.coverImage || '',
      rsvpEnabled,
      capacity: capacity || null,
    }),
    [content, event.date, event.endDate, eventType, event.location, description, event.coverImage, rsvpEnabled, capacity]
  );

  return (
    <div className="max-w-3xl mx-auto w-full py-4 space-y-4">
      {/* Studio Subheader */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-arv-ink dark:text-arv-ink">
            Create Event
          </h2>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            Schedule gatherings, locations, and guest RSVPs
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            aria-pressed={previewOpen}
            aria-label={previewOpen ? 'Switch to event editor' : 'Preview event'}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-xs font-semibold text-arv-ink dark:text-arv-ink hover:bg-white dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {previewOpen ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{previewOpen ? 'Edit' : 'Preview'}</span>
          </button>

          <button
            type="button"
            onClick={saveDraft}
            disabled={autoSaveStatus === 'saving'}
            className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia transition-opacity hover:opacity-95 flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
          >
            {autoSaveStatus === 'saving' ? (
              <LoadingSpinner size="xs" color="white" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>Save Draft</span>
          </button>
        </div>
      </div>

      {/* Main Form Glass Surface */}
      <div className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}>
        <div>
          <label
            htmlFor="event-name-input"
            className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block tabular-nums"
          >
            Event Name ({content.length}/{MAX_NAME_LENGTH})
          </label>
          <input
            id="event-name-input"
            type="text"
            value={content}
            onChange={handleNameChange}
            placeholder="Enter event title"
            maxLength={MAX_NAME_LENGTH}
            className={INPUT_CLASS}
            autoFocus
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              id="event-date-label"
              htmlFor="event-date-picker"
              className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block"
            >
              Start Date &amp; Time
            </label>
            <Suspense
              fallback={
                <div className="min-h-[44px] px-3.5 flex items-center text-xs text-arv-ink-secondary dark:text-arv-ink-secondary bg-arv-surface-inset dark:bg-arv-surface-raised rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
                  Loading start picker...
                </div>
              }
            >
              <DateTimePicker
                id="event-date-picker"
                selected={event.date ? new Date(event.date) : null}
                onChange={handleDateChange}
                showTimeSelect
                dateFormat="Pp"
                placeholderText="Select start date & time"
                minDate={new Date()}
                className={INPUT_CLASS}
                ariaLabelledBy="event-date-label"
              />
            </Suspense>
            {event.date && !isDateValid && (
              <p className="text-xs text-[var(--arv-error)] mt-1" role="alert">Event start date must be in the future.</p>
            )}
          </div>

          <div>
            <label
              id="event-end-date-label"
              htmlFor="event-end-date-picker"
              className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block"
            >
              End Date &amp; Time (Optional)
            </label>
            <Suspense
              fallback={
                <div className="min-h-[44px] px-3.5 flex items-center text-xs text-arv-ink-secondary dark:text-arv-ink-secondary bg-arv-surface-inset dark:bg-arv-surface-raised rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
                  Loading end picker...
                </div>
              }
            >
              <DateTimePicker
                id="event-end-date-picker"
                selected={event.endDate ? new Date(event.endDate) : null}
                onChange={handleEndDateChange}
                showTimeSelect
                isClearable
                dateFormat="Pp"
                placeholderText="Select end date & time"
                minDate={event.date ? new Date(event.date) : new Date()}
                className={INPUT_CLASS}
                ariaLabelledBy="event-end-date-label"
              />
            </Suspense>
            {event.endDate && !isEndDateValid && (
              <p className="text-xs text-[var(--arv-error)] mt-1" role="alert">End date must be after start date.</p>
            )}
          </div>
        </div>

        <div>
          <span className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block">
            Event Format
          </span>
          <div className="grid grid-cols-3 gap-2">
            {[
              { value: 'digital', label: 'Digital', icon: Video },
              { value: 'physical', label: 'Physical', icon: MapPin },
              { value: 'hybrid', label: 'Hybrid', icon: Globe },
            ].map((opt) => {
              const Icon = opt.icon;
              const active = eventType === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => dispatch({ type: 'SET_EVENT_TYPE', payload: opt.value })}
                  style={active ? { background: BRAND_GRADIENT } : undefined}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                    active
                      ? 'border-transparent text-onmedia shadow-sm'
                      : 'border-arv-line dark:border-white/[0.08] bg-white dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink hover:bg-white dark:hover:bg-arv-surface-raised'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="relative">
            <label
              htmlFor="event-location-input"
              className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block tabular-nums"
            >
              {eventType === 'digital' ? 'Stream / Meeting Link' : 'Location'} ({(event.location || '').length}/{MAX_LOCATION_LENGTH})
            </label>
            <div className="relative">
              <input
                id="event-location-input"
                type="text"
                value={locationQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val.length <= MAX_LOCATION_LENGTH) {
                    setLocationQuery(val);
                    dispatch({ type: 'SET_EVENT_LOCATION', payload: val });
                  }
                }}
                onFocus={() => setLocationShow(true)}
                onBlur={() => {
                  if (locationBlurTimerRef.current) clearTimeout(locationBlurTimerRef.current);
                  locationBlurTimerRef.current = setTimeout(() => setLocationShow(false), 200);
                }}
                placeholder={eventType === 'digital' ? 'https://... or stream label' : 'Search venue or city...'}
                maxLength={MAX_LOCATION_LENGTH}
                className={INPUT_CLASS}
              />
              {locationLoading && (
                <div className="absolute right-3 top-1/2 -translate-y-1/2">
                  <LoadingSpinner size="xs" />
                </div>
              )}
            </div>
            {eventType !== 'digital' && <LocationProviderNotice />}
            {locationShow && locationSuggestions.length > 0 && (
              <div className="absolute z-20 mt-1.5 w-full rounded-xl border border-arv-line dark:border-white/[0.09] bg-white dark:bg-arv-surface-raised shadow-xl max-h-48 overflow-y-auto divide-y divide-[var(--arv-border-subtle)] dark:divide-white/[0.08]">
                {locationSuggestions.map((item, idx) => (
                  <button
                    key={`${item.lat}-${item.lon}-${idx}`}
                    type="button"
                    onMouseDown={() => handleLocationSelect(item)}
                    className="w-full min-h-[44px] text-left px-3.5 py-2.5 text-xs text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple"
                  >
                    {item.displayName}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="event-timezone-select"
              className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block"
            >
              Timezone
            </label>
            <select
              id="event-timezone-select"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className={INPUT_CLASS}
            >
              {TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="event-description-input"
            className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block tabular-nums"
          >
            Description ({description.length}/{MAX_DESCRIPTION_LENGTH})
          </label>
          <textarea
            id="event-description-input"
            value={description}
            onChange={handleDescriptionChange}
            placeholder="Share event details, agenda, or host instructions..."
            maxLength={MAX_DESCRIPTION_LENGTH}
            rows={3}
            className={`${INPUT_CLASS} resize-none`}
          />
        </div>

        <div>
          <label
            htmlFor="event-cover-url"
            className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-1.5 block"
          >
            Cover Image
          </label>
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => coverInputRef.current?.click()}
              disabled={uploadingCover}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-xs font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:bg-white dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-2 focus-visible:ring-2 focus-visible:ring-arvdoul-purple disabled:opacity-50"
            >
              {uploadingCover ? <LoadingSpinner size="xs" /> : <Upload className="w-4 h-4" />}
              <span>{uploadingCover ? 'Uploading...' : 'Upload Cover'}</span>
            </button>

            <input
              ref={coverInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.[0]) handleCoverUpload(e.target.files[0]);
                e.target.value = '';
              }}
            />

            <div className="relative flex-1 min-w-[200px]">
              <input
                id="event-cover-url"
                type="url"
                value={coverImage}
                onChange={handleCoverUrlChange}
                placeholder="Or paste an https:// image URL"
                className={`${INPUT_CLASS} w-full ${coverImage ? 'pr-11' : ''}`}
              />
              {coverImage && (
                <button
                  type="button"
                  aria-label="Clear cover image"
                  onClick={handleClearCover}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-onmedia"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {coverUrlError && (
            <p className="text-xs text-[var(--arv-error)] mt-1.5" role="alert">{coverUrlError}</p>
          )}

          {event.coverImage && !coverUrlError && (
            <div className="mt-2.5 relative w-full h-32 rounded-xl overflow-hidden border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10">
              <LazyImage src={event.coverImage} alt="Event cover preview" className="w-full h-full object-cover" />
            </div>
          )}

          {uploadingCover && (
            <div className="mt-2.5 w-full bg-arv-surface-secondary dark:bg-arv-surface-raised rounded-full h-1.5 overflow-hidden">
              <div
                className="h-1.5 rounded-full transition-all duration-300"
                style={{ width: `${Math.min(uploadProgress || 0, 100)}%`, background: BRAND_GRADIENT }}
              />
            </div>
          )}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-start gap-3 pt-1">
          <label
            htmlFor="event-rsvp-checkbox"
            className="flex items-center gap-2.5 text-sm font-medium text-arv-ink dark:text-arv-ink cursor-pointer min-h-[44px]"
          >
            <input
              id="event-rsvp-checkbox"
              type="checkbox"
              checked={rsvpEnabled}
              onChange={handleRsvpToggle}
              className="w-4 h-4 rounded accent-arvdoul-indigo dark:accent-[var(--arv-brand-electric)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            />
            <span>Enable RSVP registration</span>
          </label>

          {rsvpEnabled && (
            <div className="flex-1">
              <input
                aria-label="Guest capacity"
                type="number"
                min="1"
                max="100000"
                value={capacity}
                onChange={handleCapacityChange}
                placeholder="Maximum capacity (optional)"
                className={INPUT_CLASS}
              />
              {capacityError && (
                <p className="text-xs text-[var(--arv-error)] mt-1" role="alert">{capacityError}</p>
              )}
            </div>
          )}
        </div>

        <div
          aria-live="polite"
          className="flex items-center justify-end gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums"
        >
          {autoSaveStatus === 'saving' && (
            <>
              <LoadingSpinner size="xs" />
              <span>Saving draft...</span>
            </>
          )}
          {autoSaveStatus === 'saved' && lastSavedAt && (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)]" />
              <span>
                Saved {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {previewOpen && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
          >
            <EventPreview eventData={previewData} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
