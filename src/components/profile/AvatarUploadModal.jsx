/**
 * Features:
 * - react-easy-crop 1:1 circular crop
 * - Interactive zoom slider (1x - 3x)
 * - Canvas compression (512x512 WebP)
 * - Reset to default avatar option
 * - Accessible keyboard & modal dialog UX
 */
import { logger as __log } from '../../utils/Logger.js';

import { memo, useState, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import Cropper from 'react-easy-crop';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Upload, ZoomIn, ZoomOut, Check, Trash2, Camera, RefreshCw } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getCroppedImg } from '../../utils/cropImage';
import { toast } from 'sonner';
import { LazyImage } from '../../components/Shared/LazyImage';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { isSupportedImageFile, normalizeImageFile } from '../../utils/imageUploadUtils.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const AvatarUploadModal = memo(({
  isOpen,
  onClose,
  onUpload,
  onRemoveAvatar,
  currentAvatarUrl,
  theme = 'light',
}) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  const fileInputRef = useRef(null);

  const [imageSrc, setImageSrc] = useState(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: isOpen,
    onClose: () => { if (!isProcessing) handleClose(); },
  });

  const onCropComplete = useCallback((croppedArea, croppedAreaPixels) => {
    setCroppedAreaPixels(croppedAreaPixels);
  }, []);

  const handleClose = useCallback(() => {
    setImageSrc(null);
    setZoom(1);
    setCrop({ x: 0, y: 0 });
    setCroppedAreaPixels(null);
    setIsProcessing(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    onClose?.();
  }, [onClose]);

  const [isDragging, setIsDragging] = useState(false);

  const processSelectedFile = useCallback((rawFile) => {
    if (!rawFile) return;

    if (!isSupportedImageFile(rawFile)) {
      toast.error('Please select a supported image file (JPEG, PNG, WebP, GIF, or HEIC)');
      return;
    }

    const file = normalizeImageFile(rawFile);
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Image size must be under 10MB');
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      toast.error('Could not read the selected image file. Please try another photo.');
    };
    reader.onload = () => {
      setImageSrc(reader.result);
      setZoom(1);
      setCrop({ x: 0, y: 0 });
    };
    reader.readAsDataURL(file);
  }, []);

  const handleFileSelect = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processSelectedFile(file);
    e.target.value = '';
  }, [processSelectedFile]);

  const handleSaveCrop = useCallback(async () => {
    if (!imageSrc || !croppedAreaPixels) return;

    setIsProcessing(true);
    try {
      const croppedFile = await getCroppedImg(imageSrc, croppedAreaPixels, 0, 512);
      await onUpload(croppedFile);
      handleClose();
    } catch (err) {
      __log.error('Error cropping/uploading image:', err);
      if (!err?._toastShown) {
        toast.error(err?.message || 'Failed to upload avatar. Please try again.');
      }
    } finally {
      setIsProcessing(false);
    }
  }, [imageSrc, croppedAreaPixels, onUpload, handleClose]);

  const handleRemove = useCallback(async () => {
    if (!onRemoveAvatar) return;
    setIsProcessing(true);
    try {
      await onRemoveAvatar();
      handleClose();
    } catch (err) {
      if (!err?._toastShown) {
        toast.error(err?.message || 'Failed to remove avatar');
      }
    } finally {
      setIsProcessing(false);
    }
  }, [onRemoveAvatar, handleClose]);

  if (!isOpen) return null;

  const modal = (
    <AnimatePresence>
      <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 pt-20 pb-24 sm:p-4">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !isProcessing && handleClose()}
          className="absolute inset-0 arv-media-overlay"
        />

        {/* Modal Window */}
        <motion.div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="avatar-upload-title"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          transition={{ type: 'spring', damping: 25, stiffness: 350 }}
          className={cn(
            'arv-glass-f relative w-full max-w-md rounded-3xl p-6 z-10 overflow-hidden',
            isDark ? 'text-onmedia' : 'text-arv-ink'
          )}
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-4 border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/10">
            <div>
              <h3 id="avatar-upload-title" className="text-lg font-bold">Profile Photo</h3>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                Crop &amp; position your avatar (1:1 circular)
              </p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              aria-label="Close modal"
            >
              <X className="w-5 h-5 text-arv-ink-secondary dark:text-arv-ink-secondary" />
            </button>
          </div>

          {/* Body */}
          <div className="py-4 space-y-4">
            {imageSrc ? (
              /* Cropper View */
              <div className="space-y-4">
                <div className="relative w-full h-72 rounded-2xl overflow-hidden bg-[var(--arv-bg-dark)] shadow-inner">
                  <Cropper
                    image={imageSrc}
                    crop={crop}
                    zoom={zoom}
                    aspect={1}
                    cropShape="round"
                    showGrid={false}
                    onCropChange={setCrop}
                    onCropComplete={onCropComplete}
                    onZoomChange={setZoom}
                  />
                </div>

                {/* Zoom Controls */}
                <div className="flex items-center gap-3 px-2">
                  <ZoomOut className="w-4 h-4 text-onmedia-muted shrink-0" />
                  <input
                    type="range"
                    min={1}
                    max={3}
                    step={0.05}
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                    className="w-full accent-[var(--arv-brand-violet)] h-1.5 bg-arv-surface-secondary dark:bg-white/10 rounded-lg cursor-pointer"
                    aria-label="Zoom avatar"
                  />
                  <ZoomIn className="w-4 h-4 text-onmedia-muted shrink-0" />
                </div>

                {/* Actions */}
                <div className="flex items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2.5 min-h-[44px] rounded-full text-xs font-semibold bg-arv-surface-inset dark:bg-white/10 hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/20 transition-colors flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Choose Different</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleClose}
                      className="px-4 py-2.5 min-h-[44px] rounded-full text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveCrop}
                      disabled={isProcessing}
                      style={{ background: BRAND_GRADIENT }}
                      className="px-5 py-2.5 min-h-[44px] rounded-full text-xs font-semibold text-onmedia hover:opacity-90 shadow-md transition-opacity flex items-center gap-1.5 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      {isProcessing ? (
                        <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>Apply Photo</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* Initial Selection View */
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const dropped = e.dataTransfer?.files?.[0];
                  if (dropped) processSelectedFile(dropped);
                }}
                className={cn(
                  'space-y-4 text-center py-3 px-3 rounded-2xl border-2 border-dashed transition-colors',
                  isDragging
                    ? 'border-arvdoul-purple bg-arvdoul-purple/10'
                    : 'border-transparent'
                )}
              >
                <div className="relative w-32 h-32 mx-auto rounded-full overflow-hidden p-1 shadow-xl" style={{ background: BRAND_GRADIENT }}>
                  <div className="w-full h-full rounded-full overflow-hidden bg-arv-surface-inset flex items-center justify-center">
                    {currentAvatarUrl ? (
                      <LazyImage
                        src={currentAvatarUrl}
                        alt="Current Avatar"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Camera className="w-10 h-10 text-arv-ink-muted" />
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="text-sm font-semibold">Upload or drop a high-resolution photo</p>
                  <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                    Supports JPG, PNG, WebP, HEIC up to 10MB
                  </p>
                </div>

                <div className="flex flex-col gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full py-3 min-h-[44px] px-4 rounded-2xl font-semibold text-sm text-onmedia hover:opacity-95 shadow-lg shadow-arvdoul-purple/25 transition-all flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Select from Device</span>
                  </button>

                  {currentAvatarUrl && onRemoveAvatar && (
                    <button
                      type="button"
                      onClick={handleRemove}
                      disabled={isProcessing}
                      className="w-full py-2.5 min-h-[44px] px-4 rounded-2xl text-xs font-semibold text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Revert to Default Avatar</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileSelect}
              className="hidden"
            />
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

AvatarUploadModal.displayName = 'AvatarUploadModal';
export default AvatarUploadModal;
