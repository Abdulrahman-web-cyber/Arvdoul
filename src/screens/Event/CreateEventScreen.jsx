// src/screens/Event/CreateEventScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useCallback, useRef, useEffect } from "react";
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { X, Calendar, MapPin, Users, Video, Globe, Plus, Check, Image as ImageIcon } from "lucide-react";
import { getEventService } from '../../services/eventService';
import { getStorageService } from '../../services/storageService';
import { useAuth } from '../../context/AuthContext';
import { format } from 'date-fns';
import { LazyImage } from '../../components/Shared/LazyImage';
import {
  isSupportedImageFile,
  normalizeImageFile,
  extractUploadedUrl,
  getFileExtensionForMime,
} from '../../utils/imageUploadUtils.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { COINS_PER_DOLLAR, CREATOR_SHARE_RATE } from '../../shared/levelConfig.cjs';

const toDateInput = (value) => {
  const d = value?.toDate?.() || (value ? new Date(value) : null);
  if (!d || Number.isNaN(d.getTime())) return '';
  // The time input is local time, so the date input must be local too. Using
  // `toISOString()` shifted an evening event to the previous/next day in
  // non-UTC timezones and silently changed the saved start date on edit.
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const toTimeInput = (value) => {
  const d = value?.toDate?.() || (value ? new Date(value) : null);
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toTimeString().slice(0, 5);
};

const CreateEventScreen = () => {
  const navigate = useNavigate();
  // /event/:eventId/edit routes here; without reading the param the screen
  // rendered a blank form and "Edit event" silently created a duplicate.
  const { eventId } = useParams();
  const isEdit = Boolean(eventId);
  const { user } = useAuth();
  const { blurEnabled } = useAdaptiveMaterial();
  const eventService = getEventService();
  const storageService = getStorageService();
  const editLoadedRef = useRef(false);

  // Form state
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    coverImage: null,
    coverPreview: '',
    startDate: '',
    startTime: '',
    endDate: '',
    endTime: '',
    type: 'digital',
    location: '',
    capacity: 0,
    tickets: {
      tiers: [{ name: 'General', price: 0, quantity: 100 }],
      isFree: true
    }
  });

  // Field refs for focus management
  const coverInputRef = useRef(null);
  const titleInputRef = useRef(null);
  const locationInputRef = useRef(null);
  const startDateRef = useRef(null);
  const startTimeRef = useRef(null);
  const endDateRef = useRef(null);

  // Handle input change
  const handleChange = useCallback((field, value) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }));
    setErrors(prev => (prev[field] ? { ...prev, [field]: '' } : prev));
  }, []);

  // Handle nested field change
  const handleNestedChange = useCallback((parent, field, value) => {
    setFormData(prev => ({
      ...prev,
      [parent]: {
        ...prev[parent],
        [field]: value
      }
    }));
  }, []);

  // Handle image selection
  const handleImageSelect = useCallback((file) => {
    if (!file) return;

    if (!isSupportedImageFile(file)) {
      toast.error('Please select a valid image file (JPEG, PNG, WebP, GIF, or HEIC)');
      return;
    }

    const normalized = normalizeImageFile(file);
    if (normalized.size > 10 * 1024 * 1024) {
      toast.error('Image size must be less than 10MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      handleChange('coverPreview', e.target.result);
      handleChange('coverImage', normalized);
    };
    reader.onerror = () => {
      toast.error('Could not read cover image');
    };
    reader.readAsDataURL(normalized);
  }, [handleChange]);

  // Handle ticket tier changes
  const updateTicketTier = useCallback((index, field, value) => {
    const newTiers = [...formData.tickets.tiers];
    const updated = { ...newTiers[index], [field]: value };
    if (field === 'price') {
      const usd = Math.max(0, Number(value) || 0);
      updated.priceCoins = usd > 0 ? Math.round(usd * COINS_PER_DOLLAR) : 0;
    }
    newTiers[index] = updated;

    const isFree = newTiers.every((t) => !(Number(t.price) > 0));
    handleNestedChange('tickets', 'tiers', newTiers);
    handleNestedChange('tickets', 'isFree', isFree);
  }, [formData.tickets.tiers, handleNestedChange]);

  // Add ticket tier
  const addTicketTier = useCallback(() => {
    const newTiers = [
      ...formData.tickets.tiers,
      { name: '', price: 0, quantity: 100 }
    ];
    handleNestedChange('tickets', 'tiers', newTiers);
  }, [formData.tickets.tiers, handleNestedChange]);

  // Remove ticket tier
  const removeTicketTier = useCallback((index) => {
    if (formData.tickets.tiers.length <= 1) {
      toast.error('At least one ticket tier is required');
      return;
    }
    const newTiers = formData.tickets.tiers.filter((_, i) => i !== index);
    handleNestedChange('tickets', 'tiers', newTiers);
  }, [formData.tickets.tiers, handleNestedChange]);

  // Validation
  const validateStep = useCallback((stepNum) => {
    switch (stepNum) {
      case 1: {
        if (!formData.title.trim()) {
          const msg = 'Event title is required';
          setErrors(prev => ({ ...prev, title: msg }));
          toast.error(msg);
          titleInputRef.current?.focus();
          return false;
        }
        if (formData.title.trim().length < 3) {
          const msg = 'Event title must be at least 3 characters';
          setErrors(prev => ({ ...prev, title: msg }));
          toast.error(msg);
          titleInputRef.current?.focus();
          return false;
        }
        if ((formData.type === 'physical' || formData.type === 'hybrid') && !formData.location.trim()) {
          const msg = 'Venue location is required for in-person or hybrid events';
          setErrors(prev => ({ ...prev, title: '', location: msg }));
          toast.error(msg);
          locationInputRef.current?.focus();
          return false;
        }
        setErrors(prev => ({ ...prev, title: '', location: '' }));
        return true;
      }
      case 2: {
        if (!formData.startDate) {
          const msg = 'Start date is required';
          setErrors(prev => ({ ...prev, startDate: msg }));
          toast.error(msg);
          startDateRef.current?.focus();
          return false;
        }
        if (!formData.startTime) {
          const msg = 'Start time is required';
          setErrors(prev => ({ ...prev, startDate: '', startTime: msg }));
          toast.error(msg);
          startTimeRef.current?.focus();
          return false;
        }
        const startDateTime = new Date(`${formData.startDate}T${formData.startTime}`);
        if (Number.isNaN(startDateTime.getTime())) {
          const msg = 'Enter a valid start date and time';
          setErrors(prev => ({ ...prev, startDate: msg }));
          toast.error(msg);
          startDateRef.current?.focus();
          return false;
        }
        if (!isEdit && startDateTime.getTime() <= Date.now()) {
          const msg = 'Start date and time must be in the future';
          setErrors(prev => ({ ...prev, startDate: msg }));
          toast.error(msg);
          startDateRef.current?.focus();
          return false;
        }
        if ((formData.endDate && !formData.endTime) || (!formData.endDate && formData.endTime)) {
          const msg = 'Provide both end date and end time, or leave both empty';
          setErrors(prev => ({ ...prev, startDate: '', startTime: '', endDate: msg }));
          toast.error(msg);
          endDateRef.current?.focus();
          return false;
        }
        if (formData.endDate && formData.endTime) {
          const endDateTime = new Date(`${formData.endDate}T${formData.endTime}`);
          if (Number.isNaN(endDateTime.getTime()) || endDateTime.getTime() <= startDateTime.getTime()) {
            const msg = 'End date and time must be after start date and time';
            setErrors(prev => ({ ...prev, startDate: '', startTime: '', endDate: msg }));
            toast.error(msg);
            endDateRef.current?.focus();
            return false;
          }
        }
        setErrors(prev => ({ ...prev, startDate: '', startTime: '', endDate: '' }));
        return true;
      }
      case 3: {
        const tiers = Array.isArray(formData.tickets?.tiers) ? formData.tickets.tiers : [];
        if (tiers.length === 0) {
          const msg = 'At least one ticket tier is required';
          setErrors(prev => ({ ...prev, tickets: msg }));
          toast.error(msg);
          return false;
        }
        for (let i = 0; i < tiers.length; i += 1) {
          const t = tiers[i];
          if (!String(t?.name || '').trim()) {
            const msg = `Ticket tier ${i + 1} needs a name`;
            setErrors(prev => ({ ...prev, tickets: msg }));
            toast.error(msg);
            return false;
          }
          if (!formData.tickets.isFree && !(Number(t?.price) > 0)) {
            const msg = `Paid tier "${t.name.trim()}" must have a price greater than 0`;
            setErrors(prev => ({ ...prev, tickets: msg }));
            toast.error(msg);
            return false;
          }
          if (!(Number(t?.quantity) >= 1)) {
            const msg = `Ticket tier "${t.name.trim()}" must have at least 1 ticket`;
            setErrors(prev => ({ ...prev, tickets: msg }));
            toast.error(msg);
            return false;
          }
        }
        setErrors(prev => ({ ...prev, tickets: '' }));
        return true;
      }
      default:
        return true;
    }
  }, [formData, isEdit]);

  // Handle next step
  const handleNext = useCallback(() => {
    if (validateStep(step)) {
      setStep(prev => prev + 1);
    }
  }, [step, validateStep]);

  // Handle previous step
  const handleBack = useCallback(() => {
    setStep(prev => prev - 1);
  }, []);

  // Load the event being edited and prefill the form.
  useEffect(() => {
    if (!isEdit || editLoadedRef.current) return undefined;
    editLoadedRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const event = await eventService.getEvent(eventId);
        if (cancelled || !event) {
          if (!cancelled) toast.error('Event not found');
          return;
        }
        setFormData((prev) => ({
          ...prev,
          title: event.title || '',
          description: event.description || '',
          coverPreview: event.coverImage || '',
          startDate: toDateInput(event.startDate),
          startTime: toTimeInput(event.startDate),
          endDate: toDateInput(event.endDate),
          endTime: toTimeInput(event.endDate),
          type: event.type || 'digital',
          location: event.location || '',
          capacity: event.capacity || 0,
          tickets: event.tickets || prev.tickets,
        }));
      } catch (err) {
        if (!cancelled) toast.error(err?.message || 'Failed to load event');
      }
    })();
    return () => { cancelled = true; };
  }, [isEdit, eventId, eventService]);

  // Handle submit
  const handleSubmit = useCallback(async (publishNow = true) => {
    if (!user?.uid) {
      toast.error('Please sign in to create an event');
      return;
    }
    if (!validateStep(1)) {
      setStep(1);
      return;
    }
    if (!validateStep(2)) {
      setStep(2);
      return;
    }
    if (!validateStep(3)) {
      setStep(3);
      return;
    }

    setLoading(true);

    try {
      // Upload cover image
      let coverUrl = '';
      if (formData.coverImage) {
        const normalizedCover = normalizeImageFile(formData.coverImage);
        const ext = getFileExtensionForMime(normalizedCover.type, 'jpg');
        const coverPath = `events/${user.uid}/cover_${Date.now()}.${ext}`;
        const uploadRes = await storageService.uploadFile(normalizedCover, coverPath, {
          userId: user.uid,
          allowedTypes: 'IMAGES',
          maxSize: 10 * 1024 * 1024,
        });
        coverUrl = extractUploadedUrl(uploadRes);
      }

      // Parse dates
      const startDateTime = new Date(`${formData.startDate}T${formData.startTime}`);
      const endDateTime = formData.endDate && formData.endTime
        ? new Date(`${formData.endDate}T${formData.endTime}`)
        : null;

      const payload = {
        title: formData.title.trim(),
        description: formData.description.trim(),
        coverImage: coverUrl || formData.coverPreview || '',
        startDate: startDateTime,
        endDate: endDateTime,
        type: formData.type,
        location: formData.location.trim(),
        capacity: formData.capacity,
        tickets: formData.tickets
      };

      if (isEdit) {
        await eventService.updateEvent(eventId, payload, user.uid);
        toast.success('Event updated!');
        navigate(`/event/${eventId}`);
        return;
      }

      const event = await eventService.createEvent(user.uid, payload);

      // Publish if requested
      if (publishNow) {
        await eventService.publishEvent(event.id, user.uid);
        toast.success('Event created and published!');
      } else {
        toast.success('Event created as draft!');
      }

      navigate(`/event/${event.id}`);
    } catch (error) {
      __log.error('Failed to create event:', error);
      toast.error(error.message || 'Failed to create event');
    } finally {
      setLoading(false);
    }
  }, [user?.uid, formData, storageService, eventService, navigate, isEdit, eventId, validateStep]);

  // Event type options (explicit static border classes for Tailwind v4 JIT)
  const typeOptions = [
    {
      value: 'digital',
      label: 'Digital',
      description: 'Online event with video/stream',
      icon: Video,
      color: 'text-[var(--arv-info)]',
      borderColor: 'border-[var(--arv-info)]',
      bgColor: 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_20%,transparent)]'
    },
    {
      value: 'physical',
      label: 'Physical',
      description: 'In-person event at a location',
      icon: MapPin,
      color: 'text-[var(--arv-success)]',
      borderColor: 'border-[var(--arv-success)]',
      bgColor: 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]'
    },
    {
      value: 'hybrid',
      label: 'Hybrid',
      description: 'Both in-person and online',
      icon: Globe,
      color: 'text-arvdoul-purple',
      borderColor: 'border-arvdoul-purple',
      bgColor: 'bg-arvdoul-purple/10 dark:bg-arvdoul-purple/20'
    }
  ];

  const wizardSteps = [
    { num: 1, label: 'Details' },
    { num: 2, label: 'Schedule' },
    { num: 3, label: 'Tickets' },
  ];

  return (
    <div className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas">
      {/* Progress Steps (TopAppBar handles back navigation and screen title) */}
      <div className="border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] pb-3 mb-4">
        <div className="max-w-2xl mx-auto px-4">
          <nav aria-label="Event creation steps" className="flex items-center justify-center gap-1 pt-3">
            {wizardSteps.map((item) => {
              const isVisited = item.num < step;
              const isCurrent = item.num === step;
              return (
                <div key={item.num} className="flex items-center">
                  <button
                    type="button"
                    disabled={!isVisited}
                    onClick={() => isVisited && setStep(item.num)}
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-label={`Step ${item.num}: ${item.label}`}
                    className={`min-h-[44px] px-2 flex items-center gap-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      isVisited ? 'cursor-pointer hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_60%,transparent)] dark:hover:bg-white/10' : 'cursor-default'
                    }`}
                  >
                    <span
                      style={step >= item.num ? { background: BRAND_GRADIENT } : undefined}
                      className={`
                        w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold transition-colors tabular-nums
                        ${step >= item.num
                          ? 'text-onmedia shadow-sm'
                          : 'bg-arv-surface-secondary dark:bg-white/10 text-arv-ink-secondary dark:text-arv-ink-secondary'}
                      `}
                    >
                      {isVisited ? <Check className="w-4 h-4" /> : item.num}
                    </span>
                    <span className={`hidden sm:inline text-xs font-semibold ${
                      isCurrent
                        ? 'text-arv-ink dark:text-onmedia'
                        : isVisited
                          ? 'text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]'
                          : 'text-arv-ink-secondary dark:text-arv-ink-secondary'
                    }`}>
                      {item.label}
                    </span>
                  </button>
                  {item.num < wizardSteps.length && (
                    <div className={`w-8 sm:w-12 h-0.5 mx-1 ${isVisited ? 'bg-arvdoul-purple' : 'bg-arv-surface-secondary dark:bg-white/10'}`} />
                  )}
                </div>
              );
            })}
          </nav>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-2xl mx-auto px-4 py-6">
        {/* Step 1: Basic Info */}
        {step === 1 && (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
          >
            <div className={`${blurEnabled ? 'bg-white/85 dark:bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] backdrop-blur' : 'bg-white dark:bg-arv-surface-inset'} rounded-2xl p-6 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] shadow-sm`}>
              <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-6">
                Event Details
              </h2>

              {/* Cover Image */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Cover Image
                </label>
                <div
                  className={`
                    relative h-48 rounded-xl border-2 border-dashed overflow-hidden transition-colors
                    ${formData.coverPreview
                      ? 'border-arvdoul-purple/50'
                      : 'border-arv-line dark:border-white/15 hover:border-arvdoul-purple/60'}
                  `}
                >
                  <button
                    type="button"
                    aria-label="Upload event cover image"
                    onClick={() => coverInputRef.current?.click()}
                    className="w-full h-full block cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple"
                  >
                    {formData.coverPreview ? (
                      <LazyImage
                        src={formData.coverPreview}
                        alt="Cover preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center h-full text-arv-ink-secondary dark:text-arv-ink-secondary">
                        <ImageIcon className="w-10 h-10 mb-2" />
                        <span>Tap to upload cover image</span>
                        <span className="text-xs mt-1">Recommended: 1920x1080px</span>
                      </div>
                    )}
                  </button>
                  {formData.coverPreview && (
                    <button
                      type="button"
                      aria-label="Remove cover image"
                      onClick={() => {
                        handleChange('coverPreview', '');
                        handleChange('coverImage', null);
                      }}
                      className="absolute top-2 right-2 min-w-[44px] min-h-[44px] flex items-center justify-center bg-black/65 hover:bg-black/85 rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <X className="w-4 h-4 text-onmedia" />
                    </button>
                  )}
                </div>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    handleImageSelect(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>

              {/* Title */}
              <div className="mb-6">
                <label htmlFor="event-title-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Event Title <span className="text-[var(--arv-error)]">*</span>
                </label>
                <input
                  id="event-title-input"
                  ref={titleInputRef}
                  aria-label="Event title"
                  aria-invalid={!!errors.title}
                  type="text"
                  value={formData.title}
                  onChange={(e) => handleChange('title', e.target.value)}
                  placeholder="Give your event a name"
                  className={`w-full min-h-[44px] px-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                    errors.title ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : 'border-arv-line dark:border-white/10'
                  }`}
                />
                {errors.title && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.title}
                  </p>
                )}
              </div>

              {/* Description */}
              <div className="mb-6">
                <label htmlFor="event-description-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Description
                </label>
                <textarea
                  id="event-description-input"
                  aria-label="Event description"
                  value={formData.description}
                  onChange={(e) => handleChange('description', e.target.value)}
                  placeholder="Tell people about your event..."
                  rows={5}
                  className="w-full px-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border border-arv-line dark:border-white/10 rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple resize-none"
                />
              </div>

              {/* Event Type */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Event Type
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {typeOptions.map((option) => (
                    <label
                      key={option.value}
                      className={`
                        min-h-[44px] flex flex-col items-center p-4 rounded-xl border-2 cursor-pointer transition-all text-center focus-within:ring-2 focus-within:ring-arvdoul-purple
                        ${formData.type === option.value
                          ? `${option.bgColor} ${option.borderColor}`
                          : 'border-arv-line dark:border-white/10 hover:border-arv-line dark:hover:border-white/25'}
                      `}
                    >
                      <input
                        type="radio"
                        name="type"
                        value={option.value}
                        checked={formData.type === option.value}
                        onChange={(e) => handleChange('type', e.target.value)}
                        className="sr-only"
                      />
                      <option.icon className={`w-8 h-8 mb-2 ${option.color}`} />
                      <span className="font-medium text-arv-ink dark:text-onmedia">{option.label}</span>
                      <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1">{option.description}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Location */}
              <div className="mb-6">
                <label htmlFor="event-location-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Location {(formData.type === 'physical' || formData.type === 'hybrid') && <span className="text-[var(--arv-error)]">*</span>}
                </label>
                <div className="relative">
                  <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-arv-ink-muted" />
                  <input
                    id="event-location-input"
                    ref={locationInputRef}
                    aria-label="Location"
                    aria-invalid={!!errors.location}
                    type="text"
                    value={formData.location}
                    onChange={(e) => handleChange('location', e.target.value)}
                    placeholder={formData.type === 'digital' ? 'Meeting link or URL' : 'Venue address'}
                    className={`w-full min-h-[44px] pl-12 pr-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                      errors.location ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : 'border-arv-line dark:border-white/10'
                    }`}
                  />
                </div>
                {errors.location && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.location}
                  </p>
                )}
              </div>

              {/* Capacity */}
              <div>
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Capacity
                </label>
                <div className="relative">
                  <Users className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-arv-ink-muted" />
                  <input
                    aria-label="0 = unlimited"
                    type="number"
                    value={formData.capacity || ''}
                    onChange={(e) => handleChange('capacity', parseInt(e.target.value, 10) || 0)}
                    placeholder="0 = unlimited"
                    min={0}
                    className="w-full min-h-[44px] pl-12 pr-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border border-arv-line dark:border-white/10 rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple tabular-nums"
                  />
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {/* Step 2: Date & Time */}
        {step === 2 && (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
          >
            <div className={`${blurEnabled ? 'bg-white/85 dark:bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] backdrop-blur' : 'bg-white dark:bg-arv-surface-inset'} rounded-2xl p-6 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] shadow-sm`}>
              <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-6">
                Date &amp; Time
              </h2>

              {/* Start Date & Time */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Start Date &amp; Time <span className="text-[var(--arv-error)]">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="relative">
                    <Calendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-arv-ink-muted" />
                    <input
                      ref={startDateRef}
                      aria-label="Start date"
                      aria-invalid={!!errors.startDate}
                      type="date"
                      value={formData.startDate}
                      onChange={(e) => handleChange('startDate', e.target.value)}
                      min={format(new Date(), 'yyyy-MM-dd')}
                      className={`w-full min-h-[44px] pl-12 pr-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border rounded-xl text-arv-ink dark:text-onmedia focus:outline-none focus:ring-2 focus:ring-arvdoul-purple tabular-nums ${
                        errors.startDate ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : 'border-arv-line dark:border-white/10'
                      }`}
                    />
                  </div>
                  <div className="relative">
                    <input
                      ref={startTimeRef}
                      aria-label="Start time"
                      aria-invalid={!!errors.startTime}
                      type="time"
                      value={formData.startTime}
                      onChange={(e) => handleChange('startTime', e.target.value)}
                      className={`w-full min-h-[44px] px-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border rounded-xl text-arv-ink dark:text-onmedia focus:outline-none focus:ring-2 focus:ring-arvdoul-purple tabular-nums ${
                        errors.startTime ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : 'border-arv-line dark:border-white/10'
                      }`}
                    />
                  </div>
                </div>
                {(errors.startDate || errors.startTime) && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.startDate || errors.startTime}
                  </p>
                )}
              </div>

              {/* End Date & Time */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  End Date &amp; Time (Optional)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="relative">
                    <Calendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-arv-ink-muted" />
                    <input
                      ref={endDateRef}
                      aria-label="End date (optional)"
                      aria-invalid={!!errors.endDate}
                      type="date"
                      value={formData.endDate}
                      onChange={(e) => handleChange('endDate', e.target.value)}
                      min={formData.startDate || format(new Date(), 'yyyy-MM-dd')}
                      className={`w-full min-h-[44px] pl-12 pr-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border rounded-xl text-arv-ink dark:text-onmedia focus:outline-none focus:ring-2 focus:ring-arvdoul-purple tabular-nums ${
                        errors.endDate ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : 'border-arv-line dark:border-white/10'
                      }`}
                    />
                  </div>
                  <div className="relative">
                    <input
                      aria-label="End time (optional)"
                      type="time"
                      value={formData.endTime}
                      onChange={(e) => handleChange('endTime', e.target.value)}
                      className="w-full min-h-[44px] px-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border border-arv-line dark:border-white/10 rounded-xl text-arv-ink dark:text-onmedia focus:outline-none focus:ring-2 focus:ring-arvdoul-purple tabular-nums"
                    />
                  </div>
                </div>
                {errors.endDate && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.endDate}
                  </p>
                )}
              </div>

              {/* Timezone notice */}
              <div className="p-4 bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] rounded-xl">
                <p className="text-sm text-[var(--arv-info)] dark:text-[var(--arv-info)]">
                  All times are shown in your local timezone. Attendees will see times in their local timezone.
                </p>
              </div>
            </div>
          </motion.div>
        )}

        {/* Step 3: Tickets */}
        {step === 3 && (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
          >
            <div className={`${blurEnabled ? 'bg-white/85 dark:bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] backdrop-blur' : 'bg-white dark:bg-arv-surface-inset'} rounded-2xl p-6 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] shadow-sm`}>
              <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-6">
                Tickets
              </h2>

              {/* Free/Paid Toggle */}
              <div className="flex gap-4 mb-6">
                <button
                  type="button"
                  aria-pressed={formData.tickets.isFree}
                  onClick={() => {
                    handleNestedChange('tickets', 'isFree', true);
                    handleNestedChange('tickets', 'tiers', formData.tickets.tiers.map(t => ({ ...t, price: 0 })));
                  }}
                  style={formData.tickets.isFree ? { background: BRAND_GRADIENT } : undefined}
                  className={`flex-1 min-h-[44px] py-3 rounded-xl font-semibold transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                    formData.tickets.isFree
                      ? 'text-onmedia shadow-sm'
                      : 'bg-arv-surface-inset dark:bg-white/[0.06] text-arv-ink dark:text-arv-ink'
                  }`}
                >
                  Free Event
                </button>
                <button
                  type="button"
                  aria-pressed={!formData.tickets.isFree}
                  onClick={() => handleNestedChange('tickets', 'isFree', false)}
                  style={!formData.tickets.isFree ? { background: BRAND_GRADIENT } : undefined}
                  className={`flex-1 min-h-[44px] py-3 rounded-xl font-semibold transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                    !formData.tickets.isFree
                      ? 'text-onmedia shadow-sm'
                      : 'bg-arv-surface-inset dark:bg-white/[0.06] text-arv-ink dark:text-arv-ink'
                  }`}
                >
                  Paid Event
                </button>
              </div>

              {errors.tickets && (
                <p role="alert" className="mb-4 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                  {errors.tickets}
                </p>
              )}

              {/* Ticket Tiers */}
              <div className="space-y-4 mb-6">
                {formData.tickets.tiers.map((tier, index) => {
                  const coinCost = !formData.tickets.isFree && Number(tier.price) > 0
                    ? Math.round(Number(tier.price) * COINS_PER_DOLLAR)
                    : 0;
                  const netCreatorCoins = coinCost > 0 ? Math.round(coinCost * CREATOR_SHARE_RATE) : 0;

                  return (
                    <div key={index} className="p-4 bg-arv-canvas-elevated dark:bg-white/[0.04] rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06]">
                      <div className="flex items-center justify-between mb-3">
                        <span className="font-medium text-arv-ink dark:text-onmedia tabular-nums">
                          Ticket Tier {index + 1}
                        </span>
                        {formData.tickets.tiers.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeTicketTier(index)}
                            className="min-h-[44px] px-3 text-[var(--arv-error)] hover:text-[var(--arv-error)] text-sm font-medium rounded-xl hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">Name</label>
                          <input
                            aria-label={`Tier ${index + 1} name`}
                            type="text"
                            value={tier.name}
                            onChange={(e) => updateTicketTier(index, 'name', e.target.value)}
                            placeholder="General Admission"
                            className="w-full min-h-[44px] px-3 py-2 bg-white dark:bg-arv-canvas border border-arv-line dark:border-white/10 rounded-lg text-arv-ink dark:text-onmedia text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">Price</label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-arv-ink-muted">$</span>
                            <input
                              aria-label={`Tier ${index + 1} price`}
                              type="number"
                              value={tier.price}
                              onChange={(e) => updateTicketTier(index, 'price', parseFloat(e.target.value) || 0)}
                              disabled={formData.tickets.isFree}
                              min={0}
                              step={0.01}
                              className="w-full min-h-[44px] pl-7 pr-3 py-2 bg-white dark:bg-arv-canvas border border-arv-line dark:border-white/10 rounded-lg text-arv-ink dark:text-onmedia text-sm tabular-nums disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                            />
                          </div>
                        </div>
                      </div>
                      <div className="mt-3 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                        <div className="flex-1">
                          <label className="block text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">Quantity Available</label>
                          <input
                            aria-label={`Tier ${index + 1} quantity available`}
                            type="number"
                            value={tier.quantity}
                            onChange={(e) => updateTicketTier(index, 'quantity', parseInt(e.target.value, 10) || 0)}
                            min={1}
                            className="w-full min-h-[44px] px-3 py-2 bg-white dark:bg-arv-canvas border border-arv-line dark:border-white/10 rounded-lg text-arv-ink dark:text-onmedia text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                          />
                        </div>
                        {!formData.tickets.isFree && (
                          <div className="px-3 py-2 rounded-lg bg-arvdoul-purple/10 dark:bg-arvdoul-purple/15 border border-arvdoul-purple/20 text-xs text-arv-ink dark:text-[var(--arv-brand-soft-violet)] tabular-nums">
                            <div><strong>{coinCost.toLocaleString()}</strong> coins / ticket</div>
                            <div className="opacity-80">Creator share: <strong>{netCreatorCoins.toLocaleString()}</strong> coins</div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={addTicketTier}
                  className="w-full min-h-[44px] py-3 border-2 border-dashed border-arv-line dark:border-white/15 rounded-xl text-arv-ink-secondary dark:text-arv-ink hover:border-arvdoul-purple hover:text-arvdoul-purple dark:hover:text-[var(--arv-brand-violet)] transition-colors flex items-center justify-center gap-2 font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Plus className="w-5 h-5" />
                  Add Ticket Tier
                </button>
              </div>

              {/* Summary */}
              <div className="p-4 bg-arvdoul-purple/10 dark:bg-arvdoul-purple/15 rounded-xl border border-arvdoul-purple/25">
                <h4 className="font-semibold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] mb-2">
                  Summary
                </h4>
                <div className="space-y-1 text-sm text-arv-ink dark:text-[var(--arv-brand-soft-violet)] tabular-nums">
                  <p><strong>Title:</strong> {formData.title}</p>
                  <p><strong>Type:</strong> {formData.type}</p>
                  <p><strong>Date:</strong> {formData.startDate} at {formData.startTime}</p>
                  <p><strong>Tickets:</strong> {formData.tickets.isFree ? 'Free' : 'Paid (coin checkout)'}</p>
                  {!formData.tickets.isFree && (
                    <p className="text-xs opacity-90 pt-1">
                      Attendees pay in purchased coins ({COINS_PER_DOLLAR} coins per $1.00). Organizers receive {Math.round(CREATOR_SHARE_RATE * 100)}% of eligible net settlement into creator earnings.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {/* Navigation Buttons */}
        <div className="flex items-center justify-between gap-3 mt-6">
          {step > 1 ? (
            <button
              type="button"
              onClick={handleBack}
              className="min-h-[44px] px-6 py-3 bg-white dark:bg-arv-surface-inset border border-arv-line dark:border-white/10 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 text-arv-ink dark:text-arv-ink rounded-xl font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="min-h-[44px] px-6 py-3 bg-white dark:bg-arv-surface-inset border border-arv-line dark:border-white/10 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 text-arv-ink dark:text-arv-ink rounded-xl font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Cancel
            </button>
          )}

          <div className="flex gap-3">
            {step === 3 && !isEdit && (
              <button
                type="button"
                onClick={() => handleSubmit(false)}
                disabled={loading}
                className="min-h-[44px] px-6 py-3 bg-white dark:bg-arv-surface-inset border border-arv-line dark:border-white/10 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 text-arv-ink dark:text-arv-ink rounded-xl font-medium transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Save as Draft
              </button>
            )}
            <button
              type="button"
              onClick={() => step === 3 ? handleSubmit(true) : handleNext()}
              disabled={loading}
              style={{ background: BRAND_GRADIENT }}
              className="min-h-[44px] px-6 py-3 text-onmedia rounded-xl font-semibold shadow-sm hover:brightness-105 transition-all disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              {loading ? (isEdit ? 'Saving...' : 'Creating...') : step === 3 ? (isEdit ? 'Save Changes' : 'Create & Publish') : 'Continue'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CreateEventScreen;
