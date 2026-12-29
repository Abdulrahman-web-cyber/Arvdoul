// src/screens/Community/CreateCommunityScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useCallback, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { Upload, X, Globe, Lock, Shield, Users, MessageCircle, Calendar, Check, Image as ImageIcon } from "lucide-react";
import { getCommunityService } from '../../services/communityService';
import { getStorageService } from '../../services/storageService';
import { useAuth } from '../../context/AuthContext';
import { LazyImage } from '../../components/Shared/LazyImage';
import {
  isSupportedImageFile,
  normalizeImageFile,
  extractUploadedUrl,
  getFileExtensionForMime,
} from '../../utils/imageUploadUtils.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

const CreateCommunityScreen = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { blurEnabled } = useAdaptiveMaterial();
  const communityService = getCommunityService();
  const storageService = getStorageService();

  // Form state
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    rules: '',
    privacy: 'public',
    avatar: null,
    avatarPreview: '',
    cover: null,
    coverPreview: '',
    tags: [],
    tagInput: '',
    settings: {
      defaultRole: 'member',
      joinApproval: false,
      inviteOnly: false,
      discoveryEnabled: true
    },
    moderation: {
      slowMode: false,
      slowModeDelay: 0,
      contentApproval: false
    }
  });

  // Refs
  const coverInputRef = useRef(null);
  const avatarInputRef = useRef(null);
  const nameInputRef = useRef(null);
  const descriptionRef = useRef(null);
  const rulesRef = useRef(null);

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
  const handleImageSelect = useCallback(async (type, file) => {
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
      if (type === 'avatar') {
        handleChange('avatarPreview', e.target.result);
        handleChange('avatar', normalized);
      } else {
        handleChange('coverPreview', e.target.result);
        handleChange('cover', normalized);
      }
    };
    reader.onerror = () => {
      toast.error('Could not read the selected image');
    };
    reader.readAsDataURL(normalized);
  }, [handleChange]);

  // Explicit add tag helper (mobile & desktop friendly)
  const addTag = useCallback(() => {
    const tag = formData.tagInput.trim().replace(/^,+|,+$/g, '');
    if (!tag) return;
    if (formData.tags.includes(tag)) {
      toast.error('Tag already added');
      return;
    }
    if (formData.tags.length >= 10) {
      toast.error('Maximum 10 tags allowed');
      return;
    }
    handleChange('tags', [...formData.tags, tag]);
    handleChange('tagInput', '');
  }, [formData.tagInput, formData.tags, handleChange]);

  // Handle tag input
  const handleTagKeyDown = useCallback((e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag();
    }
  }, [addTag]);

  // Remove tag
  const removeTag = useCallback((tagToRemove) => {
    handleChange('tags', formData.tags.filter(tag => tag !== tagToRemove));
  }, [formData.tags, handleChange]);

  // Remove image
  const removeImage = useCallback((type) => {
    if (type === 'avatar') {
      handleChange('avatar', null);
      handleChange('avatarPreview', '');
    } else {
      handleChange('cover', null);
      handleChange('coverPreview', '');
    }
  }, [handleChange]);

  // Validation
  const validateStep = useCallback((stepNum) => {
    switch (stepNum) {
      case 1: {
        const trimmedName = formData.name.trim();
        if (!trimmedName) {
          const msg = 'Community name is required';
          setErrors(prev => ({ ...prev, name: msg }));
          toast.error(msg);
          nameInputRef.current?.focus();
          return false;
        }
        if (trimmedName.length < 3) {
          const msg = 'Community name must be at least 3 characters';
          setErrors(prev => ({ ...prev, name: msg }));
          toast.error(msg);
          nameInputRef.current?.focus();
          return false;
        }
        if (formData.name.length > 50) {
          const msg = 'Community name must be less than 50 characters';
          setErrors(prev => ({ ...prev, name: msg }));
          toast.error(msg);
          nameInputRef.current?.focus();
          return false;
        }
        if (formData.description.length > 500) {
          const msg = 'Description must be less than 500 characters';
          setErrors(prev => ({ ...prev, description: msg }));
          toast.error(msg);
          descriptionRef.current?.focus();
          return false;
        }
        setErrors(prev => ({ ...prev, name: '', description: '' }));
        return true;
      }
      case 3:
        if (formData.rules.length > 2000) {
          const msg = 'Rules must be less than 2000 characters';
          setErrors(prev => ({ ...prev, rules: msg }));
          toast.error(msg);
          rulesRef.current?.focus();
          return false;
        }
        setErrors(prev => ({ ...prev, rules: '' }));
        return true;
      default:
        return true;
    }
  }, [formData]);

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

  // Handle submit
  const handleSubmit = useCallback(async () => {
    if (!user?.uid) {
      toast.error('Please sign in to create a community');
      return;
    }
    if (!validateStep(1)) {
      setStep(1);
      return;
    }
    if (!validateStep(3)) {
      setStep(3);
      return;
    }

    setLoading(true);

    try {
      const rawUuid = globalThis.crypto?.randomUUID?.()
        ? globalThis.crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      const draftCommunityId = `comm_${rawUuid.slice(0, 20)}`;

      // Upload images if selected
      let avatarUrl = '';
      let coverUrl = '';

      if (formData.avatar) {
        const normalizedAvatar = normalizeImageFile(formData.avatar);
        const ext = getFileExtensionForMime(normalizedAvatar.type, 'jpg');
        const avatarPath = `communities/${user.uid}/${draftCommunityId}/avatar_${Date.now()}.${ext}`;
        const avatarRes = await storageService.uploadFile(normalizedAvatar, avatarPath, {
          userId: user.uid,
          communityId: draftCommunityId,
          entityId: draftCommunityId,
          allowedTypes: 'IMAGES',
          maxSize: 10 * 1024 * 1024,
        });
        avatarUrl = extractUploadedUrl(avatarRes);
      }

      if (formData.cover) {
        const normalizedCover = normalizeImageFile(formData.cover);
        const ext = getFileExtensionForMime(normalizedCover.type, 'jpg');
        const coverPath = `communities/${user.uid}/${draftCommunityId}/cover_${Date.now()}.${ext}`;
        const coverRes = await storageService.uploadFile(normalizedCover, coverPath, {
          userId: user.uid,
          communityId: draftCommunityId,
          entityId: draftCommunityId,
          allowedTypes: 'IMAGES',
          maxSize: 10 * 1024 * 1024,
        });
        coverUrl = extractUploadedUrl(coverRes);
      }

      // Create community
      const community = await communityService.createCommunity(user.uid, {
        id: draftCommunityId,
        name: formData.name.trim(),
        description: formData.description.trim(),
        rules: formData.rules.trim(),
        privacy: formData.privacy,
        avatar: avatarUrl,
        cover: coverUrl,
        tags: formData.tags,
        settings: formData.settings,
        moderation: formData.moderation
      });

      toast.success('Community created successfully!');
      navigate(`/community/${community.id}`);
    } catch (error) {
      __log.error('Failed to create community:', error);
      toast.error(error.message || 'Failed to create community');
    } finally {
      setLoading(false);
    }
  }, [user?.uid, formData, storageService, communityService, navigate, validateStep]);

  // Privacy options (static Tailwind v4 border classes)
  const privacyOptions = [
    {
      value: 'public',
      label: 'Public',
      description: 'Anyone can see and join this community',
      icon: Globe,
      color: 'text-[var(--arv-success)]',
      borderColor: 'border-[var(--arv-success)]',
      bgColor: 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]'
    },
    {
      value: 'private',
      label: 'Private',
      description: 'Anyone can see but must request to join',
      icon: Lock,
      color: 'text-[var(--arv-warning)]',
      borderColor: 'border-[var(--arv-warning)]',
      bgColor: 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]'
    },
    {
      value: 'secret',
      label: 'Secret',
      description: 'Only members can see and find this community',
      icon: Shield,
      color: 'text-arvdoul-purple',
      borderColor: 'border-arvdoul-purple',
      bgColor: 'bg-arvdoul-purple/10 dark:bg-arvdoul-purple/20'
    }
  ];

  const cardSurfaceClass = `${blurEnabled ? 'bg-white/85 dark:bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] backdrop-blur' : 'bg-white dark:bg-arv-surface-inset'} rounded-2xl p-6 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] shadow-sm`;
  const inputSurfaceClass = 'w-full min-h-[44px] px-4 py-3 bg-arv-canvas-elevated dark:bg-white/[0.05] border border-arv-line dark:border-white/10 rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple focus:border-transparent';

  const wizardSteps = [
    { num: 1, label: 'Basics' },
    { num: 2, label: 'Privacy' },
    { num: 3, label: 'Rules' },
  ];

  return (
    <div className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas">
      {/* Progress Steps (TopAppBar handles back navigation and screen title) */}
      <div className="border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] pb-3 mb-4">
        <div className="max-w-2xl mx-auto px-4">
          <nav aria-label="Community creation steps" className="flex items-center justify-center gap-1 pt-3">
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
            <div className={cardSurfaceClass}>
              <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-6">
                Basic Information
              </h2>

              {/* Cover Image */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Cover Image
                </label>
                <div
                  className={`
                    relative h-40 rounded-xl border-2 border-dashed overflow-hidden transition-colors
                    ${formData.coverPreview
                      ? 'border-arvdoul-purple/50'
                      : 'border-arv-line dark:border-white/15 hover:border-arvdoul-purple/60'}
                  `}
                >
                  <button
                    type="button"
                    aria-label="Upload cover image"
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
                        <ImageIcon className="w-8 h-8 mb-2" />
                        <span className="text-sm">Tap to upload cover image</span>
                      </div>
                    )}
                  </button>
                  {formData.coverPreview && (
                    <button
                      type="button"
                      aria-label="Remove cover image"
                      onClick={() => removeImage('cover')}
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
                    handleImageSelect('cover', e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>

              {/* Avatar */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Avatar
                </label>
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    aria-label="Upload community avatar"
                    onClick={() => avatarInputRef.current?.click()}
                    className={`
                      w-24 h-24 rounded-full border-2 border-dashed cursor-pointer overflow-hidden transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                      ${formData.avatarPreview
                        ? 'border-arvdoul-purple/50'
                        : 'border-arv-line dark:border-white/15 hover:border-arvdoul-purple/60'}
                    `}
                  >
                    {formData.avatarPreview ? (
                      <LazyImage
                        src={formData.avatarPreview}
                        alt="Avatar preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center h-full text-arv-ink-secondary dark:text-arv-ink-secondary">
                        <Upload className="w-6 h-6 mb-1" />
                        <span className="text-xs">Upload</span>
                      </div>
                    )}
                  </button>
                  <div className="flex-1 text-sm text-arv-ink-secondary dark:text-arv-ink-secondary space-y-2">
                    <p>Tap to upload an avatar. Recommended size: 400x400px.</p>
                    {formData.avatarPreview && (
                      <button
                        type="button"
                        onClick={() => removeImage('avatar')}
                        className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        Remove avatar
                      </button>
                    )}
                  </div>
                </div>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    handleImageSelect('avatar', e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>

              {/* Name */}
              <div className="mb-6">
                <label htmlFor="community-name-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Community Name <span className="text-[var(--arv-error)]">*</span>
                </label>
                <input
                  id="community-name-input"
                  ref={nameInputRef}
                  aria-label="Enter community name"
                  aria-invalid={!!errors.name}
                  type="text"
                  value={formData.name}
                  onChange={(e) => handleChange('name', e.target.value)}
                  placeholder="Enter community name"
                  maxLength={50}
                  className={`${inputSurfaceClass} ${errors.name ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : ''}`}
                />
                {errors.name && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.name}
                  </p>
                )}
                <div className="flex justify-between mt-1 tabular-nums">
                  <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                    3-50 characters
                  </span>
                  <span className={`text-xs ${formData.name.length > 45 ? 'text-[var(--arv-error)]' : 'text-arv-ink-secondary dark:text-arv-ink-secondary'}`}>
                    {formData.name.length}/50
                  </span>
                </div>
              </div>

              {/* Description */}
              <div className="mb-6">
                <label htmlFor="community-description-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Description
                </label>
                <textarea
                  id="community-description-input"
                  ref={descriptionRef}
                  aria-label="What is this community about?"
                  aria-invalid={!!errors.description}
                  value={formData.description}
                  onChange={(e) => handleChange('description', e.target.value)}
                  placeholder="What is this community about?"
                  rows={4}
                  maxLength={500}
                  className={`${inputSurfaceClass} resize-none ${errors.description ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : ''}`}
                />
                {errors.description && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.description}
                  </p>
                )}
                <div className="flex justify-end tabular-nums">
                  <span className={`text-xs ${formData.description.length > 450 ? 'text-[var(--arv-error)]' : 'text-arv-ink-secondary dark:text-arv-ink-secondary'}`}>
                    {formData.description.length}/500
                  </span>
                </div>
              </div>

              {/* Tags */}
              <div className="mb-6">
                <div className="flex items-center justify-between mb-2">
                  <label htmlFor="community-tag-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink">
                    Tags
                  </label>
                  <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                    {formData.tags.length}/10 tags
                  </span>
                </div>
                {formData.tags.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2.5">
                    {formData.tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 pl-3 pr-1 min-h-[36px] bg-arvdoul-purple/10 dark:bg-arvdoul-purple/20 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] border border-arvdoul-purple/25 rounded-full text-sm font-medium"
                      >
                        <span>{tag}</span>
                        <button
                          type="button"
                          aria-label={`Remove tag ${tag}`}
                          onClick={() => removeTag(tag)}
                          className="min-w-[44px] min-h-[44px] -my-1 -mr-1 flex items-center justify-center hover:bg-arvdoul-purple/15 dark:hover:bg-arvdoul-purple/30 rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    id="community-tag-input"
                    aria-label="Type a tag and press Enter"
                    type="text"
                    value={formData.tagInput}
                    onChange={(e) => handleChange('tagInput', e.target.value)}
                    onKeyDown={handleTagKeyDown}
                    placeholder="Type a tag and tap Add"
                    disabled={formData.tags.length >= 10}
                    className={`${inputSurfaceClass} flex-1`}
                  />
                  <button
                    type="button"
                    onClick={addTag}
                    disabled={!formData.tagInput.trim() || formData.tags.length >= 10}
                    style={{ background: BRAND_GRADIENT }}
                    className="min-h-[44px] px-4 rounded-xl text-onmedia text-sm font-semibold shrink-0 disabled:opacity-45 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    + Add
                  </button>
                </div>
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1.5">
                  Add up to 10 tags to help people find your community
                </p>
              </div>
            </div>
          </motion.div>
        )}

        {/* Step 2: Privacy & Settings */}
        {step === 2 && (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
          >
            <div className={cardSurfaceClass}>
              <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-6">
                Privacy &amp; Access
              </h2>

              {/* Privacy Options */}
              <div className="space-y-3 mb-8">
                {privacyOptions.map((option) => (
                  <label
                    key={option.value}
                    className={`
                      flex items-start gap-4 p-4 rounded-xl border-2 cursor-pointer transition-all min-h-[44px] focus-within:ring-2 focus-within:ring-arvdoul-purple
                      ${formData.privacy === option.value
                        ? `${option.bgColor} ${option.borderColor}`
                        : 'border-arv-line dark:border-white/10 hover:border-arv-line dark:hover:border-white/25'}
                    `}
                  >
                    <input
                      type="radio"
                      name="privacy"
                      value={option.value}
                      checked={formData.privacy === option.value}
                      onChange={(e) => handleChange('privacy', e.target.value)}
                      className="mt-1 accent-arvdoul-purple"
                    />
                    <option.icon className={`w-6 h-6 shrink-0 ${option.color}`} />
                    <div>
                      <p className="font-medium text-arv-ink dark:text-onmedia">{option.label}</p>
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">{option.description}</p>
                    </div>
                  </label>
                ))}
              </div>

              <h3 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-4">
                Community Settings
              </h3>

              {/* Settings */}
              <div className="space-y-4">
                {/* Join Approval */}
                <label className="flex items-center justify-between p-4 min-h-[44px] bg-arv-canvas-elevated dark:bg-white/[0.04] border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06] rounded-xl cursor-pointer focus-within:ring-2 focus-within:ring-arvdoul-purple">
                  <div className="flex items-center gap-3">
                    <Users className="w-5 h-5 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                    <div>
                      <p className="font-medium text-arv-ink dark:text-onmedia">Require Approval</p>
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Users must be approved to join</p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.settings.joinApproval}
                    onChange={(e) => handleNestedChange('settings', 'joinApproval', e.target.checked)}
                    className="w-5 h-5 rounded accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  />
                </label>

                {/* Invite Only */}
                <label className="flex items-center justify-between p-4 min-h-[44px] bg-arv-canvas-elevated dark:bg-white/[0.04] border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06] rounded-xl cursor-pointer focus-within:ring-2 focus-within:ring-arvdoul-purple">
                  <div className="flex items-center gap-3">
                    <Lock className="w-5 h-5 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                    <div>
                      <p className="font-medium text-arv-ink dark:text-onmedia">Invite Only</p>
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Only admins can invite members</p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.settings.inviteOnly}
                    onChange={(e) => handleNestedChange('settings', 'inviteOnly', e.target.checked)}
                    className="w-5 h-5 rounded accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  />
                </label>

                {/* Discovery */}
                <label className="flex items-center justify-between p-4 min-h-[44px] bg-arv-canvas-elevated dark:bg-white/[0.04] border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06] rounded-xl cursor-pointer focus-within:ring-2 focus-within:ring-arvdoul-purple">
                  <div className="flex items-center gap-3">
                    <Globe className="w-5 h-5 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                    <div>
                      <p className="font-medium text-arv-ink dark:text-onmedia">Show in Discovery</p>
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Allow non-members to find this community</p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.settings.discoveryEnabled}
                    onChange={(e) => handleNestedChange('settings', 'discoveryEnabled', e.target.checked)}
                    className="w-5 h-5 rounded accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  />
                </label>
              </div>
            </div>
          </motion.div>
        )}

        {/* Step 3: Rules & Moderation */}
        {step === 3 && (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
          >
            <div className={cardSurfaceClass}>
              <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-6">
                Community Rules
              </h2>

              {/* Rules */}
              <div className="mb-6">
                <label htmlFor="community-rules-input" className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                  Community Rules &amp; Guidelines
                </label>
                <textarea
                  id="community-rules-input"
                  ref={rulesRef}
                  aria-label="Define the rules and guidelines for your community..."
                  aria-invalid={!!errors.rules}
                  value={formData.rules}
                  onChange={(e) => handleChange('rules', e.target.value)}
                  placeholder="Define the rules and guidelines for your community..."
                  rows={6}
                  maxLength={2000}
                  className={`${inputSurfaceClass} resize-none ${errors.rules ? 'border-[var(--arv-error)] dark:border-[var(--arv-error)]' : ''}`}
                />
                {errors.rules && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {errors.rules}
                  </p>
                )}
                <div className="flex justify-end tabular-nums">
                  <span className={`text-xs ${formData.rules.length > 1800 ? 'text-[var(--arv-error)]' : 'text-arv-ink-secondary dark:text-arv-ink-secondary'}`}>
                    {formData.rules.length}/2000
                  </span>
                </div>
              </div>

              <h3 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-4">
                Moderation Settings
              </h3>

              {/* Moderation Settings */}
              <div className="space-y-4">
                {/* Content Approval */}
                <label className="flex items-center justify-between p-4 min-h-[44px] bg-arv-canvas-elevated dark:bg-white/[0.04] border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06] rounded-xl cursor-pointer focus-within:ring-2 focus-within:ring-arvdoul-purple">
                  <div className="flex items-center gap-3">
                    <MessageCircle className="w-5 h-5 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                    <div>
                      <p className="font-medium text-arv-ink dark:text-onmedia">Content Approval</p>
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Posts require approval before going live</p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.moderation.contentApproval}
                    onChange={(e) => handleNestedChange('moderation', 'contentApproval', e.target.checked)}
                    className="w-5 h-5 rounded accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  />
                </label>

                {/* Slow Mode */}
                <label className="flex items-center justify-between p-4 min-h-[44px] bg-arv-canvas-elevated dark:bg-white/[0.04] border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06] rounded-xl cursor-pointer focus-within:ring-2 focus-within:ring-arvdoul-purple">
                  <div className="flex items-center gap-3">
                    <Calendar className="w-5 h-5 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                    <div>
                      <p className="font-medium text-arv-ink dark:text-onmedia">Slow Mode</p>
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Limit message frequency in chat</p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.moderation.slowMode}
                    onChange={(e) => handleNestedChange('moderation', 'slowMode', e.target.checked)}
                    className="w-5 h-5 rounded accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  />
                </label>

                {formData.moderation.slowMode && (
                  <div className="px-4 pt-2 pb-4 bg-arv-canvas-elevated dark:bg-white/[0.04] border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.06] rounded-xl -mt-2">
                    <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                      Slow Mode Delay (seconds)
                    </label>
                    <select
                      aria-label="Slow Mode Delay (seconds)"
                      value={formData.moderation.slowModeDelay}
                      onChange={(e) => handleNestedChange('moderation', 'slowModeDelay', parseInt(e.target.value, 10))}
                      className="w-full min-h-[44px] px-4 py-2 bg-white dark:bg-arv-canvas border border-arv-line dark:border-white/10 rounded-lg text-arv-ink dark:text-onmedia focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                    >
                      <option value={5}>5 seconds</option>
                      <option value={10}>10 seconds</option>
                      <option value={15}>15 seconds</option>
                      <option value={30}>30 seconds</option>
                      <option value={60}>1 minute</option>
                      <option value={300}>5 minutes</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Summary */}
              <div className="mt-8 p-4 bg-arvdoul-purple/10 dark:bg-arvdoul-purple/15 rounded-xl border border-arvdoul-purple/25">
                <h4 className="font-semibold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] mb-2">
                  Summary
                </h4>
                <div className="space-y-1 text-sm text-arv-ink dark:text-[var(--arv-brand-soft-violet)] tabular-nums">
                  <p><strong>Name:</strong> {formData.name}</p>
                  <p><strong>Privacy:</strong> {formData.privacy.charAt(0).toUpperCase() + formData.privacy.slice(1)}</p>
                  <p><strong>Tags ({formData.tags.length}):</strong> {formData.tags.length > 0 ? formData.tags.join(', ') : 'None'}</p>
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

          {step < 3 ? (
            <button
              type="button"
              onClick={handleNext}
              style={{ background: BRAND_GRADIENT }}
              className="min-h-[44px] px-6 py-3 text-onmedia rounded-xl font-semibold shadow-sm hover:brightness-105 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={loading}
              style={{ background: BRAND_GRADIENT }}
              className="min-h-[44px] px-6 py-3 text-onmedia rounded-xl font-semibold shadow-sm hover:brightness-105 transition-all disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              {loading ? 'Creating...' : 'Create Community'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default CreateCommunityScreen;
